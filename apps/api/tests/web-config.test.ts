import { describe, expect, it } from "vitest";
import { loadWebMode } from "../src/auth/web-transport.js";
import type { ApiConfig } from "../src/core/config.js";
const local: ApiConfig = {
  environment: "development",
  host: "127.0.0.1",
  port: 3000,
};
describe("Modo navegador exclusivamente local", () => {
  it("deshabilitado por defecto; requiere opción explícita", () => {
    expect(loadWebMode(local, {})).toBe(false);
    expect(loadWebMode(local, { WEB_SESSION_MODE: "local" })).toBe(true);
  });
  it.each([
    { ...local, environment: "production" as const },
    { ...local, environment: "test" as const },
    { ...local, host: "0.0.0.0" },
    { ...local, host: "::1" },
    { ...local, port: 3030 },
  ])("rechaza configuración fuera de modo local: %j", (config) => {
    expect(() => loadWebMode(config, { WEB_SESSION_MODE: "local" })).toThrow(
      "WEB_SESSION_MODE_INVALID",
    );
  });
  it("rechaza valores desconocidos", () =>
    expect(() => loadWebMode(local, { WEB_SESSION_MODE: "unsafe" })).toThrow(
      "WEB_SESSION_MODE_INVALID",
    ));
});
