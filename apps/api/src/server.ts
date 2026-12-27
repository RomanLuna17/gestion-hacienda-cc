import {
  createPgPool,
  createReadinessCheck,
  DatabaseConfigError,
  loadMigrations,
  readConnectionString,
} from "@hacienda/persistence-pg";
import { createApp } from "./app.js";
import { loadConfig } from "./core/config.js";

async function main() {
  const config = loadConfig();
  // Solo credenciales de runtime. Las migraciones nunca se ejecutan al arrancar.
  const connectionString = readConnectionString("runtime");
  const migrations = await loadMigrations();
  const pool = createPgPool({
    connectionString,
    role: "runtime",
    logError: (event) => console.error(JSON.stringify(event)),
  });
  const app = createApp({
    logError: (event) => console.error(JSON.stringify(event)),
    checkReadiness: createReadinessCheck(pool, migrations),
  });
  const server = app.listen(config.port, config.host, () => {
    console.log(
      JSON.stringify({
        event: "api_started",
        host: config.host,
        port: config.port,
        environment: config.environment,
      }),
    );
  });

  let stopping = false;
  async function closePool() {
    try {
      await pool.end();
    } catch {
      console.error(JSON.stringify({ event: "pg_pool_close_failed" }));
      process.exitCode = 1;
    }
  }

  server.on("error", () => {
    console.error(JSON.stringify({ event: "api_listen_failed" }));
    process.exitCode = 1;
    if (!stopping) {
      stopping = true;
      void closePool();
    }
  });

  function shutdown() {
    if (stopping) return;
    stopping = true;
    const timeout = setTimeout(() => {
      server.closeAllConnections();
      process.exit(1);
    }, 10_000).unref();
    server.close((error) => {
      if (error) process.exitCode = 1;
      void closePool().finally(() => clearTimeout(timeout));
    });
  }

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      event: "api_start_failed",
      reason:
        error instanceof DatabaseConfigError
          ? error.message
          : "CONFIG_OR_START_FAILED",
    }),
  );
  process.exitCode = 1;
});
