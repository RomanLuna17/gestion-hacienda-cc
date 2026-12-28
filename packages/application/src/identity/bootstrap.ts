import {
  normalizeCuit,
  normalizeEmail,
  requiredName,
  validatePassword,
} from "@hacienda/domain";

export type BootstrapState = "EMPTY" | "INITIALIZED" | "INCONSISTENT";
export type BootstrapErrorCode =
  | "ALREADY_INITIALIZED"
  | "INCONSISTENT_INSTALLATION"
  | "SCHEMA_NOT_READY"
  | "BOOTSTRAP_ROLE_REQUIRED"
  | "PASSWORD_HASH_FAILED";

export class BootstrapError extends Error {
  constructor(public readonly code: BootstrapErrorCode) {
    super(code);
    this.name = "BootstrapError";
  }
}

export interface BootstrapInput {
  readonly razonSocial: string;
  readonly cuit: string;
  readonly ownerName: string;
  readonly ownerEmail: string;
  readonly password: string;
}

export interface BootstrapWrite {
  readonly company: Readonly<{ id: string; razonSocial: string; cuit: string }>;
  readonly owner: Readonly<{
    id: string;
    name: string;
    email: string;
    passwordHash: string;
  }>;
  readonly audit: Readonly<{ id: string; requestId: string }>;
}

export interface BootstrapResult {
  readonly companyId: string;
  readonly ownerId: string;
}

// Puerto de aplicación: una operación atómica específica. El adaptador se
// encarga de lock + estado actual + inserciones + auditoría + COMMIT.
export interface BootstrapRepository {
  getState(): Promise<BootstrapState>;
  initialize(data: BootstrapWrite): Promise<void>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, encoded: string): Promise<boolean>;
}

export interface BootstrapDependencies {
  readonly repository: BootstrapRepository;
  readonly passwords: PasswordHasher;
  readonly newId: () => string;
}

export async function bootstrapInstallation(
  input: BootstrapInput,
  dependencies: BootstrapDependencies,
): Promise<BootstrapResult> {
  const razonSocial = requiredName(input.razonSocial, "razonSocial");
  const cuit = normalizeCuit(input.cuit);
  const name = requiredName(input.ownerName, "name");
  const email = normalizeEmail(input.ownerEmail);
  const password = validatePassword(input.password);

  // Chequeo temprano para evitar el coste de hash en inicializaciones repetidas.
  const state = await dependencies.repository.getState();
  if (state === "INITIALIZED") throw new BootstrapError("ALREADY_INITIALIZED");
  if (state !== "EMPTY") throw new BootstrapError("INCONSISTENT_INSTALLATION");

  const passwordHash = await dependencies.passwords.hash(password);
  if (!passwordHash.startsWith("$argon2id$"))
    throw new BootstrapError("PASSWORD_HASH_FAILED");
  const companyId = dependencies.newId();
  const ownerId = dependencies.newId();

  // El puerto debe volver a verificar el estado bajo lock; getState es solo
  // informativo. No pasar la contraseña en claro ni retornarla.
  await dependencies.repository.initialize({
    company: { id: companyId, razonSocial, cuit },
    owner: { id: ownerId, name, email, passwordHash },
    audit: { id: dependencies.newId(), requestId: dependencies.newId() },
  });
  return { companyId, ownerId };
}
