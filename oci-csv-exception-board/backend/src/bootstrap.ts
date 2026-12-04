import { readFile } from "node:fs/promises";
import { join } from "node:path";
import oracledb from "oracledb";
import { dbOptions, identifier, oracleError, requiredEnv } from "../../db/src/connection";

function passwordLiteral(password: string): string {
  if (/["\u0000-\u0020\u007f]/.test(password)) throw new Error("Invalid bootstrap password");
  return `"${password}"`;
}

export async function bootstrap() {
  const app = dbOptions();
  const owner = identifier(app.user);
  const worker = identifier(requiredEnv("DB_WORKER_USER"));
  if (owner === worker || [owner, worker].includes("ADMIN")) {
    throw new Error("Distinct dedicated application and worker users are required");
  }
  const admin = await oracledb.getConnection({
    user: process.env.DB_ADMIN_USER ?? "ADMIN",
    password: requiredEnv("DB_ADMIN_PASSWORD"),
    connectString: app.connectString,
  });
  try {
    for (const [user, password] of [[owner, app.password], [worker, requiredEnv("DB_WORKER_PASSWORD")]]) {
      try {
        await admin.execute(`CREATE USER ${user} IDENTIFIED BY ${passwordLiteral(password)}`);
      } catch (error) {
        if (!oracleError(error, 1920)) throw error;
      }
      await admin.execute(`GRANT CREATE SESSION TO ${user}`);
    }
    await admin.execute(`GRANT CREATE TABLE, CREATE SEQUENCE TO ${owner}`);
    await admin.execute(`ALTER USER ${owner} QUOTA 100M ON DATA`);
  } finally {
    await admin.close();
  }

  const connection = await oracledb.getConnection(app);
  try {
    const schema = await readFile(join(process.cwd(), "db", "schema.sql"), "utf8");
    for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
      try {
        await connection.execute(statement);
      } catch (error) {
        if (!oracleError(error, 955)) throw error;
      }
    }
    await connection.execute(`GRANT INSERT ON board_imports TO ${worker}`);
    await connection.execute(`GRANT INSERT ON board_cases TO ${worker}`);
  } finally {
    await connection.close();
  }
}
