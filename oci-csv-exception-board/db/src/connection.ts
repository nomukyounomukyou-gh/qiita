import oracledb from "oracledb";

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing configuration: ${name}`);
  return value;
}

export function dbOptions() {
  return {
    user: requiredEnv("DB_USER"),
    password: requiredEnv("DB_PASSWORD"),
    connectString: requiredEnv("DB_CONNECT_STRING"),
  };
}

export function identifier(value: string): string {
  if (!/^[A-Z][A-Z0-9_]{0,29}$/.test(value)) {
    throw new Error("Invalid database identifier");
  }
  return value;
}

export function oracleError(error: unknown, code: number): boolean {
  return error instanceof Error && (error as oracledb.DBError).errorNum === code;
}

export async function connectWorker(): Promise<oracledb.Connection> {
  const connection = await oracledb.getConnection(dbOptions());
  try {
    const schema = identifier(requiredEnv("DB_SCHEMA"));
    await connection.execute(`ALTER SESSION SET CURRENT_SCHEMA = ${schema}`);
    return connection;
  } catch (error) {
    await connection.close();
    throw error;
  }
}
