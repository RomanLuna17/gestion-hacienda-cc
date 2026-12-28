import { DatabaseConfigError, readConnectionString } from "./config.js";
import { createPgPool } from "./pool.js";
import {
  loadMigrations,
  MigrationIntegrityError,
  runMigrations,
} from "./migrations.js";
import { PgTransactionError } from "./transaction.js";

async function main() {
  const migrations = await loadMigrations();
  const pool = createPgPool({
    connectionString: readConnectionString("migrator"),
    role: "migrator",
    logError: (event) => console.error(JSON.stringify(event)),
  });
  try {
    const result = await runMigrations(pool, migrations);
    console.log(JSON.stringify({ event: "migrations_committed", ...result }));
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const code =
    error instanceof MigrationIntegrityError ||
    error instanceof PgTransactionError
      ? error.code
      : error instanceof DatabaseConfigError
        ? "INVALID_MIGRATION_CONFIG"
        : "MIGRATION_FAILED";
  console.error(JSON.stringify({ event: "migration_failed", code }));
  process.exitCode = 1;
});
