import {
  normalizeEmail,
  requiredName,
  validatePassword,
  validateRole,
  validateEmployeePermissions,
  IdentityValidationError,
  UserPolicyError,
  type Role,
  type UserStatus,
  type UserPolicyCode,
  type PermissionCode,
} from "@hacienda/domain";
import type { PasswordHasher } from "../identity/bootstrap.js";
import type { TokenMaterial } from "../auth/auth.js";

export type UserAdminErrorCode =
  | UserPolicyCode
  | "FORBIDDEN"
  | "USER_NOT_FOUND"
  | "EMAIL_IN_USE"
  | "REVISION_CONFLICT"
  | "INVALID_INVITATION";
export class UserAdminError extends Error {
  constructor(public readonly code: UserAdminErrorCode) {
    super(code);
    this.name = "UserAdminError";
  }
}
export interface AdminActor {
  readonly userId: string;
  readonly sessionId: string;
}
export interface ManagedUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly isOwner: boolean;
  readonly status: UserStatus;
  readonly revision: number;
  readonly permissions: readonly PermissionCode[];
  readonly hasActiveSession: boolean;
}
export interface UserPage {
  readonly users: readonly ManagedUser[];
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
}
export interface InvitationResult {
  readonly user: ManagedUser;
  readonly expiresAt: Date;
}
export interface InviteWrite {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly permissions: readonly PermissionCode[];
  readonly invitationId: string;
  readonly tokenHash: string;
}
export interface EditUserWrite {
  readonly name: string;
  readonly role: Role;
  readonly permissions: readonly PermissionCode[];
}
export type UserOperation = "disable" | "enable" | "revoke-sessions";

// Actor recibido de la autenticación HTTP, pero el adaptador debe verificar
// su sesión, autorización, protección y versión bajo los locks de escritura.
export interface UserAdminRepository {
  list(actor: AdminActor, limit: number, offset: number): Promise<UserPage>;
  invite(
    actor: AdminActor,
    data: InviteWrite,
    requestId: string,
  ): Promise<InvitationResult>;
  edit(
    actor: AdminActor,
    id: string,
    expectedRevision: number,
    data: EditUserWrite,
    requestId: string,
  ): Promise<ManagedUser>;
  transition(
    actor: AdminActor,
    id: string,
    expectedRevision: number,
    operation: UserOperation,
    requestId: string,
  ): Promise<ManagedUser>;
  resend(
    actor: AdminActor,
    id: string,
    expectedRevision: number,
    invitationId: string,
    tokenHash: string,
    requestId: string,
  ): Promise<InvitationResult>;
  canActivate(tokenHash: string): Promise<boolean>;
  activate(
    tokenHash: string,
    passwordHash: string,
    requestId: string,
  ): Promise<boolean>;
}
export interface UserAdminDependencies {
  readonly repository: UserAdminRepository;
  readonly passwords: PasswordHasher;
  readonly tokens: TokenMaterial;
  readonly newId: () => string;
}
function input<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (
      error instanceof IdentityValidationError ||
      error instanceof UserPolicyError
    )
      throw new UserAdminError("INVALID_INPUT");
    throw error;
  }
}
function editData(data: {
  name: string;
  role: Role;
  permissions: readonly string[];
}): EditUserWrite {
  return input(() => {
    const role = validateRole(data.role);
    return {
      name: requiredName(data.name, "name"),
      role,
      permissions: validateEmployeePermissions(role, data.permissions),
    };
  });
}
function validRevision(revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647)
    throw new UserAdminError("INVALID_INPUT");
}
export function createUserAdminService({
  repository,
  passwords,
  tokens,
  newId,
}: UserAdminDependencies) {
  return {
    list(actor: AdminActor, limit: number, offset: number) {
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > 2147483647
      )
        throw new UserAdminError("INVALID_INPUT");
      return repository.list(actor, limit, offset);
    },
    async invite(
      actor: AdminActor,
      data: {
        name: string;
        email: string;
        role: Role;
        permissions: readonly string[];
      },
      requestId: string,
    ) {
      const details = editData(data);
      const email = input(() => normalizeEmail(data.email));
      const activationToken = tokens.random();
      const result = await repository.invite(
        actor,
        {
          ...details,
          email,
          id: newId(),
          invitationId: newId(),
          tokenHash: tokens.digest(activationToken),
        },
        requestId,
      );
      // Exclusivamente entrega manual local. Ningún claim de verificación email.
      return {
        user: result.user,
        activationToken,
        expiresAt: result.expiresAt.toISOString(),
        delivery: "LOCAL_MANUAL" as const,
      };
    },
    edit(
      actor: AdminActor,
      id: string,
      revision: number,
      data: { name: string; role: Role; permissions: readonly string[] },
      requestId: string,
    ) {
      validRevision(revision);
      return repository.edit(actor, id, revision, editData(data), requestId);
    },
    transition(
      actor: AdminActor,
      id: string,
      revision: number,
      operation: UserOperation,
      requestId: string,
    ) {
      validRevision(revision);
      if (!["disable", "enable", "revoke-sessions"].includes(operation))
        throw new UserAdminError("INVALID_INPUT");
      return repository.transition(actor, id, revision, operation, requestId);
    },
    async resend(
      actor: AdminActor,
      id: string,
      revision: number,
      requestId: string,
    ) {
      validRevision(revision);
      const activationToken = tokens.random();
      const result = await repository.resend(
        actor,
        id,
        revision,
        newId(),
        tokens.digest(activationToken),
        requestId,
      );
      return {
        user: result.user,
        activationToken,
        expiresAt: result.expiresAt.toISOString(),
        delivery: "LOCAL_MANUAL" as const,
      };
    },
    async activate(
      activationToken: string,
      password: string,
      requestId: string,
    ) {
      if (!tokens.valid(activationToken))
        throw new UserAdminError("INVALID_INVITATION");
      const checkedPassword = input(() => validatePassword(password));
      const hash = tokens.digest(activationToken);
      // Comprobación económica previa, luego hash fuera de la transacción.
      // El puerto vuelve a comprobar bajo lock y consume una sola vez.
      if (!(await repository.canActivate(hash)))
        throw new UserAdminError("INVALID_INVITATION");
      const passwordHash = await passwords.hash(checkedPassword);
      if (!passwordHash.startsWith("$argon2id$"))
        throw new Error("PASSWORD_HASH_FAILED");
      if (!(await repository.activate(hash, passwordHash, requestId)))
        throw new UserAdminError("INVALID_INVITATION");
    },
  };
}
export type UserAdminService = ReturnType<typeof createUserAdminService>;
