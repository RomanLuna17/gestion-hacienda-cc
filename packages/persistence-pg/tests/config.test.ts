import { describe, expect, it } from "vitest";
import {
  readConnectionString,
  readIntegrationUrls,
  validateConnectionString,
} from "../src/config.js";

const runtime =
  "postgresql://hacienda_runtime:example@127.0.0.1:55432/hacienda_dev";
const testRuntime =
  "postgresql://hacienda_runtime:test@127.0.0.1:55433/hacienda_test";
const testMigrator =
  "postgresql://hacienda_migrator:test@127.0.0.1:55433/hacienda_test";

describe("configuración PG", () => {
  it("lee solo credenciales runtime para la API", () => {
    expect(readConnectionString("runtime", { DATABASE_URL: runtime })).toBe(
      runtime,
    );
  });

  it("no permite credenciales bootstrap/migrator como runtime", () => {
    expect(() =>
      validateConnectionString(
        runtime.replace("hacienda_runtime", "hacienda_bootstrap"),
        "runtime",
      ),
    ).toThrow("DATABASE_URL");
    expect(() =>
      validateConnectionString(
        runtime.replace("hacienda_runtime", "hacienda_migrator"),
        "runtime",
      ),
    ).toThrow("DATABASE_URL");
  });

  it.each([
    undefined,
    "",
    "http://hacienda_runtime:secret@127.0.0.1/db",
    "postgresql://hacienda_runtime@127.0.0.1/db",
    runtime + "?user=hacienda_bootstrap",
    runtime + "#private",
    " " + runtime,
  ])("rechaza URL inválida sin mostrar valores", (url) => {
    expect(() => validateConnectionString(url, "runtime")).toThrow(
      /^Configuración de PostgreSQL inválida: DATABASE_URL$/,
    );
  });

  it("exige URLs aisladas explícitas para pruebas", () => {
    expect(
      readIntegrationUrls({
        TEST_DATABASE_URL: testRuntime,
        TEST_MIGRATION_DATABASE_URL: testMigrator,
      }),
    ).toEqual({
      runtime: testRuntime,
      migrator: testMigrator,
    });
    expect(() => readIntegrationUrls({ DATABASE_URL: runtime })).toThrow(
      "TEST_DATABASE_URL",
    );
  });

  it.each([
    runtime,
    testRuntime.replace("hacienda_test", "hacienda_dev"),
    testRuntime.replace("55433", "55432"),
    testRuntime.replace("127.0.0.1", "otro-host"),
  ])("no permite usar una DB distinta en pruebas", (url) => {
    expect(() =>
      readIntegrationUrls({
        TEST_DATABASE_URL: url,
        TEST_MIGRATION_DATABASE_URL: testMigrator,
      }),
    ).toThrow("DB de pruebas aislada");
  });
});
