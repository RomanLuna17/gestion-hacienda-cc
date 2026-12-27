// Contrato de infraestructura; no exponer URL ni passwords en errores.
export type DatabaseRole = "runtime" | "migrator";

const roleNames = {
  runtime: "hacienda_runtime",
  migrator: "hacienda_migrator",
} as const;

const variableNames = {
  runtime: "DATABASE_URL",
  migrator: "MIGRATION_DATABASE_URL",
} as const;

export class DatabaseConfigError extends Error {
  constructor(variable: string) {
    super(`Configuración de PostgreSQL inválida: ${variable}`);
    this.name = "DatabaseConfigError";
  }
}

export function validateConnectionString(
  raw: string | undefined,
  role: DatabaseRole,
  variable: string = variableNames[role],
): string {
  try {
    if (!raw || raw !== raw.trim()) throw new Error();
    const parsed = new URL(raw);
    // No admitir parámetros que sobreescriban usuario, DB, host o TLS.
    // Las opciones de TLS de producción serán explícitas, no URL arbitrarias.
    if (
      !["postgres:", "postgresql:"].includes(parsed.protocol) ||
      parsed.username !== roleNames[role] ||
      !parsed.password ||
      !parsed.hostname ||
      !/^\/[a-zA-Z0-9_]+$/.test(parsed.pathname) ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error();
    }
    return raw;
  } catch {
    throw new DatabaseConfigError(variable);
  }
}

export function readConnectionString(
  role: DatabaseRole,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return validateConnectionString(env[variableNames[role]], role);
}

// Las pruebas destructivas requieren DB dedicada y loopback. Nunca fallback a DATABASE_URL.
export function readIntegrationUrls(env: NodeJS.ProcessEnv = process.env) {
  const runtime = validateConnectionString(
    env.TEST_DATABASE_URL,
    "runtime",
    "TEST_DATABASE_URL",
  );
  const migrator = validateConnectionString(
    env.TEST_MIGRATION_DATABASE_URL,
    "migrator",
    "TEST_MIGRATION_DATABASE_URL",
  );
  const a = new URL(runtime);
  const b = new URL(migrator);
  if (
    a.hostname !== "127.0.0.1" ||
    b.hostname !== a.hostname ||
    a.port !== "55433" ||
    b.port !== a.port ||
    a.pathname !== "/hacienda_test" ||
    b.pathname !== a.pathname
  ) {
    throw new DatabaseConfigError(
      "TEST_DATABASE_URL / TEST_MIGRATION_DATABASE_URL (DB de pruebas aislada requerida)",
    );
  }
  return { runtime, migrator };
}
