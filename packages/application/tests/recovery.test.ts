import { describe, expect, it, vi } from "vitest";
import {
  createRecoveryService,
  type RecoveryRepository,
  type AccountMailer,
  type AccountMail,
} from "../src/index.js";

const actor = { userId: "user", sessionId: "session" };
const expiresAt = new Date("2030-01-01");
const destination = { email: "demo@example.test", expiresAt };
function fixture() {
  const repo: RecoveryRepository = {
    credentials: vi.fn(async () => ({
      userId: "user",
      revision: 3,
      status: "ACTIVE" as const,
      passwordHash: "prior",
      emailVerified: false,
    })),
    issueVerification: vi.fn(async () => destination),
    confirmVerification: vi.fn(async () => true),
    issueReset: vi.fn(async () => destination),
    canReset: vi.fn(async () => true),
    reset: vi.fn(async () => destination.email),
  };
  const passwords = {
    verify: vi.fn(async () => true),
    hash: vi.fn(async () => "argon-hash"),
  };
  const tokens = {
    random: () => "opaque",
    digest: (s: string) => "digest:" + s,
    valid: vi.fn(() => true),
  };
  const mailer: AccountMailer = {
    send: vi.fn(async (_message: AccountMail) => "ACCEPTED" as const),
  };
  const service = createRecoveryService({
    repository: repo,
    passwords,
    tokens,
    mailer,
  });
  return { repo, passwords, tokens, mailer, service };
}
describe("Casos de uso recuperación independientes de SMTP y PostgreSQL", () => {
  it("verificación reautentica, almacena digest y solo después entrega código", async () => {
    const { service, repo, passwords, mailer } = fixture();
    await service.requestVerification(
      actor,
      "Contraseña ficticia de prueba",
      "req",
    );
    expect(passwords.verify).toHaveBeenCalledWith(
      "Contraseña ficticia de prueba",
      "prior",
    );
    expect(repo.issueVerification).toHaveBeenCalledExactlyOnceWith({
      ...actor,
      revision: 3,
      priorHash: "prior",
      tokenHash: "digest:opaque",
      requestId: "req",
    });
    expect(mailer.send).toHaveBeenCalledExactlyOnceWith({
      kind: "VERIFY_EMAIL",
      to: destination.email,
      token: "opaque",
      expiresAt,
    });
    expect(
      vi.mocked(repo.issueVerification).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(mailer.send).mock.invocationCallOrder[0]!);
  });
  it("si escritura falla no envía código", async () => {
    const { service, repo, mailer } = fixture();
    vi.mocked(repo.issueVerification).mockResolvedValueOnce(undefined);
    await expect(
      service.requestVerification(actor, "Password de prueba!", "req"),
    ).rejects.toMatchObject({ code: "INVALID_SESSION" });
    expect(mailer.send).not.toHaveBeenCalled();
  });
  it("forgot desconocido no revela ni envía; normaliza email", async () => {
    const { service, repo, mailer } = fixture();
    vi.mocked(repo.issueReset).mockResolvedValueOnce(undefined);
    await expect(
      service.forgot(" DEMO@Example.test ", "req"),
    ).resolves.toBeUndefined();
    expect(repo.issueReset).toHaveBeenCalledWith(
      "demo@example.test",
      "digest:opaque",
      "req",
    );
    expect(mailer.send).not.toHaveBeenCalled();
  });
  it("forgot ante fallo de persistencia mantiene resultado genérico y no envía", async () => {
    const { service, repo, mailer } = fixture();
    vi.mocked(repo.issueReset).mockRejectedValueOnce(new Error("DB_TEST"));
    await expect(
      service.forgot("demo@example.test", "req"),
    ).resolves.toBeUndefined();
    expect(mailer.send).not.toHaveBeenCalled();
  });
  it("reset inválido no gasta Argon2 ni escribe", async () => {
    const { service, repo, passwords, mailer } = fixture();
    vi.mocked(repo.canReset).mockResolvedValueOnce(false);
    await expect(
      service.reset("opaque", "Contraseña nueva larga!", "req"),
    ).rejects.toMatchObject({ code: "INVALID_ACCOUNT_TOKEN" });
    expect(passwords.hash).not.toHaveBeenCalled();
    expect(repo.reset).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });
  it("cuando reset pierde carrera no envía aviso", async () => {
    const { service, repo, mailer } = fixture();
    vi.mocked(repo.reset).mockResolvedValueOnce(undefined);
    await expect(
      service.reset("opaque", "Contraseña nueva larga!", "req"),
    ).rejects.toMatchObject({ code: "INVALID_ACCOUNT_TOKEN" });
    expect(mailer.send).not.toHaveBeenCalled();
  });
  it("reset confirmado avisa sin secreto aunque SMTP falle", async () => {
    const { service, repo, mailer } = fixture();
    vi.mocked(mailer.send).mockRejectedValueOnce(new Error("smtp"));
    await expect(
      service.reset("opaque", "Contraseña nueva larga!", "req"),
    ).resolves.toBeUndefined();
    expect(repo.reset).toHaveBeenCalledExactlyOnceWith(
      "digest:opaque",
      "argon-hash",
      "req",
    );
    expect(mailer.send).toHaveBeenCalledExactlyOnceWith({
      kind: "PASSWORD_RESET_NOTICE",
      to: destination.email,
    });
  });
});
