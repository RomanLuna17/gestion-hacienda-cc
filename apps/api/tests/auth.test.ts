import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import {
  AuthError,
  type AuthService,
  type Principal,
} from "@hacienda/application";
import { createApp } from "../src/app.js";
import { createErrorHandler, requestContext } from "../src/core/http.js";
import { authenticateRequest, requirePermission } from "../src/auth/router.js";
import { loadAuthConfig } from "../src/auth/config.js";
import { createRateLimiter } from "../src/auth/rate-limit.js";

const user: Principal = {
  id: "test",
  name: "Demo",
  email: "demo@example.test",
  role: "EMPLEADO",
  isOwner: false,
  permissions: ["clients.read"],
};
const identity = { sessionId: "test-session", user };
function fixture() {
  const auth: AuthService = {
    login: vi.fn(async () => {
      throw new AuthError("INVALID_CREDENTIALS");
    }),
    refresh: vi.fn(async () => {
      throw new AuthError("INVALID_SESSION");
    }),
    replace: vi.fn(async () => {
      throw new AuthError("INVALID_CHALLENGE");
    }),
    authenticate: vi.fn(async () => identity),
    logout: vi.fn(async () => {}),
  };
  const logError = vi.fn();
  return {
    auth,
    logError,
    app: createApp({ auth, logError, checkReadiness: async () => true }),
  };
}
const url = "/api/v1/auth";
describe("HTTP auth y protección de entrada", () => {
  it("error genérico 401 sin contraseña ni detalles del usuario", async () => {
    const { app } = fixture();
    const res = await request(app)
      .post(url + "/login")
      .send({ email: "demo@example.test", password: "secret password!" })
      .expect(401);
    expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(res.text).not.toContain("secret password");
    expect(res.headers["cache-control"]).toBe("no-store");
  });
  it("rechaza campos extras, JSON malformado, cuerpo grande y media type incorrecto", async () => {
    const { app, auth } = fixture();
    await request(app)
      .post(url + "/login")
      .send({
        email: "demo@example.test",
        password: "long password!",
        role: "ADMIN",
      })
      .expect(400);
    await request(app)
      .post(url + "/login")
      .type("application/json")
      .send("{")
      .expect(400);
    await request(app)
      .post(url + "/login")
      .send({ email: "x", password: "x".repeat(9000) })
      .expect(413);
    await request(app)
      .post(url + "/login")
      .type("text/plain")
      .send("secret")
      .expect(415);
    expect(auth.login).not.toHaveBeenCalled();
  });
  it("rechaza Origin de navegador y no responde con CORS permisivo", async () => {
    const { app, auth } = fixture();
    const r = await request(app)
      .post(url + "/login")
      .set("Origin", "https://example.test")
      .send({ email: "demo@example.test", password: "long password!" })
      .expect(403);
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    expect(auth.login).not.toHaveBeenCalled();
  });
  it("requiere Bearer y no acepta token en query ni cuerpo", async () => {
    const { app, auth } = fixture();
    await request(app)
      .get(url + "/me?accessToken=abc")
      .expect(401);
    await request(app)
      .get(url + "/me")
      .set("Authorization", "Basic abc")
      .expect(401);
    expect(auth.authenticate).not.toHaveBeenCalled();
    await request(app)
      .get(url + "/me")
      .set("Authorization", "Bearer abc")
      .expect(200);
  });
  it("limita intentos por cuenta normalizada, incluye Retry-After", async () => {
    const { app, auth } = fixture();
    for (let i = 0; i < 5; i++)
      await request(app)
        .post(url + "/login")
        .send({ email: " DEMO@example.test ", password: "long password!" })
        .expect(401);
    const r = await request(app)
      .post(url + "/login")
      .send({ email: "demo@example.test", password: "other password!" })
      .expect(429);
    expect(r.headers["retry-after"]).toBe("60");
    expect(auth.login).toHaveBeenCalledTimes(5);
  });
  it("middleware permiso evalúa principal real y devuelve 403 sin permiso", async () => {
    const { auth, logError } = fixture();
    const app = express();
    app.use(requestContext);
    app.get(
      "/allowed",
      authenticateRequest(auth),
      requirePermission("clients.read"),
      (_req, res) => res.sendStatus(204),
    );
    app.get(
      "/blocked",
      authenticateRequest(auth),
      requirePermission("clients.write"),
      (_req, res) => res.sendStatus(204),
    );
    app.use(createErrorHandler(logError));
    await request(app)
      .get("/allowed")
      .set("Authorization", "Bearer abc")
      .expect(204);
    await request(app)
      .get("/blocked")
      .set("Authorization", "Bearer abc")
      .expect(403);
    await request(app).get("/allowed").expect(401);
  });
  it("no filtra errores de DB o adaptadores", async () => {
    const f = fixture();
    vi.mocked(f.auth.login).mockRejectedValueOnce(
      new Error("private-value-example"),
    );
    const r = await request(f.app)
      .post(url + "/login")
      .send({ email: "demo@example.test", password: "long password!" })
      .expect(500);
    expect(r.text).not.toContain("private-value-example");
    expect(f.logError).toHaveBeenCalledOnce();
  });
});

describe("límites y config de auth", () => {
  it("ventana expira y cantidad de claves acotada", () => {
    let now = 0;
    const limit = createRateLimiter(2, 100, 2, () => now);
    expect(limit.allow("a")).toBe(true);
    expect(limit.allow("a")).toBe(true);
    expect(limit.allow("a")).toBe(false);
    expect(limit.allow("b")).toBe(true);
    expect(limit.allow("c")).toBe(false);
    now = 100;
    expect(limit.allow("c")).toBe(true);
    expect(limit.allow("a")).toBe(true);
  });
  const local = {
    host: "127.0.0.1",
    port: 3000,
    environment: "development",
  } as const;
  it("exige secreto sin valor por defecto y loopback", () => {
    const secret = "ab".repeat(32);
    expect(() => loadAuthConfig(local, {})).toThrow("JWT_SECRET");
    expect(loadAuthConfig(local, { JWT_SECRET: secret }).secret).toBe(secret);
    expect(() =>
      loadAuthConfig({ ...local, host: "0.0.0.0" }, { JWT_SECRET: secret }),
    ).toThrow("AUTH_NON_LOCAL_NOT_SUPPORTED");
    expect(() =>
      loadAuthConfig(
        { ...local, environment: "production" },
        { JWT_SECRET: secret },
      ),
    ).toThrow("AUTH_NON_LOCAL_NOT_SUPPORTED");
  });
});

it("no autentica con historia de migraciones incompatible", async () => {
  const { auth, logError } = fixture();
  const app = createApp({ auth, logError, checkReadiness: async () => false });
  const r = await request(app)
    .post(url + "/login")
    .send({ email: "demo@example.test", password: "long password!" })
    .expect(503);
  expect(r.body.error.code).toBe("SERVICE_UNAVAILABLE");
  expect(auth.login).not.toHaveBeenCalled();
  await request(app).get("/health").expect(200);
});
