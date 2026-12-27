import { createApp } from "./app.js";
import { loadConfig } from "./core/config.js";

function main() {
  const config = loadConfig();
  const app = createApp({
    logError: (event) => console.error(JSON.stringify(event)),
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

  server.on("error", () => {
    console.error(JSON.stringify({ event: "api_listen_failed" }));
    process.exitCode = 1;
  });

  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    const timeout = setTimeout(() => {
      server.closeAllConnections();
      process.exit(1);
    }, 10_000).unref();
    server.close((error) => {
      clearTimeout(timeout);
      if (error) process.exitCode = 1;
    });
  }

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

try {
  main();
} catch (error) {
  console.error(
    JSON.stringify({
      event: "api_start_failed",
      reason: error instanceof Error ? error.message : "Configuración inválida",
    }),
  );
  process.exitCode = 1;
}
