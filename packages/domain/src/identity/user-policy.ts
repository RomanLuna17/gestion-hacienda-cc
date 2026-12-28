import {
  permissionCatalog,
  type PermissionCode,
  type Role,
  type UserStatus,
} from "./permissions.js";

export type UserPolicyCode =
  | "INVALID_INPUT"
  | "PROTECTED_ACCOUNT"
  | "SELF_MANAGEMENT_FORBIDDEN"
  | "INVALID_USER_STATE";
export class UserPolicyError extends Error {
  constructor(public readonly code: UserPolicyCode) {
    super(code);
    this.name = "UserPolicyError";
  }
}

export function validateRole(value: unknown): Role {
  if (value !== "ADMIN" && value !== "EMPLEADO")
    throw new UserPolicyError("INVALID_INPUT");
  return value;
}

// Los ADMIN derivan sus permisos del rol. Empleado: conjunto positivo,
// sin codes reservados, desconocidos, ni duplicados.
export function validateEmployeePermissions(
  role: Role,
  input: unknown,
): readonly PermissionCode[] {
  if (!Array.isArray(input) || input.length > permissionCatalog.length)
    throw new UserPolicyError("INVALID_INPUT");
  if (role === "ADMIN" && input.length !== 0)
    throw new UserPolicyError("INVALID_INPUT");
  const result: PermissionCode[] = [];
  for (const value of input) {
    const item = permissionCatalog.find((p) => p.code === value && p.employee);
    if (!item || result.includes(item.code))
      throw new UserPolicyError("INVALID_INPUT");
    result.push(item.code);
  }
  return result.sort();
}

export function protectManagedAccount(
  actorId: string,
  target: { id: string; isOwner: boolean },
) {
  if (target.isOwner) throw new UserPolicyError("PROTECTED_ACCOUNT");
  if (target.id === actorId)
    throw new UserPolicyError("SELF_MANAGEMENT_FORBIDDEN");
}

export function enabledStatus(
  status: UserStatus,
  hasPassword: boolean,
): UserStatus {
  if (status !== "DISABLED") throw new UserPolicyError("INVALID_USER_STATE");
  // La reactivación es inmediata. Un invitado deshabilitado que nunca
  // definió contraseña vuelve a INVITED, no obtiene cuenta activa.
  return hasPassword ? "ACTIVE" : "INVITED";
}
