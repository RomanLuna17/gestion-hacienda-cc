import express from "express";
import helmet from "helmet";
import {
  createErrorHandler,
  notFound,
  requestContext,
  type LogError,
} from "./core/http.js";

export interface AppDependencies {
  readonly logError: LogError;
  readonly checkReadiness: () => Promise<boolean>;
}

// Construye la app sin abrir sockets, acceder a DB ni crear singletons.
export function createApp(dependencies: AppDependencies) {
  const app = express();
  app.disable("x-powered-by");
  app.use(requestContext);
  app.use(helmet());

  // Liveness del proceso HTTP, NO readiness de persistencia.
  app.get("/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.get("/ready", async (_req, res) => {
    let ready = false;
    try {
      ready = await dependencies.checkReadiness();
    } catch {
      // Fallar cerrado sin filtrar mensajes internos.
    }
    res
      .status(ready ? 200 : 503)
      .json({ status: ready ? "ready" : "unavailable" });
  });

  // /api/v1 se incorporará cuando existan casos de uso reales.
  app.use(notFound);
  app.use(createErrorHandler(dependencies.logError));
  return app;
}
