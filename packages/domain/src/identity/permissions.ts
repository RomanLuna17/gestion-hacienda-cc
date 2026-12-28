export const roles = ["ADMIN", "EMPLEADO"] as const;
export type Role = (typeof roles)[number];
export const userStatuses = ["INVITED", "ACTIVE", "DISABLED"] as const;
export type UserStatus = (typeof userStatuses)[number];

// Catálogo estable inicial de V1.2, p. 34. No autoriza un recurso por sí solo.
// La API validará sesión y alcance del objeto antes de cada operación.
export const permissionCatalog = [
  { code: "clients.read", employee: true },
  { code: "clients.write", employee: true },
  { code: "deals.read", employee: true },
  { code: "deals.draft.write", employee: true },
  { code: "documents.read", employee: true },
  { code: "documents.draft.write", employee: true },
  { code: "documents.confirm", employee: true },
  { code: "agenda.read", employee: true },
  { code: "reports.read", employee: true },
  { code: "payments.register", employee: true },
  { code: "payments.confirm", employee: true },
  { code: "interest.calculate", employee: true },
  { code: "interest.apply", employee: true },
  { code: "interest.waive", employee: true },
  { code: "installments.extend", employee: true },
  { code: "movements.reverse", employee: true },
  { code: "banks.read", employee: true },
  { code: "banks.write", employee: true },
  { code: "banks.verify", employee: true },
  { code: "banks.instructions", employee: true },
  { code: "users.manage", employee: false },
  { code: "company.manage", employee: false },
  { code: "policies.manage", employee: false },
  { code: "backups.manage", employee: false },
  { code: "services.manage", employee: false },
  { code: "notifications.manage", employee: false },
  { code: "audit.read", employee: false },
  { code: "owner.transfer", employee: false },
] as const;

export type PermissionCode = (typeof permissionCatalog)[number]["code"];
export type PermissionGrant = Readonly<{
  code: PermissionCode;
  allowed: boolean;
}>;
export interface PermissionSubject {
  readonly role: Role;
  readonly status: UserStatus;
  readonly isOwner: boolean;
  readonly grants: readonly PermissionGrant[];
}

export function hasPermission(
  subject: PermissionSubject,
  code: string,
): boolean {
  const permission = permissionCatalog.find((item) => item.code === code);
  if (!permission || subject.status !== "ACTIVE") return false;
  if (code === "owner.transfer")
    return subject.role === "ADMIN" && subject.isOwner === true;
  if (subject.role === "ADMIN") return true;
  if (subject.role !== "EMPLEADO" || !permission.employee) return false;
  const relevant = subject.grants.filter((grant) => grant.code === code);
  // Falla cerrado ante ausencia o datos contradictorios.
  return relevant.length === 1 && relevant[0]?.allowed === true;
}
