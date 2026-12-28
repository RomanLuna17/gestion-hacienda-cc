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
    "Prueba local con titular ficticio: crea un empleado de prueba (queda deshabilitado al finalizar) y genera auditoría. No imprime códigos, contraseñas ni tokens.",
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
      name: "Empleado Smoke 03C1",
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
  const resentRaw = await op("resend", invited.user.revision);
  check(resentRaw.status === 200, "RESEND_FAILED");
  const resent = inviteSchema.parse(resentRaw.value);
  check(
    (
      await call("/auth/activate", "POST", {
        activationToken: invited.activationToken,
        password: employeePassword,
      })
    ).status === 401,
    "OLD_INVITE_VALID",
  );
  check(
    (
      await call("/auth/activate", "POST", {
        activationToken: resent.activationToken,
        password: employeePassword,
      })
    ).status === 204,
    "ACTIVATE_FAILED",
  );
  check(
    (
      await call("/auth/activate", "POST", {
        activationToken: resent.activationToken,
        password: employeePassword,
      })
    ).status === 401,
    "INVITE_REUSED",
  );
  console.log("OK 3 - reenvío, activación y código de un solo uso");
  const employee = await logIn(employeeEmail, employeePassword);
  check(
    employee.user.permissions.length === 1 &&
      employee.user.permissions[0] === "clients.read",
    "GRANTS_FAILED",
  );
  check(
    (await call("/users", "GET", undefined, employee.accessToken)).status ===
      403,
    "EMPLOYEE_ADMIN_ACCESS",
  );
  console.log("OK 4 - login empleado y administración denegada");
  const editedRaw = await call(
    path,
    "PATCH",
    {
      expectedRevision: resent.user.revision + 1,
      name: "Empleado Smoke 03C1",
      role: "EMPLEADO",
      permissions: ["clients.write"],
    },
    token,
  );
  check(editedRaw.status === 200, "EDIT_FAILED");
  const edited = managedSchema.parse(editedRaw.value).user;
  check(
    (await call("/auth/me", "GET", undefined, employee.accessToken)).status ===
      401,
    "OLD_SESSION_VALID",
  );
  check(
    (
      await call("/auth/refresh", "POST", {
        refreshToken: employee.refreshToken,
      })
    ).status === 401,
    "OLD_REFRESH_VALID",
  );
  const employee2 = await logIn(employeeEmail, employeePassword);
  check(
    employee2.user.permissions.length === 1 &&
      employee2.user.permissions[0] === "clients.write",
    "GRANTS_NOT_UPDATED",
  );
  console.log("OK 5 - permisos modificados y sesión anterior revocada");
  const disabledRaw = await op("disable", edited.revision);
  check(disabledRaw.status === 200, "DISABLE_FAILED");
  const disabled = managedSchema.parse(disabledRaw.value).user;
  check(disabled.status === "DISABLED", "STATUS_FAILED");
  check(
    (await call("/auth/me", "GET", undefined, employee2.accessToken)).status ===
      401,
    "DISABLED_ACCESS",
  );
  const enabledRaw = await op("enable", disabled.revision);
  check(enabledRaw.status === 200, "ENABLE_FAILED");
  const enabled = managedSchema.parse(enabledRaw.value).user;
  check(enabled.status === "ACTIVE", "ENABLE_STATUS");
  const employee3 = await logIn(employeeEmail, employeePassword);
  console.log("OK 6 - baja y reactivación inmediata");
  const final = await op("disable", enabled.revision);
  check(
    final.status === 200 &&
      managedSchema.parse(final.value).user.status === "DISABLED",
    "FINAL_DISABLE_FAILED",
  );
  check(
    (await call("/auth/me", "GET", undefined, employee3.accessToken)).status ===
      401,
    "FINAL_REVOKE_FAILED",
  );
  check(
    (await call("/auth/logout", "POST", {}, token)).status === 204,
    "OWNER_LOGOUT_FAILED",
  );
  console.log("OK 7 - empleado de prueba deshabilitado y titular desconectado");
  console.log("USERS_SMOKE_OK");
}
main().catch(() => {
  console.error(
    "USERS_SMOKE_FAILED: revisar último paso correcto, API, credenciales y límites. Una cuenta ficticia creada puede quedar pendiente; no borrar registros ni reintentar a ciegas. Esperar 60 s.",
  );
  process.exitCode = 1;
});
