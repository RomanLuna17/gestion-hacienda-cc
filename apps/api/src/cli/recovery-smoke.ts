import { randomBytes, randomUUID } from "node:crypto";
import input from "@inquirer/input";
import passwordPrompt from "@inquirer/password";
import { z } from "zod";
import { loadConfig } from "../core/config.js";

const sessionSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  user: z.object({ permissions: z.array(z.string()), isOwner: z.boolean() }),
});
const userSchema = z.object({
  id: z.string().uuid(),
  revision: z.number().int(),
  status: z.string(),
  permissions: z.array(z.string()),
});
const inviteSchema = z.object({
  user: userSchema,
  delivery: z.literal("EMAIL"),
  mailStatus: z.literal("ACCEPTED"),
});
const managedSchema = z.object({ user: userSchema });
const conflictSchema = z.object({
  error: z.object({ code: z.literal("SESSION_ACTIVE") }),
  challengeToken: z.string(),
});
function check(c: unknown, label: string): asserts c {
  if (!c) throw new Error(label);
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
  const base = `http://${host}:${config.port}/api/v1`;
  console.log(
    "Prueba local con titular ficticio: invita por Mailpit y recupera la clave de un empleado temporal (no la del titular). Abri http://127.0.0.1:8026 para leer los códigos. No imprime secretos.",
  );
  if (
    (await input({ message: "Escribí PRUEBA para continuar:" })) !== "PRUEBA"
  ) {
    console.log("Cancelado.");
    return;
  }
  const email = await input({ message: "Email del titular de prueba:" });
  const password = await passwordPrompt({
    message: "Contraseña del titular de prueba:",
    mask: "*",
  });
  async function call(
    path: string,
    method: "GET" | "POST" | "PATCH",
    payload?: unknown,
    token?: string,
  ) {
    const headers: Record<string, string> = {};
    if (method !== "GET") headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    const r = await fetch(base + path, {
      method,
      headers,
      ...(method !== "GET" ? { body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    return {
      status: r.status,
      value: r.status === 204 ? undefined : ((await r.json()) as unknown),
    };
  }
  async function logIn(who: string, pw: string, mayReplace = false) {
    const r = await call("/auth/login", "POST", { email: who, password: pw });
    if (r.status === 409 && mayReplace) {
      const conflict = conflictSchema.parse(r.value);
      check(
        (await input({
          message: "Hay sesión activa. Escribí REEMPLAZAR para cerrarla:",
        })) === "REEMPLAZAR",
        "CANCELLED",
      );
      const replaced = await call("/auth/replace-session", "POST", {
        challengeToken: conflict.challengeToken,
      });
      check(replaced.status === 200, "REPLACE_FAILED");
      return sessionSchema.parse(replaced.value);
    }
    check(r.status === 200, "LOGIN_FAILED");
    return sessionSchema.parse(r.value);
  }
  const owner = await logIn(email, password, true);
  check(
    owner.user.isOwner && owner.user.permissions.includes("users.manage"),
    "OWNER_REQUIRED",
  );
  const token = owner.accessToken;
  check(
    (await call("/users", "GET", undefined, token)).status === 200,
    "LIST_FAILED",
  );
  console.log("OK 1 - titular autenticado y listado autorizado");
  const employeeEmail = `recovery-${randomUUID()}@example.test`;
  const employeePassword = randomBytes(32).toString("base64url");
  const raw = await call(
    "/users/invite",
    "POST",
    {
      email: employeeEmail,
      name: "Empleado Smoke 03C2B",
      delivery: "EMAIL",
      role: "EMPLEADO",
      permissions: ["clients.read"],
    },
    token,
  );
  check(raw.status === 201, "INVITE_FAILED");
  const invited = inviteSchema.parse(raw.value);
  check(
    !Object.hasOwn(raw.value as object, "activationToken"),
    "EMAIL_TOKEN_EXPOSED",
  );
  console.log("OK 2 - invitación EMAIL para " + employeeEmail);
  console.log(
    "En Mailpit (http://127.0.0.1:8026), abrí el correo de invitación de ese destinatario.",
  );
  const inviteCode = await passwordPrompt({
    message: "Pegá solo el código de invitación:",
    mask: "*",
  });
  check(
    (
      await call("/auth/activate", "POST", {
        activationToken: inviteCode.trim(),
        password: employeePassword,
      })
    ).status === 204,
    "ACTIVATE_FAILED",
  );
  check(
    (
      await call("/auth/activate", "POST", {
        activationToken: inviteCode.trim(),
        password: employeePassword,
      })
    ).status === 401,
    "INVITE_REUSE",
  );
  const employee = await logIn(employeeEmail, employeePassword);
  const proof = await call(
    "/auth/email-verification",
    "GET",
    undefined,
    employee.accessToken,
  );
  check(
    proof.status === 200 &&
      z
        .object({
          emailVerified: z.literal(true),
          mailEnabled: z.literal(true),
        })
        .safeParse(proof.value).success,
    "EMAIL_NOT_VERIFIED",
  );
  console.log("OK 3 - activación de un uso, correo verificado y login");
  const pending = await call("/auth/login", "POST", {
    email: employeeEmail,
    password: employeePassword,
  });
  check(pending.status === 409, "CHALLENGE_FAILED");
  const challenge = conflictSchema.parse(pending.value);
  check(
    (await call("/auth/forgot", "POST", { email: employeeEmail })).status ===
      202,
    "FORGOT_FAILED",
  );
  console.log(
    "OK 4 - solicitud de recuperación aceptada. Actualizá Mailpit y abrí el correo de recuperación del mismo empleado.",
  );
  const resetCode = await passwordPrompt({
    message: "Pegá solo el código de recuperación:",
    mask: "*",
  });
  const updatedPassword = randomBytes(32).toString("base64url");
  check(
    (
      await call("/auth/reset", "POST", {
        token: resetCode.trim(),
        newPassword: updatedPassword,
      })
    ).status === 204,
    "RESET_FAILED",
  );
  check(
    (
      await call("/auth/reset", "POST", {
        token: resetCode.trim(),
        newPassword: updatedPassword,
      })
    ).status === 401,
    "RESET_REUSE",
  );
  check(
    (await call("/auth/me", "GET", undefined, employee.accessToken)).status ===
      401,
    "OLD_JWT_VALID",
  );
  check(
    (
      await call("/auth/refresh", "POST", {
        refreshToken: employee.refreshToken,
      })
    ).status === 401,
    "OLD_REFRESH_VALID",
  );
  check(
    (
      await call("/auth/replace-session", "POST", {
        challengeToken: challenge.challengeToken,
      })
    ).status === 401,
    "OLD_CHALLENGE_VALID",
  );
  check(
    (
      await call("/auth/login", "POST", {
        email: employeeEmail,
        password: employeePassword,
      })
    ).status === 401,
    "OLD_PASSWORD_VALID",
  );
  const next = await logIn(employeeEmail, updatedPassword);
  check(next.user.permissions.includes("clients.read"), "GRANTS_CHANGED");
  console.log(
    "OK 5 - nueva clave funciona, código y credenciales previas invalidados",
  );
  const disabled = await call(
    "/users/" + invited.user.id + "/disable",
    "POST",
    { expectedRevision: invited.user.revision + 2 },
    token,
  );
  check(
    disabled.status === 200 &&
      managedSchema.parse(disabled.value).user.status === "DISABLED",
    "DISABLE_FAILED",
  );
  check(
    (await call("/auth/me", "GET", undefined, next.accessToken)).status === 401,
    "DISABLED_ACCESS",
  );
  check(
    (await call("/auth/logout", "POST", {}, token)).status === 204,
    "OWNER_LOGOUT_FAILED",
  );
  console.log(
    "OK 6 - empleado ficticio deshabilitado. Revisá el aviso de clave restablecida en Mailpit.",
  );
  console.log("RECOVERY_SMOKE_OK");
}
main().catch(() => {
  console.error(
    "RECOVERY_SMOKE_FAILED: revisar último paso, disponibilidad de Mailpit y código de destinatario correcto. Una cuenta temporal puede quedar activa/invitada; deshabilitar por el flujo normal. No compartir secretos. Esperar límites antes de repetir.",
  );
  process.exitCode = 1;
});
