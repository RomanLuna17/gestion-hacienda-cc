// Comando explícito del operador, jamás una ruta HTTP. No aceptar contraseñas
// por argv/env/stdin redirigido. La entrada secreta se enmascara en TTY.
import { randomUUID } from "node:crypto";
import input from "@inquirer/input";
import passwordPrompt from "@inquirer/password";
import { bootstrapInstallation, BootstrapError } from "@hacienda/application";
import {
  normalizeCuit,
  normalizeEmail,
  requiredName,
  validatePassword,
  IdentityValidationError,
} from "@hacienda/domain";
import { createArgon2PasswordHasher } from "@hacienda/security";
import {
  createBootstrapRepository,
  createPgPool,
  DatabaseConfigError,
  loadMigrations,
  PgTransactionError,
  readConnectionString,
} from "@hacienda/persistence-pg";

function check(validation: () => unknown, message: string): true | string {
  try {
    validation();
    return true;
  } catch {
    return message;
  }
}

async function main() {
  if (
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    process.argv.length !== 2
  ) {
    console.error(
      JSON.stringify({
        event: "bootstrap_failed",
        code: "INTERACTIVE_TERMINAL_REQUIRED",
      }),
    );
    process.exitCode = 1;
    return;
  }

  const migrations = await loadMigrations();
  const migratorUrl = readConnectionString("migrator");
  const runtimeUrl = readConnectionString("runtime");
  const target = (url: string) => {
    const parsed = new URL(url);
    return JSON.stringify([
      parsed.hostname,
      parsed.port || "5432",
      parsed.pathname,
    ]);
  };
  if (target(migratorUrl) !== target(runtimeUrl)) {
    console.error(
      JSON.stringify({
        event: "bootstrap_failed",
        code: "DATABASE_TARGET_MISMATCH",
      }),
    );
    process.exitCode = 1;
    return;
  }
  const pool = createPgPool({
    connectionString: migratorUrl,
    role: "migrator",
    logError: (event) => console.error(JSON.stringify(event)),
  });
  try {
    const repository = createBootstrapRepository(pool, migrations);
    const state = await repository.getState();
    if (state === "INITIALIZED")
      throw new BootstrapError("ALREADY_INITIALIZED");
    if (state !== "EMPTY")
      throw new BootstrapError("INCONSISTENT_INSTALLATION");

    console.log(
      "Inicialización de empresa y administrador titular. Usar datos de prueba en desarrollo.",
    );
    const razonSocial = await input({
      message: "Razón social:",
      validate: (value) =>
        check(
          () => requiredName(value, "razonSocial"),
          "Ingresá una razón social (hasta 160 caracteres).",
        ),
    });
    const cuit = await input({
      message: "CUIT:",
      validate: (value) =>
        check(
          () => normalizeCuit(value),
          "CUIT inválido: revisá dígitos y verificador.",
        ),
    });
    const ownerName = await input({
      message: "Nombre del administrador titular:",
      validate: (value) =>
        check(
          () => requiredName(value, "name"),
          "Ingresá un nombre (hasta 160 caracteres).",
        ),
    });
    const ownerEmail = await input({
      message: "Email del titular:",
      validate: (value) =>
        check(() => normalizeEmail(value), "Ingresá un email válido."),
    });
    const password = await passwordPrompt({
      message: "Contraseña nueva (12 a 128 caracteres):",
      mask: "*",
      validate: (value) =>
        check(
          () => validatePassword(value),
          "Contraseña inválida; usá entre 12 y 128 caracteres.",
        ),
    });
    await passwordPrompt({
      message: "Repetí la contraseña:",
      mask: "*",
      validate: (value) =>
        value === password || "Las contraseñas no coinciden.",
    });

    const result = await bootstrapInstallation(
      { razonSocial, cuit, ownerName, ownerEmail, password },
      {
        repository,
        passwords: createArgon2PasswordHasher(),
        newId: randomUUID,
      },
    );
    console.log(
      JSON.stringify({ event: "installation_bootstrapped", ...result }),
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const code =
    error instanceof BootstrapError || error instanceof PgTransactionError
      ? error.code
      : error instanceof DatabaseConfigError
        ? "INVALID_MIGRATION_CONFIG"
        : error instanceof IdentityValidationError
          ? "INVALID_IDENTITY_FIELD"
          : error instanceof Error && error.name === "ExitPromptError"
            ? "BOOTSTRAP_CANCELLED"
            : "BOOTSTRAP_FAILED";
  console.error(JSON.stringify({ event: "bootstrap_failed", code }));
  process.exitCode = 1;
});
