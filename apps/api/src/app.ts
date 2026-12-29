import express, { type RequestHandler } from "express";
import helmet from "helmet";
import type {
  AccountService,
  OwnershipService,
  RecoveryService,
  AuthService,
  UserAdminService,
} from "@hacienda/application";
import { AuthHttpError, createAuthRouter } from "./auth/router.js";
import { createUsersRouter } from "./users/router.js";
import {
  createErrorHandler,
  notFound,
  requestContext,
  type LogError,
} from "./core/http.js";

export interface AppDependencies {
  readonly logError: LogError;
  readonly checkReadiness: () => Promise<boolean>;
  readonly auth?: AuthService;
  readonly web?: boolean;
  readonly users?: UserAdminService;
  readonly accounts?: AccountService;
  readonly recovery?: RecoveryService;
  readonly ownership?: OwnershipService;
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

  const ensureReady: RequestHandler = async (_req, _res, next) => {
    let ready = false;
    try {
      ready = await dependencies.checkReadiness();
    } catch {
      /* fallar cerrado */
    }
    if (!ready) throw new AuthHttpError(503, "SERVICE_UNAVAILABLE");
    next();
  };
  if (dependencies.auth) {
    app.use(
      "/api/v1/auth",
      ensureReady,
      createAuthRouter(dependencies.auth, {
        web: dependencies.web === true,
        ...(dependencies.users ? { users: dependencies.users } : {}),
        ...(dependencies.accounts ? { accounts: dependencies.accounts } : {}),
        ...(dependencies.ownership
          ? { ownership: dependencies.ownership }
          : {}),
        ...(dependencies.recovery ? { recovery: dependencies.recovery } : {}),
      }),
    );
    if (dependencies.users)
      app.use(
        "/api/v1/users",
        ensureReady,
        createUsersRouter(
          dependencies.auth,
          dependencies.users,
          dependencies.web === true,
        ),
      );
  }
  app.use(notFound);
  app.use(createErrorHandler(dependencies.logError));
  return app;
}
