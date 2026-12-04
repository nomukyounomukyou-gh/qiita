import { createHash, randomUUID } from "node:crypto";
import oracledb from "oracledb";
import { connectWorker, oracleError } from "../../db/src/connection";
import { csvMaxBytes, evaluateCsv, InvalidCsv } from "./rules";

type ObjectEvent = {
  eventType?: string;
  eventID?: string;
  data?: {
    resourceName?: string;
    additionalDetails?: { namespace?: string; bucketName?: string; eTag?: string };
  };
};

type GetObject = {
  namespaceName: string;
  bucketName: string;
  objectName: string;
  ifMatch?: string;
};
type ObjectClient = {
  getObject(request: GetObject): Promise<{
    value: AsyncIterable<Uint8Array>;
    eTag: string;
    contentLength?: number;
  }>;
};

let storage: ObjectClient | undefined;
function objectStorage(): ObjectClient {
  if (!storage) {
    const { ResourcePrincipalAuthenticationDetailsProvider } = require("oci-common");
    const { ObjectStorageClient } = require("oci-objectstorage");
    storage = new ObjectStorageClient({
      authenticationDetailsProvider: ResourcePrincipalAuthenticationDetailsProvider.builder(),
    }) as ObjectClient;
  }
  return storage;
}

async function readCsv(request: GetObject) {
  const object = await objectStorage().getObject(request);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of object.value) {
    size += chunk.byteLength;
    if (size > csvMaxBytes) throw new InvalidCsv("CSV exceeds 256 KiB");
    chunks.push(Buffer.from(chunk));
  }
  if (!object.eTag) throw new Error("Object Storage did not return an ETag");
  return { body: Buffer.concat(chunks, size), etag: object.eTag };
}

function log(event: string, fields: Record<string, unknown>) {
  console.log(JSON.stringify({ event, ...fields }));
}

export async function handler(event: ObjectEvent) {
  const objectName = event?.data?.resourceName;
  const details = event?.data?.additionalDetails;
  const bucketName = details?.bucketName;
  const namespaceName = details?.namespace ?? process.env.OBJECT_NAMESPACE;
  const prefix = process.env.OBJECT_PREFIX ?? "incoming/";
  if (event?.eventType !== "com.oraclecloud.objectstorage.createobject" ||
      typeof objectName !== "string" || !objectName.startsWith(prefix) || !objectName.toLowerCase().endsWith(".csv") ||
      !bucketName || (process.env.OBJECT_BUCKET && bucketName !== process.env.OBJECT_BUCKET) ||
      !namespaceName || (process.env.OBJECT_NAMESPACE && namespaceName !== process.env.OBJECT_NAMESPACE)) {
    log("import_skipped", { reason: "event or source did not match" });
    return { status: "skipped" };
  }

  try {
    const object = await readCsv({ namespaceName, bucketName, objectName, ifMatch: details?.eTag });
    const result = evaluateCsv(object.body);
    const importKey = createHash("sha256")
      .update(JSON.stringify([namespaceName, bucketName, objectName, object.etag]))
      .digest("hex");
    const connection = await connectWorker();
    connection.callTimeout = 15_000;
    try {
      try {
        await connection.execute(
          `INSERT INTO board_imports (import_key, object_name, object_etag, event_id, category, row_count, exception_count)
           VALUES (:importKey, :objectName, :etag, :eventId, :category, :rowCount, :exceptionCount)`,
          { importKey, objectName, etag: object.etag, eventId: event.eventID ?? null,
            category: result.category, rowCount: result.rowCount, exceptionCount: result.exceptions.length }
        );
      } catch (error) {
        if (!oracleError(error, 1)) throw error;
        log("import_duplicate", { objectName, importKey });
        return { status: "duplicate", importKey };
      }
      if (result.exceptions.length) {
        await connection.executeMany(
          `INSERT INTO board_cases (case_id, import_key, branch, subject, reason, details_json, severity)
           VALUES (:caseId, :importKey, :branch, :subject, :reason, :detailsJson, :severity)`,
          result.exceptions.map((item) => ({
            caseId: randomUUID(), importKey, branch: item.branch, subject: item.subject, reason: item.reason,
            detailsJson: JSON.stringify(item.details), severity: item.severity,
          })),
          {
            bindDefs: {
              caseId: { type: oracledb.STRING, maxSize: 36 },
              importKey: { type: oracledb.STRING, maxSize: 64 },
              branch: { type: oracledb.STRING, maxSize: 480 },
              subject: { type: oracledb.STRING, maxSize: 640 },
              reason: { type: oracledb.STRING, maxSize: 2000 },
              detailsJson: { type: oracledb.STRING, maxSize: 4000 },
              severity: { type: oracledb.NUMBER },
            },
          }
        );
      }
      await connection.commit();
      log("import_complete", { objectName, importKey, rows: result.rowCount, exceptions: result.exceptions.length });
      return { status: "imported", importKey, rows: result.rowCount, exceptions: result.exceptions.length };
    } finally {
      await connection.close();
    }
  } catch (error) {
    if (error instanceof InvalidCsv) {
      log("import_rejected", { objectName, reason: error.message });
      return { status: "rejected", reason: error.message };
    }
    const details = error as { code?: string; statusCode?: number; name?: string };
    if (details.statusCode === 412) {
      log("import_skipped", { objectName, reason: "object changed after event emission" });
      return { status: "stale" };
    }
    log("import_error", { objectName, code: details.code ?? details.name, statusCode: details.statusCode });
    throw new Error("Import failed");
  }
}
