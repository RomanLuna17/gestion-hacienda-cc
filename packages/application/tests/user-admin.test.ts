import { describe, expect, it, vi } from "vitest";
import {
  createUserAdminService,
  type UserAdminRepository,
  type UserAdminDependencies,
  type ManagedUser,
} from "../src/index.js";

const actor = { userId: "actor", sessionId: "session" };
const user: ManagedUser = {
  id: "user",
  name: "Demo",
  email: "demo@example.test",
  role: "EMPLEADO",
  status: "INVITED",
  isOwner: false,
  revision: 1,
  permissions: ["clients.read"],
  hasActiveSession: false,
};
const invite = { user, expiresAt: new Date("2030-01-01") };
function fixture() {
  const repository: UserAdminRepository = {
    list: vi.fn(async () => ({
      users: [user],
      limit: 10,
      offset: 0,
      hasMore: false,
    })),
    invite: vi.fn(async () => invite),
    edit: vi.fn(async () => user),
    transition: vi.fn(async () => user),
    resend: vi.fn(async () => invite),
    canActivate: vi.fn(async () => true),
    activate: vi.fn(async () => true),
  };
  let next = 0;
  const deps: UserAdminDependencies = {
    repository,
    passwords: {
      hash: vi.fn(async () => "$argon2id$hash"),
      verify: vi.fn(async () => true),
    },
    tokens: {
      random: () => `opaque-${++next}`,
      digest: (t) => "digest:" + t,
      valid: vi.fn(() => true),
    },
    newId: () => "id",
  };
  return { repository, deps, service: createUserAdminService(deps) };
}
describe("casos de uso usuarios independientes de adaptadores", () => {
  it("normaliza identidad y solo escribe digest de invitación", async () => {
    const { service, repository } = fixture();
    const r = await service.invite(
      actor,
      {
        name: " Demo ",
        email: " DEMO@Example.test ",
        role: "EMPLEADO",
        permissions: ["clients.read"],
      },
      "req",
    );
    expect(repository.invite).toHaveBeenCalledWith(
      actor,
      {
        name: "Demo",
        email: "demo@example.test",
        role: "EMPLEADO",
        permissions: ["clients.read"],
        id: "id",
        invitationId: "id",
        tokenHash: "digest:opaque-1",
        delivery: "LOCAL_MANUAL",
      },
      "req",
    );
    expect(r).toMatchObject({
      activationToken: "opaque-1",
      delivery: "LOCAL_MANUAL",
    });
  });
  it("no invitar con permiso reservado ni activar rol lector", async () => {
    const { service, repository } = fixture();
    await expect(
      service.invite(
        actor,
        {
          name: "Demo",
          email: "demo@example.test",
          role: "EMPLEADO",
          permissions: ["users.manage"],
        },
        "req",
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(repository.invite).not.toHaveBeenCalled();
  });
  it("activación consume digest y hash, nunca contraseña", async () => {
    const { service, deps, repository } = fixture();
    await service.activate("opaque", "Contraseña de prueba 03C", "req");
    expect(repository.canActivate).toHaveBeenCalledWith("digest:opaque");
    expect(deps.passwords.hash).toHaveBeenCalledWith(
      "Contraseña de prueba 03C",
    );
    expect(repository.activate).toHaveBeenCalledWith(
      "digest:opaque",
      "$argon2id$hash",
      "req",
    );
  });
  it("invitación inválida no calcula hash ni intenta escribir", async () => {
    const { service, deps, repository } = fixture();
    vi.mocked(repository.canActivate).mockResolvedValueOnce(false);
    await expect(
      service.activate("opaque", "Contraseña de prueba 03C", "req"),
    ).rejects.toMatchObject({ code: "INVALID_INVITATION" });
    expect(deps.passwords.hash).not.toHaveBeenCalled();
    expect(repository.activate).not.toHaveBeenCalled();
  });
  it("si pierde carrera en consumo retorna error genérico", async () => {
    const { service, repository } = fixture();
    vi.mocked(repository.activate).mockResolvedValueOnce(false);
    await expect(
      service.activate("opaque", "Contraseña de prueba 03C", "req"),
    ).rejects.toMatchObject({ code: "INVALID_INVITATION" });
  });
  it("revisión inválida no accede a puerto de escritura", () => {
    const { service, repository } = fixture();
    expect(() =>
      service.transition(actor, "target", 0, "disable", "req"),
    ).toThrow("INVALID_INPUT");
    expect(repository.transition).not.toHaveBeenCalled();
  });
});
