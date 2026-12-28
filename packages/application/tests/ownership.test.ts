import { describe, expect, it, vi } from "vitest";
import {
  createOwnershipService,
  type OwnershipRepository,
} from "../src/accounts/ownership.js";

const actor = { userId: "user", sessionId: "session" };
const password = "Contraseña ficticia prueba 03C!";
function setup(isOwner = true) {
  const repository: OwnershipRepository = {
    credentials: vi.fn(async () => ({
      userId: actor.userId,
      revision: 3,
      passwordHash: "hash",
      status: "ACTIVE" as const,
      role: "ADMIN" as const,
      isOwner,
    })),
    request: vi.fn(async () => true),
    pending: vi.fn(async () => []),
    accept: vi.fn(async () => true),
    cancel: vi.fn(async () => true),
  };
  const passwords = {
    verify: vi.fn(async () => true),
    hash: vi.fn(async () => "newhash"),
  };
  const service = createOwnershipService({
    repository,
    passwords,
    newId: () => "transfer",
  });
  return { repository, passwords, service };
}
describe("Caso de uso de transferencia sin HTTP ni PostgreSQL", () => {
  it("solicitud delega sólo prueba y fotografía, nunca contraseña", async () => {
    const { service, repository } = setup();
    await expect(
      service.request(actor, "target", password, "request"),
    ).resolves.toEqual({ id: "transfer" });
    expect(repository.request).toHaveBeenCalledWith({
      ...actor,
      id: "transfer",
      targetUserId: "target",
      priorHash: "hash",
      revision: 3,
      requestId: "request",
    });
  });
  it("delegado no inicia, titular no acepta", async () => {
    const delegated = setup(false),
      owner = setup(true);
    await expect(
      delegated.service.request(actor, "target", password, "request"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      owner.service.accept(actor, "transfer", password, "request"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(delegated.repository.request).not.toHaveBeenCalled();
    expect(owner.repository.accept).not.toHaveBeenCalled();
  });
  it("contraseña incorrecta no escribe", async () => {
    const { service, repository, passwords } = setup();
    passwords.verify.mockResolvedValueOnce(false);
    await expect(
      service.request(actor, "target", password, "request"),
    ).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(repository.request).not.toHaveBeenCalled();
  });
  it("conflicto del adaptador se propaga sin reintentar", async () => {
    const { service, repository } = setup(false);
    vi.mocked(repository.accept).mockResolvedValueOnce(false);
    await expect(
      service.accept(actor, "transfer", password, "request"),
    ).rejects.toMatchObject({ code: "TRANSFER_NOT_AVAILABLE" });
    expect(repository.accept).toHaveBeenCalledTimes(1);
  });
  it("cancelación no requiere hash y no revela solicitudes ajenas", async () => {
    const { service, repository, passwords } = setup(false);
    vi.mocked(repository.cancel).mockResolvedValueOnce(false);
    await expect(
      service.cancel(actor, "transfer", "request"),
    ).rejects.toMatchObject({ code: "TRANSFER_NOT_AVAILABLE" });
    expect(passwords.verify).not.toHaveBeenCalled();
  });
});
