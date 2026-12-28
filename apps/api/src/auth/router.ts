import express, {
  type RequestHandler,
  type Request,
  type Response,
} from "express";
import { z } from "zod";
import {
  AuthError,
  type AccountService,
  type AuthService,
  type Principal,
  type UserAdminService,
} from "@hacienda/application";
import { normalizeEmail, type PermissionCode } from "@hacienda/domain";
import { createRateLimiter } from "./rate-limit.js";

export class AuthHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
    this.name = "AuthHttpError";
  }
}
const loginSchema = z
  .object({
    email: z.string().min(1).max(320),
    password: z.string().min(1).max(256),
  })
  .strict();
const refreshSchema = z
  .object({ refreshToken: z.string().min(1).max(128) })
  .strict();
const replaceSchema = z
  .object({ challengeToken: z.string().min(1).max(128) })
  .strict();

function body<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AuthHttpError(400, "INVALID_INPUT");
  return result.data;
}
function requestId(res: Response): string {
  return String(res.locals.requestId);
}
function bearer(req: Request): string {
  const header = req.get("Authorization");
  const match = header && /^Bearer ([A-Za-z0-9_.-]{1,2048})$/i.exec(header);
  if (!match?.[1]) throw new AuthError("INVALID_SESSION");
  return match[1];
}

// Middleware reutilizable; no extrae permisos de claims ni del body.
export function authenticateRequest(auth: AuthService): RequestHandler {
  return async (req, res, next) => {
    res.locals.auth = await auth.authenticate(bearer(req));
    next();
  };
}
export function requirePermission(permission: PermissionCode): RequestHandler {
  return (_req, res, next) => {
    const identity = res.locals.auth as { user: Principal } | undefined;
    if (!identity) throw new AuthError("INVALID_SESSION");
    if (!identity.user.permissions.includes(permission))
      throw new AuthHttpError(403, "FORBIDDEN");
    next();
  };
}

export function createAuthRouter(
  auth: AuthService,
  options: {
    clock?: () => number;
    users?: UserAdminService;
    accounts?: AccountService;
  } = {},
) {
  const router = express.Router();
  const ipLogin = createRateLimiter(20, 60_000, 4096, options.clock);
  const emailLogin = createRateLimiter(5, 60_000, 4096, options.clock);
  const activationIp = createRateLimiter(10, 60_000, 4096, options.clock);
  const passwordIp = createRateLimiter(20, 60_000, 4096, options.clock);
  const passwordUser = createRateLimiter(5, 60_000, 4096, options.clock);
  const tokenOps = createRateLimiter(120, 60_000, 4096, options.clock);
  let hashing = 0;
  const rateLimited = (res: Response) => {
    res.set("Retry-After", "60");
    throw new AuthHttpError(429, "RATE_LIMITED");
  };
  const ip = (req: Request) => req.ip ?? req.socket.remoteAddress ?? "unknown";

  // Contrato 03B para clientes no navegador, sin cookies ni CORS. La UI
  // tendrá un adaptador explícito de cookies/CSRF antes de habilitar Origin.
  router.use((req, _res, next) => {
    if (req.headers.origin !== undefined)
      throw new AuthHttpError(403, "ORIGIN_NOT_ALLOWED");
    next();
  });
  router.use((req, _res, next) => {
    if (["POST", "PATCH"].includes(req.method) && !req.is("application/json"))
      throw new AuthHttpError(415, "UNSUPPORTED_MEDIA_TYPE");
    next();
  });
  router.use(express.json({ limit: "8kb", strict: true, inflate: false }));

  router.post("/login", async (req, res) => {
    if (!ipLogin.allow(ip(req))) return rateLimited(res);
    const credentials = body(loginSchema, req.body);
    let key: string;
    try {
      key = normalizeEmail(credentials.email);
    } catch {
      key = "invalid";
    }
    if (!emailLogin.allow(key) || hashing >= 4) return rateLimited(res);
    hashing++;
    try {
      const result = await auth.login(credentials, requestId(res));
      if (result.kind === "challenge") {
        res.status(409).json({
          error: { code: "SESSION_ACTIVE", requestId: requestId(res) },
          challengeToken: result.challengeToken,
          expiresAt: result.expiresAt,
        });
      } else res.status(200).json(result.session);
    } finally {
      hashing--;
    }
  });
  router.post("/replace-session", async (req, res) => {
    if (!tokenOps.allow(ip(req))) return rateLimited(res);
    const input = body(replaceSchema, req.body);
    res.json(await auth.replace(input.challengeToken, requestId(res)));
  });
  router.post("/refresh", async (req, res) => {
    if (!tokenOps.allow(ip(req))) return rateLimited(res);
    const input = body(refreshSchema, req.body);
    res.json(await auth.refresh(input.refreshToken, requestId(res)));
  });
  if (options.users) {
    const users = options.users;
    const activationSchema = z
      .object({
        activationToken: z.string().min(1).max(128),
        password: z.string().min(1).max(256),
      })
      .strict();
    router.post("/activate", async (req, res) => {
      if (!activationIp.allow(ip(req)) || hashing >= 4) return rateLimited(res);
      const input = body(activationSchema, req.body);
      hashing++;
      try {
        await users.activate(
          input.activationToken,
          input.password,
          requestId(res),
        );
        res.status(204).end();
      } finally {
        hashing--;
      }
    });
  }
  if (options.accounts) {
    const accounts = options.accounts;
    const schema = z
      .object({
        currentPassword: z.string().min(1).max(256),
        newPassword: z.string().min(1).max(256),
      })
      .strict();
    router.patch(
      "/password",
      (req, res, next) => {
        if (!passwordIp.allow(ip(req))) return rateLimited(res);
        next();
      },
      authenticateRequest(auth),
      async (req, res) => {
        const identity = res.locals.auth as {
          sessionId: string;
          user: Principal;
        };
        if (!passwordUser.allow(identity.user.id) || hashing >= 4)
          return rateLimited(res);
        const input = body(schema, req.body);
        hashing++;
        try {
          await accounts.changePassword(
            { userId: identity.user.id, sessionId: identity.sessionId },
            input,
            requestId(res),
          );
          res.status(204).end();
        } finally {
          hashing--;
        }
      },
    );
  }
  router.get("/me", authenticateRequest(auth), (_req, res) => {
    const identity = res.locals.auth as { user: Principal };
    res.json({ user: identity.user });
  });
  router.post("/logout", async (req, res) => {
    body(z.object({}).strict(), req.body);
    await auth.logout(bearer(req), requestId(res));
    res.status(204).end();
  });
  return router;
}
