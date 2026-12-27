import type { PgExecutor } from "./transaction.js";

// Comprobación técnica, no sustituye los grants por recurso ni una
// revisión de memberships. Rechaza roles privilegiados y motor incorrecto.
export async function hasExpectedRole(
  executor: PgExecutor,
  expected: "hacienda_migrator" | "hacienda_runtime",
): Promise<boolean> {
  const result = await executor.query<{
    current_user: string;
    server_version_num: string;
    rolsuper: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
    rolreplication: boolean;
    rolbypassrls: boolean;
    rolinherit: boolean;
  }>(`SELECT current_user, current_setting('server_version_num') AS server_version_num,
        rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolinherit
      FROM pg_catalog.pg_roles WHERE rolname = current_user`);
  const row = result.rows[0];
  return (
    row !== undefined &&
    row.current_user === expected &&
    /^17\d{4}$/.test(row.server_version_num) &&
    !row.rolsuper &&
    !row.rolcreaterole &&
    !row.rolcreatedb &&
    !row.rolreplication &&
    !row.rolbypassrls &&
    !row.rolinherit
  );
}
