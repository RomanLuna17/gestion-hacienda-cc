import { describe, expect, it, vi } from "vitest";
import { createAccountService, type AccountRepository } from "../src/index.js";

const actor = { userId: "user", sessionId: "session" };
const input = {
  currentPassword: "Password de prueba vieja!",
  newPassword: "Password de prueba nueva!",
};
function fixture() {
  const repository: AccountRepository = {
    credentials: vi.fn(async () => ({
      userId: "user",
      revision: 4,
      status: "ACTIVE" as const,
      passwordHash: "prior-hash",
    })),
    changePassword: vi.fn(async () => true),
  };
  const passwords = {
    verify: vi.fn(async () => true),
    hash: vi.fn(async () => "new-hash"),
  };
  return {
    repository,
    passwords,
    service: createAccountService({ repository, passwords }),
  };
}
describe("Cambio de contraseña: caso de uso y puerto", () => {
  it("verifica clave actual, persiste únicamente hashes con revisión y sesión", async () => {
    const { repository, passwords, service } = fixture();
    await service.changePassword(actor, input, "request");
    expect(passwords.verify).toHaveBeenCalledWith(
      input.currentPassword,
      "prior-hash",
    );
    expect(passwords.hash).toHaveBeenCalledWith(input.newPassword);
    expect(repository.changePassword).toHaveBeenCalledExactlyOnceWith({
      ...actor,
      revision: 4,
      priorHash: "prior-hash",
      nextHash: "new-hash",
      requestId: "request",
    });
  });
  it.each([
    { ...input, newPassword: "short" },
    { ...input, newPassword: input.currentPassword },
    { ...input, currentPassword: "" },
  ])("rechaza entrada inválida sin leer ni escribir", async (value) => {
    const { service, repository, passwords } = fixture();
    await expect(
      service.changePassword(actor, value, "request"),
    ).rejects.toMatchObject({ code: "INVALID_PASSWORD_INPUT" });
    expect(repository.credentials).not.toHaveBeenCalled();
    expect(passwords.hash).not.toHaveBeenCalled();
  });
  it("no genera hash ni escribe si la clave actual es incorrecta", async () => {
    const { repository, passwords, service } = fixture();
    vi.mocked(passwords.verify).mockResolvedValueOnce(false);
    await expect(
      service.changePassword(actor, input, "request"),
    ).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(passwords.hash).not.toHaveBeenCalled();
    expect(repository.changePassword).not.toHaveBeenCalled();
  });
  it("rechaza sesión inexistente", async () => {
    const { service, repository, passwords } = fixture();
    vi.mocked(repository.credentials).mockResolvedValueOnce(undefined);
    await expect(
      service.changePassword(actor, input, "request"),
    ).rejects.toMatchObject({ code: "INVALID_SESSION" });
    expect(passwords.verify).not.toHaveBeenCalled();
  });
  it("no anuncia éxito cuando la sesión/revisión cambió durante Argon2", async () => {
    const { service, repository } = fixture();
    vi.mocked(repository.changePassword).mockResolvedValueOnce(false);
    await expect(
      service.changePassword(actor, input, "request"),
    ).rejects.toMatchObject({ code: "INVALID_SESSION" });
  });
});
