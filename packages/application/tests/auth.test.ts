import { describe, expect, it, vi } from "vitest";
import {
  createAuthService,
  type AuthDependencies,
  type AuthRepository,
  type AuthCredentials,
  type SessionView,
} from "../src/index.js";

const session: SessionView = {
  sessionId: "session-1",
  expiresAt: new Date("2030-01-01T00:00:00Z"),
  user: {
    id: "user-1",
    name: "Demo",
    email: "demo@example.test",
    role: "EMPLEADO",
    status: "ACTIVE",
    isOwner: false,
    grants: [{ code: "clients.read", allowed: true }],
  },
};
const creds: AuthCredentials = {
  userId: "user-1",
  status: "ACTIVE",
  revision: 1,
  passwordHash: "stored-hash",
};
function fixture() {
  const repository: AuthRepository = {
    credentials: vi.fn(async () => creds),
    login: vi.fn(async () => ({ kind: "session", session }) as const),
    replace: vi.fn(async () => ({ kind: "session", session }) as const),
    rotate: vi.fn(async () => ({ kind: "session", session }) as const),
    session: vi.fn(async () => session),
    logout: vi.fn(async () => true),
  };
  let next = 0;
  const deps: AuthDependencies = {
    repository,
    passwords: {
      hash: vi.fn(async () => "stored-hash"),
      verify: vi.fn(async () => true),
    },
    dummyHash: "dummy-hash",
    tokens: {
      random: vi.fn(() => `opaque-${++next}`),
      digest: vi.fn((t) => `digest:${t}`),
      valid: vi.fn(() => true),
    },
    access: {
      issue: vi.fn(async () => "access-token"),
      verify: vi.fn(async () => ({ sessionId: "session-1", userId: "user-1" })),
    },
    newId: () => "new-id",
  };
  return { deps, repository, auth: createAuthService(deps) };
}
describe("casos de uso auth independientes de infraestructura", () => {
  it("normaliza email y solo envía hashes de secretos al puerto de escritura", async () => {
    const { auth, deps, repository } = fixture();
    const password = "Contraseña larga prueba";
    const r = await auth.login(
      { email: " DEMO@Example.test ", password },
      "request-1",
    );
    expect(repository.credentials).toHaveBeenCalledWith("demo@example.test");
    expect(deps.passwords.verify).toHaveBeenCalledWith(password, "stored-hash");
    expect(repository.login).toHaveBeenCalledWith({
      userId: "user-1",
      revision: 1,
      passwordHash: "stored-hash",
      sessionId: "new-id",
      refreshHash: "digest:opaque-1",
      challengeHash: "digest:opaque-2",
      requestId: "request-1",
    });
    expect(r).toMatchObject({
      kind: "authenticated",
      session: {
        refreshToken: "opaque-1",
        accessToken: "access-token",
        user: { permissions: ["clients.read"] },
      },
    });
  });
  it.each(["absent", "disabled", "invited"] as const)(
    "usuario %s verifica dummy y no escribe",
    async (status) => {
      const { auth, deps, repository } = fixture();
      vi.mocked(repository.credentials).mockResolvedValueOnce(
        status === "absent"
          ? undefined
          : {
              ...creds,
              status: status === "disabled" ? "DISABLED" : "INVITED",
            },
      );
      await expect(
        auth.login(
          { email: "demo@example.test", password: "Contraseña larga prueba" },
          "id",
        ),
      ).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
      expect(deps.passwords.verify).toHaveBeenCalledWith(
        "Contraseña larga prueba",
        "dummy-hash",
      );
      expect(repository.login).not.toHaveBeenCalled();
    },
  );
  it("credencial incorrecta no crea sesión", async () => {
    const { auth, deps, repository } = fixture();
    vi.mocked(deps.passwords.verify).mockResolvedValueOnce(false);
    await expect(
      auth.login(
        { email: "demo@example.test", password: "Contraseña larga prueba" },
        "id",
      ),
    ).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(repository.login).not.toHaveBeenCalled();
  });
  it("challenge no emite JWT ni refresh", async () => {
    const { auth, deps, repository } = fixture();
    vi.mocked(repository.login).mockResolvedValueOnce({
      kind: "challenge",
      expiresAt: new Date("2030-01-01"),
    });
    const r = await auth.login(
      { email: "demo@example.test", password: "Contraseña larga prueba" },
      "id",
    );
    expect(r).toEqual({
      kind: "challenge",
      challengeToken: "opaque-2",
      expiresAt: new Date("2030-01-01").toISOString(),
    });
    expect(deps.access.issue).not.toHaveBeenCalled();
  });
  it("JWT válido no alcanza si sesión persistida está revocada", async () => {
    const { auth, repository } = fixture();
    vi.mocked(repository.session).mockResolvedValueOnce(undefined);
    await expect(auth.authenticate("jwt")).rejects.toMatchObject({
      code: "INVALID_SESSION",
    });
    expect(repository.session).toHaveBeenCalledWith("session-1", "user-1");
  });
  it("no emite tokens si la persistencia falla o confirma resultado incierto", async () => {
    const { auth, deps, repository } = fixture();
    vi.mocked(repository.login).mockRejectedValueOnce(
      new Error("COMMIT_OUTCOME_UNKNOWN"),
    );
    await expect(
      auth.login(
        { email: "demo@example.test", password: "Contraseña larga prueba" },
        "id",
      ),
    ).rejects.toThrow("COMMIT_OUTCOME_UNKNOWN");
    expect(deps.access.issue).not.toHaveBeenCalled();
  });
});
