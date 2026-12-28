import { describe, expect, it, vi } from "vitest";
import {
  bootstrapInstallation,
  type BootstrapDependencies,
  type BootstrapState,
  type BootstrapWrite,
} from "../src/index.js";

const input = {
  razonSocial: " Demo ",
  cuit: "30-12345678-1",
  ownerName: " Titular Demo ",
  ownerEmail: "OWNER@EXAMPLE.TEST ",
  password: "Demo prueba 12345",
};
function deps(state: BootstrapState = "EMPTY") {
  let next = 0;
  const initialize = vi.fn(async (_data: BootstrapWrite) => {});
  const getState = vi.fn(async () => state);
  const hash = vi.fn(async (_password: string) => "$argon2id$fixture");
  const dependencies: BootstrapDependencies = {
    repository: { getState, initialize },
    passwords: { hash, verify: vi.fn(async () => false) },
    newId: () => `id-${++next}`,
  };
  return { dependencies, initialize, getState, hash };
}

describe("caso de uso bootstrap", () => {
  it("normaliza datos, inyecta IDs/hash y el puerto no recibe contraseña", async () => {
    const { dependencies, initialize, hash } = deps();
    expect(await bootstrapInstallation(input, dependencies)).toEqual({
      companyId: "id-1",
      ownerId: "id-2",
    });
    expect(hash).toHaveBeenCalledExactlyOnceWith(input.password);
    expect(initialize).toHaveBeenCalledExactlyOnceWith({
      company: { id: "id-1", razonSocial: "Demo", cuit: "30123456781" },
      owner: {
        id: "id-2",
        name: "Titular Demo",
        email: "owner@example.test",
        passwordHash: "$argon2id$fixture",
      },
      audit: { id: "id-3", requestId: "id-4" },
    });
    expect(JSON.stringify(initialize.mock.calls)).not.toContain(input.password);
  });

  it("valida antes de acceder a persistencia o calcular hash", async () => {
    const { dependencies, getState, hash, initialize } = deps();
    await expect(
      bootstrapInstallation({ ...input, cuit: "invalid" }, dependencies),
    ).rejects.toThrow("INVALID_IDENTITY_FIELD:cuit");
    expect(getState).not.toHaveBeenCalled();
    expect(hash).not.toHaveBeenCalled();
    expect(initialize).not.toHaveBeenCalled();
  });

  it.each(["INITIALIZED", "INCONSISTENT"] as const)(
    "estado %s impide inicializar",
    async (state) => {
      const { dependencies, hash, initialize } = deps(state);
      await expect(
        bootstrapInstallation(input, dependencies),
      ).rejects.toMatchObject({
        code:
          state === "INITIALIZED"
            ? "ALREADY_INITIALIZED"
            : "INCONSISTENT_INSTALLATION",
      });
      expect(hash).not.toHaveBeenCalled();
      expect(initialize).not.toHaveBeenCalled();
    },
  );

  it("si el proveedor de hash devuelve texto inválido no escribe", async () => {
    const { dependencies, hash, initialize } = deps();
    hash.mockResolvedValueOnce(input.password);
    await expect(
      bootstrapInstallation(input, dependencies),
    ).rejects.toMatchObject({ code: "PASSWORD_HASH_FAILED" });
    expect(initialize).not.toHaveBeenCalled();
  });

  it("no reporta éxito si el puerto rechaza la escritura", async () => {
    const { dependencies, initialize } = deps();
    initialize.mockRejectedValueOnce(new Error("COMMIT_OUTCOME_UNKNOWN"));
    await expect(bootstrapInstallation(input, dependencies)).rejects.toThrow(
      "COMMIT_OUTCOME_UNKNOWN",
    );
  });
});
