import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/core/config.js";

describe("configuración", () => {
  it("arranca por defecto exclusivamente en loopback", () => {
    expect(loadConfig({})).toEqual({
      host: "127.0.0.1",
      port: 3000,
      environment: "development",
    });
  });

  it("permite configurar el puerto y el contexto explícitamente", () => {
    expect(
      loadConfig({ API_PORT: "8080", API_HOST: "0.0.0.0", NODE_ENV: "test" }),
    ).toEqual({
      host: "0.0.0.0",
      port: 8080,
      environment: "test",
    });
  });

  it.each(["0", "-1", "65536", "3000.5", " 3000", "03", "1e3", "", "abc"])(
    "rechaza un puerto inválido: %j",
    (port) => {
      expect(() => loadConfig({ API_PORT: port })).toThrow("API_PORT");
    },
  );

  it("rechaza hosts y entornos inválidos", () => {
    expect(() =>
      loadConfig({ API_HOST: "host-invalido", NODE_ENV: "otro" }),
    ).toThrow(/API_HOST.*NODE_ENV/);
  });

  it("no muestra valores del entorno en errores", () => {
    expect(() => loadConfig({ API_PORT: "ejemplo-no-imprimir" })).toThrow(
      /^Configuración inválida: API_PORT$/,
    );
  });
});
