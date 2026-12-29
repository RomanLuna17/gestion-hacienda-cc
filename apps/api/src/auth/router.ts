import express, {
  type RequestHandler,
  type Request,
  type Response,
} from "express";
import { z } from "zod";
import {
  AuthError,
  type AccountService,
  type OwnershipService,
  type RecoveryService,
  type AuthService,
  type Principal,
  type UserAdminService,
} from "@hacienda/application";
import { normalizeEmail, type PermissionCode } from "@hacienda/domain";
import { createRateLimiter } from "./rate-limit.js";
import {
  requestTransport,
  readWebRefresh,
  webSession,
  clearWebRefresh,
  browserUserMatches,
} from "./web-transport.js";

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
    const identity = await auth.authenticate(bearer(req));
    if (res.locals.web && !browserUserMatches(req, identity.user.id))
      throw new AuthError("INVALID_SESSION");
    res.locals.auth = identity;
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
    web?: boolean;
    users?: UserAdminService;
    accounts?: AccountService;
    ownership?: OwnershipService;
    recovery?: RecoveryService;
  } = {},
) {
  const router = express.Router();
  const ipLogin = createRateLimiter(20, 60_000, 4096, options.clock);
  const emailLogin = createRateLimiter(5, 60_000, 4096, options.clock);
  const activationIp = createRateLimiter(10, 60_000, 4096, options.clock);
  const passwordIp = createRateLimiter(20, 60_000, 4096, options.clock);
  const passwordUser = createRateLimiter(5, 60_000, 4096, options.clock);
  const forgotIp = createRateLimiter(20, 60_000, 4096, options.clock);
  const forgotEmail = createRateLimiter(3, 15 * 60_000, 4096, options.clock);
  const recoveryTokenIp = createRateLimiter(15, 60_000, 4096, options.clock);
  const tokenOps = createRateLimiter(120, 60_000, 4096, options.clock);
  let hashing = 0;
  const rateLimited = (res: Response) => {
    res.set("Retry-After", "60");
    throw new AuthHttpError(429, "RATE_LIMITED");
  };
  const ip = (req: Request) => req.ip ?? req.socket.remoteAddress ?? "unknown";

  // Mismos casos de uso y limitadores para ambos transportes.
  router.use((req, res, next) => {
    const mode = requestTransport(req, options.web === true);
    if (mode === "forbidden")
      throw new AuthHttpError(403, "ORIGIN_NOT_ALLOWED");
    res.locals.web = mode === "web";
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
      } else
        res
          .status(200)
          .json(
            res.locals.web ? webSession(res, result.session) : result.session,
          );
    } finally {
      hashing--;
    }
  });
  router.post("/replace-session", async (req, res) => {
    if (!tokenOps.allow(ip(req))) return rateLimited(res);
    const input = body(replaceSchema, req.body);
    const session = await auth.replace(input.challengeToken, requestId(res));
    res.json(res.locals.web ? webSession(res, session) : session);
  });
  router.post("/refresh", async (req, res) => {
    if (!tokenOps.allow(ip(req))) return rateLimited(res);
    let refreshToken: string;
    if (res.locals.web) {
      body(z.object({}).strict(), req.body);
      const cookie = readWebRefresh(req);
      if (!cookie) throw new AuthError("INVALID_SESSION");
      refreshToken = cookie;
    } else refreshToken = body(refreshSchema, req.body).refreshToken;
    const session = await auth.refresh(refreshToken, requestId(res));
    res.json(res.locals.web ? webSession(res, session) : session);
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
          if (res.locals.web) clearWebRefresh(res);
          res.status(204).end();
        } finally {
          hashing--;
        }
      },
    );
  }
  if (options.recovery) {
    const recovery = options.recovery;
    const actor = (res: Response) => {
      const identity = res.locals.auth as {
        sessionId: string;
        user: Principal;
      };
      return { userId: identity.user.id, sessionId: identity.sessionId };
    };
    const verificationSchema = z
      .object({ currentPassword: z.string().min(1).max(256) })
      .strict();
    const tokenSchema = z
      .object({ token: z.string().min(1).max(128) })
      .strict();
    const forgotSchema = z.object({ email: z.string().max(320) }).strict();
    const resetSchema = tokenSchema.extend({
      newPassword: z.string().min(1).max(256),
    });
    router.get(
      "/email-verification",
      authenticateRequest(auth),
      async (_req, res) => {
        res.json(await recovery.status(actor(res)));
      },
    );
    router.post(
      "/email-verification/request",
      (req, res, next) => {
        if (!passwordIp.allow(ip(req))) return rateLimited(res);
        next();
      },
      authenticateRequest(auth),
      async (req, res) => {
        const who = actor(res);
        if (!passwordUser.allow(who.userId) || hashing >= 4)
          return rateLimited(res);
        const input = body(verificationSchema, req.body);
        hashing++;
        try {
          await recovery.requestVerification(
            who,
            input.currentPassword,
            requestId(res),
          );
          res.status(202).json({ status: "accepted" });
        } finally {
          hashing--;
        }
      },
    );
    router.post(
      "/email-verification",
      (req, res, next) => {
        if (!recoveryTokenIp.allow(ip(req))) return rateLimited(res);
        next();
      },
      authenticateRequest(auth),
      async (req, res) => {
        await recovery.confirmVerification(
          actor(res),
          body(tokenSchema, req.body).token,
          requestId(res),
        );
        res.status(204).end();
      },
    );
    router.post("/forgot", async (req, res) => {
      if (!forgotIp.allow(ip(req))) return rateLimited(res);
      const input = body(forgotSchema, req.body);
      let key: string;
      try {
        key = normalizeEmail(input.email);
      } catch {
        key = "invalid";
      }
      if (forgotEmail.allow(key))
        await recovery.forgot(input.email, requestId(res));
      // Identico para desconocidos, deshabilitados, sin verificar y limitados por correo.
      res.status(202).json({ status: "accepted" });
    });
    router.post("/reset", async (req, res) => {
      if (!recoveryTokenIp.allow(ip(req)) || hashing >= 4)
        return rateLimited(res);
      const input = body(resetSchema, req.body);
      hashing++;
      try {
        await recovery.reset(input.token, input.newPassword, requestId(res));
        res.status(204).end();
      } finally {
        hashing--;
      }
    });
  }
  if (options.ownership) {
    const ownership = options.ownership;
    const actor = (res: Response) => {
      const identity = res.locals.auth as {
        sessionId: string;
        user: Principal;
      };
      return { userId: identity.user.id, sessionId: identity.sessionId };
    };
    const guard: RequestHandler = (req, res, next) => {
      if (!passwordIp.allow(ip(req))) return rateLimited(res);
      next();
    };
    const tokenGuard: RequestHandler = (req, res, next) => {
      if (!tokenOps.allow(ip(req))) return rateLimited(res);
      next();
    };
    const password = z.string().min(1).max(256);
    router.get(
      "/owner-transfer/pending",
      tokenGuard,
      authenticateRequest(auth),
      async (_req, res) => {
        res.json({ transfers: await ownership.pending(actor(res)) });
      },
    );
    router.post(
      "/owner-transfer/request",
      guard,
      authenticateRequest(auth),
      async (req, res) => {
        const who = actor(res);
        if (!passwordUser.allow(who.userId) || hashing >= 4)
          return rateLimited(res);
        const input = body(
          z
            .object({ targetUserId: z.uuid(), currentPassword: password })
            .strict(),
          req.body,
        );
        hashing++;
        try {
          res
            .status(201)
            .json(
              await ownership.request(
                who,
                input.targetUserId,
                input.currentPassword,
                requestId(res),
              ),
            );
        } finally {
          hashing--;
        }
      },
    );
    router.post(
      "/owner-transfer/accept",
      guard,
      authenticateRequest(auth),
      async (req, res) => {
        const who = actor(res);
        if (!passwordUser.allow(who.userId) || hashing >= 4)
          return rateLimited(res);
        const input = body(
          z
            .object({ transferId: z.uuid(), currentPassword: password })
            .strict(),
          req.body,
        );
        hashing++;
        try {
          await ownership.accept(
            who,
            input.transferId,
            input.currentPassword,
            requestId(res),
          );
          if (res.locals.web) clearWebRefresh(res);
          res.status(204).end();
        } finally {
          hashing--;
        }
      },
    );
    router.post(
      "/owner-transfer/cancel",
      tokenGuard,
      authenticateRequest(auth),
      async (req, res) => {
        const input = body(
          z.object({ transferId: z.uuid() }).strict(),
          req.body,
        );
        await ownership.cancel(actor(res), input.transferId, requestId(res));
        res.status(204).end();
      },
    );
  }
  router.get("/me", authenticateRequest(auth), (_req, res) => {
    const identity = res.locals.auth as { user: Principal };
    res.json({ user: identity.user });
  });
  router.post("/logout", async (req, res) => {
    body(z.object({}).strict(), req.body);
    const token = bearer(req);
    if (
      res.locals.web &&
      !browserUserMatches(req, (await auth.authenticate(token)).user.id)
    )
      throw new AuthError("INVALID_SESSION");
    await auth.logout(token, requestId(res));
    if (res.locals.web) clearWebRefresh(res);
    res.status(204).end();
  });
  return router;
}
