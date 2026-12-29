import {
  createPgPool,
  createAccountRepository,
  createOwnershipRepository,
  createRecoveryRepository,
  createAuthRepository,
  createUserAdminRepository,
  createReadinessCheck,
  DatabaseConfigError,
  loadMigrations,
  readConnectionString,
} from "@hacienda/persistence-pg";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createAuthService,
  createAccountService,
  createOwnershipService,
  createRecoveryService,
  createUserAdminService,
} from "@hacienda/application";
import {
  createAccessTokenCodec,
  createArgon2PasswordHasher,
  createTokenMaterial,
} from "@hacienda/security";
import { loadAuthConfig } from "./auth/config.js";
import { loadWebMode } from "./auth/web-transport.js";
import { createApp } from "./app.js";
import { loadConfig } from "./core/config.js";
import { loadMailMode, createMailpitMailer } from "./mail/mailpit.js";

async function main() {
  const config = loadConfig();
  const authConfig = loadAuthConfig(config);
  const web = loadWebMode(config);
  const mailer =
    loadMailMode(config) === "mailpit"
      ? createMailpitMailer((event) => console.error(JSON.stringify(event)))
      : undefined;
  const passwords = createArgon2PasswordHasher();
  const dummyHash = await passwords.hash(randomBytes(32).toString("base64url"));
  // Solo credenciales de runtime. Las migraciones nunca se ejecutan al arrancar.
  const connectionString = readConnectionString("runtime");
  const migrations = await loadMigrations();
  const pool = createPgPool({
    connectionString,
    role: "runtime",
    logError: (event) => console.error(JSON.stringify(event)),
  });
  const auth = createAuthService({
    repository: createAuthRepository(pool),
    passwords,
    dummyHash,
    tokens: createTokenMaterial(),
    access: createAccessTokenCodec(authConfig.secret),
    newId: randomUUID,
  });
  const users = createUserAdminService({
    ...(mailer ? { mailer } : {}),
    repository: createUserAdminRepository(pool),
    passwords,
    tokens: createTokenMaterial(),
    newId: randomUUID,
  });
  const app = createApp({
    auth,
    web,
    users,
    recovery: createRecoveryService({
      repository: createRecoveryRepository(pool),
      passwords,
      tokens: createTokenMaterial(),
      ...(mailer ? { mailer } : {}),
      onForgotFailure: (requestId) =>
        console.error(
          JSON.stringify({
            event: "account_recovery_request_failed",
            requestId,
          }),
        ),
    }),
    ownership: createOwnershipService({
      repository: createOwnershipRepository(pool),
      passwords,
      newId: randomUUID,
    }),
    accounts: createAccountService({
      repository: createAccountRepository(pool),
      passwords,
    }),
    logError: (event) => console.error(JSON.stringify(event)),
    checkReadiness: createReadinessCheck(pool, migrations),
  });
  const server = app.listen(config.port, config.host, () => {
    console.log(
      JSON.stringify({
        event: "api_started",
        host: config.host,
        port: config.port,
        environment: config.environment,
      }),
    );
  });

  let stopping = false;
  async function closePool() {
    try {
      await pool.end();
    } catch {
      console.error(JSON.stringify({ event: "pg_pool_close_failed" }));
      process.exitCode = 1;
    }
  }

  server.on("error", () => {
    console.error(JSON.stringify({ event: "api_listen_failed" }));
    process.exitCode = 1;
    if (!stopping) {
      stopping = true;
      void closePool();
    }
  });

  function shutdown() {
    if (stopping) return;
    stopping = true;
    const timeout = setTimeout(() => {
      server.closeAllConnections();
      process.exit(1);
    }, 10_000).unref();
    server.close((error) => {
      if (error) process.exitCode = 1;
      void closePool().finally(() => clearTimeout(timeout));
    });
  }

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      event: "api_start_failed",
      reason:
        error instanceof DatabaseConfigError
          ? error.message
          : error instanceof Error &&
              (error.message === "AUTH_NON_LOCAL_NOT_SUPPORTED" ||
                error.message === "MAIL_MODE_INVALID" ||
                error.message === "WEB_SESSION_MODE_INVALID" ||
                error.message ===
                  "Configuración inválida: JWT_SECRET (64 dígitos hexadecimales)")
            ? error.message
            : "CONFIG_OR_START_FAILED",
    }),
  );
  process.exitCode = 1;
});
