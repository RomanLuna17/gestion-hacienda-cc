import type { Pool } from "pg";
import { hasExpectedRole } from "./identity.js";
import { hasExactHistory, readHistory, type Migration } from "./migrations.js";

export type ReadinessCheck = () => Promise<boolean>;

export function createReadinessCheck(
  pool: Pool,
  migrations: readonly Migration[],
): ReadinessCheck {
  const manifest = migrations.map((migration) =>
    Object.freeze({ ...migration }),
  );
  return async () => {
    try {
      if (!(await hasExpectedRole(pool, "hacienda_runtime"))) {
        return false;
      }
      return hasExactHistory(await readHistory(pool), manifest);
    } catch {
      // No exponer estado interno, SQL ni URL en HTTP.
      return false;
    }
  };
}
