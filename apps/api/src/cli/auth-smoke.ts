import input from "@inquirer/input";
import passwordPrompt from "@inquirer/password";
import { z } from "zod";
import { loadConfig } from "../core/config.js";

const sessionSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  sessionExpiresAt: z.string(),
});
const challengeSchema = z.object({
  error: z.object({ code: z.literal("SESSION_ACTIVE") }),
  challengeToken: z.string().min(1),
});
const errorSchema = z.object({ error: z.object({ code: z.string() }) });
function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}
async function main() {
  const config = loadConfig();
  if (
    config.environment !== "development" ||
    !["127.0.0.1", "::1"].includes(config.host) ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    process.argv.length !== 2
  )
    throw new Error("SMOKE_LOCAL_INTERACTIVE_ONLY");
  const host = config.host === "::1" ? "[::1]" : "127.0.0.1";
  const base = `http://${host}:${config.port}/api/v1/auth`;
  console.log(
    "Prueba exclusivamente local con una cuenta FICTICIA. Reemplaza sesiones de esa cuenta, provoca una revocación por reuso y termina con logout. Quedan registros de auditoría.",
  );
  const consent = await input({ message: "Escribí PRUEBA para continuar:" });
  if (consent !== "PRUEBA") {
    console.log("Cancelado.");
    return;
  }
  const email = await input({ message: "Email del usuario de prueba:" });
  const password = await passwordPrompt({
    message: "Contraseña del usuario de prueba:",
    mask: "*",
  });
  async function call(
    path: string,
    method: "GET" | "POST",
    payload?: unknown,
    token?: string,
  ) {
    const headers: Record<string, string> = {};
    if (method === "POST") headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    const r = await fetch(base + path, {
      method,
      headers,
      ...(method === "POST" ? { body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    const value: unknown = r.status === 204 ? undefined : await r.json();
    return { status: r.status, value };
  }
  async function logIn() {
    const r = await call("/login", "POST", { email, password });
    if (r.status === 409) {
      const c = challengeSchema.parse(r.value);
      // Consentimiento explícito para cerrar una sesión ya existente.
      const answer = await input({
        message:
          "Ya hay una sesión activa. Escribí REEMPLAZAR para cerrarla e ingresar:",
      });
      check(answer === "REEMPLAZAR", "SMOKE_CANCELLED");
      const replacement = await call("/replace-session", "POST", {
        challengeToken: c.challengeToken,
      });
      check(replacement.status === 200, "SMOKE_REPLACE_FAILED");
      return sessionSchema.parse(replacement.value);
    }
    check(r.status === 200, "SMOKE_LOGIN_FAILED");
    return sessionSchema.parse(r.value);
  }
  const first = await logIn();
  console.log("OK 1 - login");
  check(
    (await call("/me", "GET", undefined, first.accessToken)).status === 200,
    "SMOKE_ME_FAILED",
  );
  console.log("OK 2 - identidad autenticada");
  const conflict = await call("/login", "POST", { email, password });
  check(conflict.status === 409, "SMOKE_CONFLICT_FAILED");
  const challenge = challengeSchema.parse(conflict.value);
  check(
    (await call("/me", "GET", undefined, first.accessToken)).status === 200,
    "SMOKE_PREMATURE_REVOCATION",
  );
  console.log(
    "OK 3 - segundo login solicita confirmación, anterior sigue vigente",
  );
  const replaced = await call("/replace-session", "POST", {
    challengeToken: challenge.challengeToken,
  });
  check(replaced.status === 200, "SMOKE_REPLACE_FAILED");
  const second = sessionSchema.parse(replaced.value);
  check(
    (await call("/me", "GET", undefined, first.accessToken)).status === 401,
    "SMOKE_OLD_ACCESS_STILL_VALID",
  );
  check(
    (
      await call("/replace-session", "POST", {
        challengeToken: challenge.challengeToken,
      })
    ).status === 401,
    "SMOKE_CHALLENGE_REUSED",
  );
  console.log("OK 4 - reemplazo confirmado y challenge de un uso");
  const rotated = await call("/refresh", "POST", {
    refreshToken: second.refreshToken,
  });
  check(rotated.status === 200, "SMOKE_ROTATION_FAILED");
  const third = sessionSchema.parse(rotated.value);
  check(
    third.refreshToken !== second.refreshToken &&
      third.sessionExpiresAt === second.sessionExpiresAt,
    "SMOKE_ROTATION_INVALID",
  );
  console.log("OK 5 - refresh rotado sin extender vencimiento");
  const replay = await call("/refresh", "POST", {
    refreshToken: second.refreshToken,
  });
  check(
    replay.status === 401 && errorSchema.safeParse(replay.value).success,
    "SMOKE_REPLAY_ACCEPTED",
  );
  check(
    (await call("/me", "GET", undefined, third.accessToken)).status === 401,
    "SMOKE_REPLAY_NOT_REVOKED",
  );
  console.log("OK 6 - reuso detectado, familia revocada");
  const last = await logIn();
  check(
    (await call("/logout", "POST", {}, last.accessToken)).status === 204,
    "SMOKE_LOGOUT_FAILED",
  );
  check(
    (await call("/me", "GET", undefined, last.accessToken)).status === 401,
    "SMOKE_LOGOUT_NOT_REVOKED",
  );
  check(
    (await call("/refresh", "POST", { refreshToken: last.refreshToken }))
      .status === 401,
    "SMOKE_LOGOUT_REFRESH_VALID",
  );
  console.log("OK 7 - logout confirmado y acceso revocado");
  console.log("AUTH_SMOKE_OK");
}
main().catch(() => {
  // Nunca imprimir mensajes de fetch/Zod ni datos de entrada/respuesta.
  console.error(
    "AUTH_SMOKE_FAILED: revisá disponibilidad, credenciales de prueba, migraciones y límites. Si hay una sesión activa, repetir requiere confirmación explícita. Esperá 60 s antes de repetir.",
  );
  process.exitCode = 1;
});
