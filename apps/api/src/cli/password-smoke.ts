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
  activationToken: z.string().min(1),
  delivery: z.literal("LOCAL_MANUAL"),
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
    "Prueba local con titular ficticio: cambia la clave de un empleado temporal (no la del titular), lo deshabilita al finalizar y genera auditoría. No imprime secretos.",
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
  const employeeEmail = `smoke-${randomUUID()}@example.test`;
  const employeePassword = randomBytes(32).toString("base64url");
  const raw = await call(
    "/users/invite",
    "POST",
    {
      email: employeeEmail,
      name: "Empleado Smoke 03C2A",
      role: "EMPLEADO",
      permissions: ["clients.read"],
    },
    token,
  );
  check(raw.status === 201, "INVITE_FAILED");
  const invited = inviteSchema.parse(raw.value);
  console.log("OK 2 - invitado ficticio creado: " + employeeEmail);
  const path = "/users/" + invited.user.id;
  async function op(action: string, expectedRevision: number) {
    return call(path + "/" + action, "POST", { expectedRevision }, token);
  }
  const updatedPassword = randomBytes(32).toString("base64url");
  check(
    (
      await call("/auth/activate", "POST", {
        activationToken: invited.activationToken,
        password: employeePassword,
      })
    ).status === 204,
    "ACTIVATE_FAILED",
  );
  const employee = await logIn(employeeEmail, employeePassword);
  const pending = await call("/auth/login", "POST", {
    email: employeeEmail,
    password: employeePassword,
  });
  check(pending.status === 409, "CHALLENGE_FAILED");
  const challenge = conflictSchema.parse(pending.value);
  check(
    (
      await call(
        "/auth/password",
        "PATCH",
        {
          currentPassword: randomBytes(32).toString("base64url"),
          newPassword: updatedPassword,
        },
        employee.accessToken,
      )
    ).status === 401,
    "WRONG_PASSWORD_ACCEPTED",
  );
  check(
    (await call("/auth/me", "GET", undefined, employee.accessToken)).status ===
      200,
    "SESSION_REVOKED_PREMATURELY",
  );
  console.log("OK 3 - clave actual incorrecta rechazada sin revocar");
  check(
    (
      await call(
        "/auth/password",
        "PATCH",
        { currentPassword: employeePassword, newPassword: updatedPassword },
        employee.accessToken,
      )
    ).status === 204,
    "CHANGE_FAILED",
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
  console.log(
    "OK 4 - cambio confirmado, JWT, refresh y challenge anteriores inválidos",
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
  check(
    next.user.permissions.length === 1 &&
      next.user.permissions[0] === "clients.read",
    "GRANTS_CHANGED",
  );
  console.log("OK 5 - nuevo ingreso con la nueva clave y permisos intactos");
  const disabled = await op("disable", invited.user.revision + 2);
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
  console.log("OK 6 - empleado temporal deshabilitado, titular desconectado");
  console.log("PASSWORD_SMOKE_OK");
}
main().catch(() => {
  console.error(
    "PASSWORD_SMOKE_FAILED: revisar último paso correcto. Una cuenta temporal podría quedar activa o invitada; deshabilitarla por el flujo normal. Esperar 60 s antes de repetir. No se cambia la clave del titular.",
  );
  process.exitCode = 1;
});
