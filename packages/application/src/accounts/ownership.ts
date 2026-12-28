import { validatePassword } from "@hacienda/domain";
import { AuthError, type AuthCredentials } from "../auth/auth.js";
import type { PasswordHasher } from "../identity/bootstrap.js";
import type { AccountActor } from "./password.js";

export type OwnerCredentials = AuthCredentials & {
  role: "ADMIN" | "EMPLEADO";
  isOwner: boolean;
};
export type PendingOwnerTransfer = {
  id: string;
  sourceUserId: string;
  sourceName: string;
  targetUserId: string;
  targetName: string;
  expiresAt: string;
};
type Reauthenticated = AccountActor & {
  revision: number;
  priorHash: string;
  requestId: string;
};
export interface OwnershipRepository {
  credentials(actor: AccountActor): Promise<OwnerCredentials | undefined>;
  request(
    input: Reauthenticated & { id: string; targetUserId: string },
  ): Promise<boolean>;
  pending(actor: AccountActor): Promise<PendingOwnerTransfer[]>;
  accept(input: Reauthenticated & { id: string }): Promise<boolean>;
  cancel(actor: AccountActor, id: string, requestId: string): Promise<boolean>;
}
export class OwnershipError extends Error {
  constructor(public readonly code: "FORBIDDEN" | "TRANSFER_NOT_AVAILABLE") {
    super(code);
    this.name = "OwnershipError";
  }
}
export function createOwnershipService(deps: {
  repository: OwnershipRepository;
  passwords: PasswordHasher;
  newId: () => string;
}) {
  async function reauthenticate(
    actor: AccountActor,
    password: string,
    owner: boolean,
    requestId: string,
  ): Promise<Reauthenticated> {
    const credentials = await deps.repository.credentials(actor);
    if (
      !credentials ||
      credentials.userId !== actor.userId ||
      credentials.status !== "ACTIVE" ||
      !credentials.passwordHash
    )
      throw new AuthError("INVALID_SESSION");
    if (credentials.role !== "ADMIN" || credentials.isOwner !== owner)
      throw new OwnershipError("FORBIDDEN");
    let current: string;
    try {
      current = validatePassword(password);
    } catch {
      throw new AuthError("INVALID_CREDENTIALS");
    }
    if (!(await deps.passwords.verify(current, credentials.passwordHash)))
      throw new AuthError("INVALID_CREDENTIALS");
    return {
      ...actor,
      revision: credentials.revision,
      priorHash: credentials.passwordHash,
      requestId,
    };
  }
  return {
    async request(
      actor: AccountActor,
      targetUserId: string,
      password: string,
      requestId: string,
    ) {
      const proof = await reauthenticate(actor, password, true, requestId);
      const id = deps.newId();
      if (!(await deps.repository.request({ ...proof, id, targetUserId })))
        throw new OwnershipError("TRANSFER_NOT_AVAILABLE");
      return { id };
    },
    pending(actor: AccountActor) {
      return deps.repository.pending(actor);
    },
    async accept(
      actor: AccountActor,
      id: string,
      password: string,
      requestId: string,
    ) {
      const proof = await reauthenticate(actor, password, false, requestId);
      if (!(await deps.repository.accept({ ...proof, id })))
        throw new OwnershipError("TRANSFER_NOT_AVAILABLE");
    },
    async cancel(actor: AccountActor, id: string, requestId: string) {
      if (!(await deps.repository.cancel(actor, id, requestId)))
        throw new OwnershipError("TRANSFER_NOT_AVAILABLE");
    },
  };
}
export type OwnershipService = ReturnType<typeof createOwnershipService>;
