import express, { ErrorRequestHandler } from "express";
import { join } from "node:path";
import oracledb from "oracledb";
import { dbOptions } from "../../db/src/connection";
import { bootstrap } from "./bootstrap";

type Status = "open" | "working" | "closed";

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "16kb" }));
app.use("/api", (_request, response, next) => {
  response.setHeader("Cache-Control", "no-store");
  next();
});

let pool: oracledb.Pool | undefined;
oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;

async function database<T>(run: (connection: oracledb.Connection) => Promise<T>): Promise<T> {
  if (!pool) throw new HttpError(503, "データベースに接続中です。");
  const connection = await pool.getConnection();
  connection.callTimeout = 10_000;
  try {
    return await run(connection);
  } finally {
    await connection.close();
  }
}

const timestamp = (column: string) => `TO_CHAR(SYS_EXTRACT_UTC(${column}), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

app.get("/healthz", async (_request, response) => {
  try {
    await database((connection) => connection.execute("SELECT COUNT(*) FROM board_imports WHERE 1 = 0"));
    response.json({ status: "ready" });
  } catch {
    response.status(503).json({ status: "starting" });
  }
});

app.get("/api/board", async (_request, response) => {
  const board = await database(async (connection) => {
    const cases = await connection.execute(
      `SELECT c.case_id AS "id", i.category AS "category", c.branch AS "branch",
              c.subject AS "subject", c.reason AS "reason", c.details_json AS "detailsJson",
              c.severity AS "severity", c.status AS "status", c.assignee AS "assignee",
              c.response_note AS "note", c.revision AS "revision",
              ${timestamp("c.updated_at")} AS "updatedAt", i.object_name AS "source"
         FROM board_cases c JOIN board_imports i ON i.import_key = c.import_key
     ORDER BY CASE c.status WHEN 'open' THEN 1 WHEN 'working' THEN 2 ELSE 3 END,
              c.severity DESC, c.created_at DESC, c.case_id
        FETCH FIRST 501 ROWS ONLY`
    );
    const imports = await connection.execute(
      `SELECT object_name AS "source", category AS "category", row_count AS "rows",
              exception_count AS "exceptions", ${timestamp("imported_at")} AS "importedAt"
         FROM board_imports
     ORDER BY imported_at DESC, import_key
        FETCH FIRST 5 ROWS ONLY`
    );
    const rows = cases.rows as Array<Record<string, unknown>>;
    return {
      cases: rows.slice(0, 500).map(({ detailsJson, ...item }) => ({
        ...item,
        details: JSON.parse(String(detailsJson)),
      })),
      imports: imports.rows,
      hasMore: rows.length > 500,
    };
  });
  response.json(board);
});

const caseId = /^[a-f0-9-]{36}$/;
app.get("/api/cases/:id/history", async (request, response) => {
  if (!caseId.test(request.params.id)) throw new HttpError(400, "案件IDが不正です。");
  const rows = await database(async (connection) => {
    const result = await connection.execute(
      `SELECT history_id AS "id", prior_status AS "priorStatus", status AS "status",
              assignee AS "assignee", response_note AS "note",
              ${timestamp("changed_at")} AS "changedAt"
         FROM board_case_history WHERE case_id = :id
     ORDER BY history_id DESC
        FETCH FIRST 50 ROWS ONLY`,
      { id: request.params.id }
    );
    return result.rows;
  });
  response.json(rows);
});

function optionalText(value: unknown, limit: number): string | null {
  if (typeof value !== "string" || value.length > limit) {
    throw new HttpError(400, `入力は${limit}文字以内にしてください。`);
  }
  return value.trim() || null;
}

app.patch("/api/cases/:id", async (request, response) => {
  const { id } = request.params;
  if (!caseId.test(id)) throw new HttpError(400, "案件IDが不正です。");
  const { status, revision } = request.body ?? {};
  if (!["open", "working", "closed"].includes(status) || !Number.isSafeInteger(revision) || revision < 1) {
    throw new HttpError(400, "対応状況または更新番号が不正です。");
  }
  const assignee = optionalText(request.body.assignee, 80);
  const note = optionalText(request.body.note, 500);
  if (status !== "open" && !assignee) throw new HttpError(400, "担当者を入力してください。");
  await database(async (connection) => {
    const current = await connection.execute<{ STATUS: Status; REVISION: number; ASSIGNEE: string | null; RESPONSE_NOTE: string | null }>(
      "SELECT status, revision, assignee, response_note FROM board_cases WHERE case_id = :id FOR UPDATE",
      { id }
    );
    const row = current.rows?.[0];
    if (!row) throw new HttpError(404, "案件が見つかりません。");
    if (row.REVISION !== revision) throw new HttpError(409, "別の操作で更新されました。画面を更新してください。");
    if (row.STATUS === status && row.ASSIGNEE === assignee && row.RESPONSE_NOTE === note) return;
    await connection.execute(
      `UPDATE board_cases SET status = :status, assignee = :assignee,
              response_note = :note, revision = revision + 1, updated_at = SYSTIMESTAMP
        WHERE case_id = :id`,
      { status, assignee, note, id }
    );
    await connection.execute(
      `INSERT INTO board_case_history (case_id, prior_status, status, assignee, response_note)
       VALUES (:id, :priorStatus, :status, :assignee, :note)`,
      { id, priorStatus: row.STATUS, status, assignee, note }
    );
    await connection.commit();
  });
  response.json({ saved: true });
});

app.use("/api", (_request, response) => response.status(404).json({ error: "APIが見つかりません。" }));
app.use(express.static(join(process.cwd(), "frontend", "dist")));

const errors: ErrorRequestHandler = (error, _request, response, _next) => {
  if (error instanceof HttpError) {
    response.status(error.status).json({ error: error.message });
    return;
  }
  if (error && error.type === "entity.parse.failed") {
    response.status(400).json({ error: "入力データの形式が不正です。" });
    return;
  }
  console.error(JSON.stringify({ event: "request_error", code: error.code ?? error.name }));
  response.status(500).json({ error: "処理できませんでした。時間をおいて再試行してください。" });
};
app.use(errors);

const port = Number(process.env.PORT ?? 8080);
const server = app.listen(port, "0.0.0.0", () => console.log(JSON.stringify({ event: "listening", port })));

async function prepare() {
  if (process.env.DB_INIT === "true") await bootstrap();
  const candidate = await oracledb.createPool({
    ...dbOptions(), poolMin: 0, poolMax: 6, poolIncrement: 1, queueTimeout: 5_000,
  });
  try {
    const connection = await candidate.getConnection();
    try {
      await connection.execute("SELECT COUNT(*) FROM board_imports WHERE 1 = 0");
    } finally {
      await connection.close();
    }
  } catch (error) {
    await candidate.close(0);
    throw error;
  }
  pool = candidate;
  console.log(JSON.stringify({ event: "db_ready" }));
}

async function readyLoop() {
  try {
    await prepare();
  } catch (error) {
    const details = error as { code?: string; name?: string };
    console.error(JSON.stringify({ event: "db_init_retry", code: details.code ?? details.name }));
    setTimeout(() => void readyLoop(), 10_000).unref();
  }
}
void readyLoop();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => void (pool?.close(5) ?? Promise.resolve()).finally(() => process.exit(0)));
  });
}
