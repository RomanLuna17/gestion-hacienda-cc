import express, { type Request, type Response } from "express";
import { z } from "zod";
import type {
  AdminActor,
  AuthService,
  UserAdminService,
  Principal,
  UserOperation,
} from "@hacienda/application";
import {
  AuthHttpError,
  authenticateRequest,
  requirePermission,
} from "../auth/router.js";
import { createRateLimiter } from "../auth/rate-limit.js";
import { requestTransport } from "../auth/web-transport.js";

const role = z.enum(["ADMIN", "EMPLEADO"]);
const permissions = z.array(z.string().min(1).max(80)).max(28);
const name = z.string().min(1).max(160);
const revision = z.number().int().min(1).max(2147483647);
const delivery = z.enum(["LOCAL_MANUAL", "EMAIL"]);
const inviteSchema = z
  .object({
    name,
    email: z.string().min(1).max(320),
    role,
    permissions,
    delivery: delivery.optional(),
  })
  .strict();
const editSchema = z
  .object({ name, role, permissions, expectedRevision: revision })
  .strict();
const changeSchema = z.object({ expectedRevision: revision }).strict();
const resendSchema = changeSchema.extend({ delivery: delivery.optional() });
const idSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  )
  .transform((s) => s.toLowerCase());
const pageSchema = z
  .object({
    limit: z
      .string()
      .regex(/^[1-9][0-9]{0,2}$/)
      .transform(Number)
      .pipe(z.number().int().min(1).max(100))
      .default(50),
    offset: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,9})$/)
      .transform(Number)
      .pipe(z.number().int().min(0).max(2147483647))
      .default(0),
  })
  .strict();
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AuthHttpError(400, "INVALID_INPUT");
  return result.data;
}
function actor(res: Response): AdminActor {
  const current = res.locals.auth as { sessionId: string; user: Principal };
  return { userId: current.user.id, sessionId: current.sessionId };
}
const requestId = (res: Response) => String(res.locals.requestId);
const id = (req: Request) => parse(idSchema, req.params.id);
export function createUsersRouter(
  auth: AuthService,
  users: UserAdminService,
  web = false,
) {
  const router = express.Router();
  const actorLimit = createRateLimiter(60, 60_000, 4096);
  router.use((req, res, next) => {
    const transport = requestTransport(req, web);
    if (transport === "forbidden")
      throw new AuthHttpError(403, "ORIGIN_NOT_ALLOWED");
    res.locals.web = transport === "web";
    if (
      (req.method === "POST" || req.method === "PATCH") &&
      !req.is("application/json")
    )
      throw new AuthHttpError(415, "UNSUPPORTED_MEDIA_TYPE");
    next();
  });
  router.use(express.json({ limit: "8kb", strict: true, inflate: false }));
  router.use(authenticateRequest(auth), requirePermission("users.manage"));
  router.use((_req, res, next) => {
    if (!actorLimit.allow(actor(res).userId)) {
      res.set("Retry-After", "60");
      throw new AuthHttpError(429, "RATE_LIMITED");
    }
    next();
  });
  router.get("/", async (req, res) => {
    const page = parse(pageSchema, req.query);
    res.json(await users.list(actor(res), page.limit, page.offset));
  });
  router.post("/invite", async (req, res) => {
    res
      .status(201)
      .json(
        await users.invite(
          actor(res),
          parse(inviteSchema, req.body),
          requestId(res),
        ),
      );
  });
  router.patch("/:id", async (req, res) => {
    const { expectedRevision, ...data } = parse(editSchema, req.body);
    res.json({
      user: await users.edit(
        actor(res),
        id(req),
        expectedRevision,
        data,
        requestId(res),
      ),
    });
  });
  router.post("/:id/resend", async (req, res) => {
    const { expectedRevision, delivery } = parse(resendSchema, req.body);
    res.json(
      await users.resend(
        actor(res),
        id(req),
        expectedRevision,
        requestId(res),
        delivery,
      ),
    );
  });
  for (const operation of [
    "disable",
    "enable",
    "revoke-sessions",
  ] as const satisfies readonly UserOperation[]) {
    router.post("/:id/" + operation, async (req, res) => {
      const { expectedRevision } = parse(changeSchema, req.body);
      res.json({
        user: await users.transition(
          actor(res),
          id(req),
          expectedRevision,
          operation,
          requestId(res),
        ),
      });
    });
  }
  return router;
}
