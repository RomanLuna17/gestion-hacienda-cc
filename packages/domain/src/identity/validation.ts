export type IdentityField =
  "razonSocial" | "cuit" | "name" | "email" | "password";

export class IdentityValidationError extends Error {
  constructor(public readonly field: IdentityField) {
    super(`INVALID_IDENTITY_FIELD:${field}`);
    this.name = "IdentityValidationError";
  }
}

function containsControl(value: string): boolean {
  return Array.from(value).some((char) => {
    const point = char.codePointAt(0) ?? 0;
    return point < 32 || point === 127;
  });
}

export function requiredName(
  value: unknown,
  field: "razonSocial" | "name",
): string {
  if (typeof value !== "string") throw new IdentityValidationError(field);
  const result = value.trim();
  if (!result || result.length > 160 || containsControl(result)) {
    throw new IdentityValidationError(field);
  }
  return result;
}

// Identidad de email en ASCII, case-insensitive para toda la instalación.
// El email de invitación y login usarán exactamente la misma normalización.
export function normalizeEmail(value: unknown): string {
  if (typeof value !== "string") throw new IdentityValidationError("email");
  const trimmed = value.trim();
  if (!/^[\x21-\x7e]+$/.test(trimmed))
    throw new IdentityValidationError("email");
  const result = trimmed.toLowerCase();
  const parts = result.split("@");
  const local = parts[0] ?? "";
  const host = parts[1] ?? "";
  const validLocal =
    /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) &&
    !local.startsWith(".") &&
    !local.endsWith(".") &&
    !local.includes("..");
  const labels = host.split(".");
  const validHost =
    labels.length >= 2 &&
    labels.every((label) =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
    );
  if (
    parts.length !== 2 ||
    result.length > 254 ||
    local.length > 64 ||
    !validLocal ||
    !validHost
  ) {
    throw new IdentityValidationError("email");
  }
  return result;
}

// CUIT de la empresa: acepta 11 dígitos o formato XX-XXXXXXXX-X.
// Validación de estructura y dígito verificador, no consulta padrones.
export function normalizeCuit(value: unknown): string {
  if (typeof value !== "string") throw new IdentityValidationError("cuit");
  const raw = value.trim();
  if (!/^\d{11}$|^\d{2}-\d{8}-\d$/.test(raw))
    throw new IdentityValidationError("cuit");
  const digits = raw.replaceAll("-", "");
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2] as const;
  const sum = weights.reduce(
    (total, weight, i) => total + weight * Number(digits[i]),
    0,
  );
  const check = (11 - (sum % 11)) % 11;
  if (check === 10 || check !== Number(digits[10]) || /^0+$/.test(digits)) {
    throw new IdentityValidationError("cuit");
  }
  return digits;
}

// No aplicar trim ni normalizar Unicode a una contraseña.
export function validatePassword(value: unknown): string {
  if (typeof value !== "string") throw new IdentityValidationError("password");
  const length = Array.from(value).length;
  if (length < 12 || length > 128 || !value.trim() || containsControl(value)) {
    throw new IdentityValidationError("password");
  }
  return value;
}
