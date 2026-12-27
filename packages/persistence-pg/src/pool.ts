import pg, { type Pool, type PoolConfig } from "pg";
import { validateConnectionString, type DatabaseRole } from "./config.js";

export type PoolLogger = (event: {
  event: "pg_idle_client_error";
  role: DatabaseRole;
}) => void;

export interface PgPoolOptions {
  readonly connectionString: string;
  readonly role: DatabaseRole;
  readonly logError: PoolLogger;
}

// Parsers por pool, no modificar pg.types globalmente. NUMERIC/DATE/INT8
// deben cruzar este límite como strings. TIMESTAMPTZ conserva el parser pg.
const exactTypes: NonNullable<PoolConfig["types"]> = {
  getTypeParser(oid, format = "text") {
    const exactScalar = [1700, 1082, 20].includes(oid);
    const exactArray = [1231, 1182, 1016].includes(oid);
    if (exactScalar || exactArray) {
      if (format !== "text") {
        // No permitir una conversión binaria no validada de importes/fechas.
        return () => {
          throw new Error("PG_BINARY_EXACT_TYPE_UNSUPPORTED");
        };
      }
      if (exactScalar) return (value: string) => value;
      // El parser text[] conserva strings, NULL y dimensiones.
      // El parser NUMERIC[] de pg-types por defecto usa parseFloat.
      return pg.types.getTypeParser(1009 as typeof oid, "text");
    }
    return pg.types.getTypeParser(oid, format);
  },
};

export function createPgPool(options: PgPoolOptions): Pool {
  const migrator = options.role === "migrator";
  const pool = new pg.Pool({
    connectionString: validateConnectionString(
      options.connectionString,
      options.role,
    ),
    max: migrator ? 2 : 10,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: migrator ? 60_000 : 10_000,
    lock_timeout: migrator ? 30_000 : 5_000,
    idle_in_transaction_session_timeout: 15_000,
    application_name: migrator ? "hacienda-migrator" : "hacienda-api",
    types: exactTypes,
  });
  pool.on("error", () => {
    options.logError({ event: "pg_idle_client_error", role: options.role });
  });
  return pool;
}
