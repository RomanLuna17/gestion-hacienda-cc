import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createErrorHandler, requestContext } from "../src/core/http.js";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe("base HTTP", () => {
  it("GET /health indica que el proceso responde, sin declarar DB lista", async () => {
    const app = createApp({ logError: vi.fn() });
    const res = await request(app).get("/health").expect(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(res.headers["x-request-id"]).toMatch(uuid);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("genera un identificador propio por petición", async () => {
    const app = createApp({ logError: vi.fn() });
    const first = await request(app)
      .get("/health")
      .set("X-Request-ID", "cliente");
    const second = await request(app).get("/health");
    expect(first.headers["x-request-id"]).toMatch(uuid);
    expect(second.headers["x-request-id"]).toMatch(uuid);
    expect(first.headers["x-request-id"]).not.toBe(
      second.headers["x-request-id"],
    );
  });

  it.each(["/api/v1/clientes", "/ready", "/inexistente"])(
    "devuelve un 404 estable para %s",
    async (path) => {
      const app = createApp({ logError: vi.fn() });
      const res = await request(app).get(path).expect(404);
      expect(res.body).toEqual({
        error: { code: "NOT_FOUND", requestId: res.headers["x-request-id"] },
      });
    },
  );

  it("no filtra información privada ante un error inesperado", async () => {
    const logError = vi.fn();
    const app = express();
    app.use(requestContext);
    app.get("/error", () => {
      throw new Error("datos-privados-de-ejemplo");
    });
    app.use(createErrorHandler(logError));
    const res = await request(app).get("/error").expect(500);
    expect(res.body).toEqual({
      error: { code: "INTERNAL_ERROR", requestId: res.headers["x-request-id"] },
    });
    expect(res.text).not.toContain("datos-privados-de-ejemplo");
    expect(logError).toHaveBeenCalledExactlyOnceWith({
      event: "request_failed",
      requestId: res.headers["x-request-id"],
      code: "INTERNAL_ERROR",
    });
  });
});
