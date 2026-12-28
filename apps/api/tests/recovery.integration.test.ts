import { randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  bootstrapInstallation,
  createAuthService,
  createAccountService,
  createRecoveryService,
  type AccountMail,
  type MailStatus,
  createUserAdminService,
} from "@hacienda/application";
import {
  createAuthRepository,
  createAccountRepository,
  createRecoveryRepository,
  createBootstrapRepository,
  createPgPool,
  createUserAdminRepository,
  loadMigrations,
  readIntegrationUrls,
  runMigrations,
} from "@hacienda/persistence-pg";
import {
  createAccessTokenCodec,
  createArgon2PasswordHasher,
  createTokenMaterial,
} from "@hacienda/security";
import { createApp } from "../src/app.js";

const authUrl = "/api/v1/auth",
  userUrl = "/api/v1/users";
const password = "Contraseña ficticia prueba 03C!";
const ownerEmail = "titular@example.test";
const passwords = createArgon2PasswordHasher(),
  tokens = createTokenMaterial();
const access = createAccessTokenCodec(randomBytes(32).toString("hex"));

describe("Recuperación y correo HTTP + PostgreSQL 17 real — exclusivamente hacienda_test", () => {
  let migrator: ReturnType<typeof createPgPool>;
  let runtime: ReturnType<typeof createPgPool>;
  let migrations: Awaited<ReturnType<typeof loadMigrations>>;
  let dummyHash: string;
  let app: ReturnType<typeof createApp>;
  let ownerId: string;
  let ownerToken: string;
  let ownerRefresh: string;
  let messages: AccountMail[];
  let mailStatus: MailStatus;
  let verified = false;
  async function reset() {
    if (!verified) throw new Error("DB de pruebas no verificada");
    await migrator.query("DROP SCHEMA IF EXISTS core, docs, fin, ops CASCADE");
  }
  async function bootstrap(base = migrations) {
    return bootstrapInstallation(
      {
        razonSocial: "Consignación Demo",
        cuit: "30-12345678-1",
        ownerName: "Titular",
        ownerEmail,
        password,
      },
      {
        repository: createBootstrapRepository(migrator, base),
        passwords,
        newId: randomUUID,
      },
    );
  }
  function buildApp(enabled = true) {
    const mailer = {
      send: async (message: AccountMail) => {
        messages.push(message);
        return mailStatus;
      },
    };
    const mail = enabled ? { mailer } : {};
    return createApp({
      logError: vi.fn(),
      checkReadiness: async () => true,
      auth: createAuthService({
        repository: createAuthRepository(runtime),
        passwords,
        dummyHash,
        tokens,
        access,
        newId: randomUUID,
      }),
      recovery: createRecoveryService({
        repository: createRecoveryRepository(runtime),
        passwords,
        tokens,
        ...mail,
      }),
      accounts: createAccountService({
        repository: createAccountRepository(runtime),
        passwords,
      }),
      users: createUserAdminService({
        ...mail,
        repository: createUserAdminRepository(runtime),
        passwords,
        tokens,
        newId: randomUUID,
      }),
    });
  }
  beforeAll(async () => {
    const urls = readIntegrationUrls();
    runtime = createPgPool({
      connectionString: urls.runtime,
      role: "runtime",
      logError: () => {},
    });
    migrator = createPgPool({
      connectionString: urls.migrator,
      role: "migrator",
      logError: () => {},
    });
    for (const [pool, role] of [
      [runtime, "hacienda_runtime"],
      [migrator, "hacienda_migrator"],
    ] as const) {
      const { rows } =
        await pool.query(`SELECT current_database() AS db,current_user AS role,
        current_setting('server_version_num') AS major,rolsuper,rolcreatedb,rolcreaterole,rolbypassrls
        FROM pg_catalog.pg_roles WHERE rolname=current_user`);
      expect(rows[0]).toMatchObject({
        db: "hacienda_test",
        role,
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolbypassrls: false,
      });
      expect(rows[0]?.major).toMatch(/^17\d{4}$/);
    }
    verified = true;
    migrations = await loadMigrations();
    dummyHash = await passwords.hash(randomBytes(32).toString("base64url"));
  });
  beforeEach(async () => {
    await reset();
    messages = [];
    mailStatus = "ACCEPTED";
    await runMigrations(migrator, migrations);
    ownerId = (await bootstrap()).ownerId;
    app = buildApp();
    const session = await login(ownerEmail).expect(200);
    ownerToken = session.body.accessToken;
    ownerRefresh = session.body.refreshToken;
  });
  afterAll(async () => {
    try {
      if (verified) await reset();
    } finally {
      await Promise.all([runtime?.end(), migrator?.end()]);
    }
  });

  const newPassword = "Nueva clave segura de prueba 03C2B!";
  function login(email = ownerEmail, pw = password) {
    return request(app)
      .post(authUrl + "/login")
      .send({ email, password: pw });
  }
  function authPost(path: string, body: object, accessToken?: string) {
    const r = request(app).post(authUrl + path);
    if (accessToken) r.set("Authorization", "Bearer " + accessToken);
    return r.send(body);
  }
  function status(accessToken = ownerToken) {
    return request(app)
      .get(authUrl + "/email-verification")
      .set("Authorization", "Bearer " + accessToken);
  }
  function verifyRequest(accessToken = ownerToken, currentPassword = password) {
    return authPost(
      "/email-verification/request",
      { currentPassword },
      accessToken,
    );
  }
  function confirm(token: string, accessToken = ownerToken) {
    return authPost("/email-verification", { token }, accessToken);
  }
  function forgot(email = ownerEmail) {
    return authPost("/forgot", { email });
  }
  function resetPassword(token: string, pw = newPassword) {
    return authPost("/reset", { token, newPassword: pw });
  }
  function lastCode(kind: AccountMail["kind"]) {
    const m = [...messages].reverse().find((m) => m.kind === kind);
    if (!m || !("token" in m)) throw new Error("missing mail");
    return m.token;
  }
  async function verifyOwner() {
    await verifyRequest().expect(202);
    const code = lastCode("VERIFY_EMAIL");
    await confirm(code).expect(204);
    return code;
  }
  function invite(
    email = "employee@example.test",
    delivery: "EMAIL" | "LOCAL_MANUAL" = "EMAIL",
  ) {
    return request(app)
      .post(userUrl + "/invite")
      .set("Authorization", "Bearer " + ownerToken)
      .send({
        email,
        name: "Empleado",
        role: "EMPLEADO",
        permissions: ["clients.read"],
        delivery,
      });
  }
  function activate(code: string) {
    return authPost("/activate", { activationToken: code, password });
  }
  function userOp(id: string, op: string, revision: number, delivery?: string) {
    return request(app)
      .post(userUrl + "/" + id + "/" + op)
      .set("Authorization", "Bearer " + ownerToken)
      .send({ expectedRevision: revision, ...(delivery ? { delivery } : {}) });
  }
  function me(token = ownerToken) {
    return request(app)
      .get(authUrl + "/me")
      .set("Authorization", "Bearer " + token);
  }
  async function emailEmployee(email = "employee@example.test") {
    const i = await invite(email).expect(201);
    await activate(lastCode("INVITATION")).expect(204);
    const l = await login(email).expect(200);
    return {
      id: i.body.user.id,
      token: l.body.accessToken,
      refresh: l.body.refreshToken,
    };
  }

  it("bootstrap y activación manual no verifican correo; respuesta forgot uniforme", async () => {
    expect((await status().expect(200)).body).toEqual({
      emailVerified: false,
      mailEnabled: true,
    });
    const a = await forgot().expect(202);
    const b = await forgot("NOEXISTE@example.test").expect(202);
    const c = await forgot("x").expect(202);
    expect(a.body).toEqual(b.body);
    expect(a.body).toEqual(c.body);
    const i = await invite("manual@example.test", "LOCAL_MANUAL").expect(201);
    await activate(i.body.activationToken).expect(204);
    const l = await login("manual@example.test").expect(200);
    expect(
      (await status(l.body.accessToken).expect(200)).body.emailVerified,
    ).toBe(false);
    await forgot("manual@example.test").expect(202);
    expect(messages).toHaveLength(0);
  });
  it("verificación exige sesión propia, clave actual y código vigente; no cambia revisión", async () => {
    await authPost("/email-verification/request", {
      currentPassword: password,
    }).expect(401);
    await verifyRequest(
      ownerToken,
      "Clave errónea suficientemente larga",
    ).expect(401);
    expect(messages).toHaveLength(0);
    await verifyRequest().expect(202);
    const code = lastCode("VERIFY_EMAIL");
    const token = (
      await migrator.query(
        "SELECT token_hash,expires_at,created_at FROM core.account_tokens",
      )
    ).rows[0];
    expect(token.token_hash).toBe(tokens.digest(code));
    expect(
      token.expires_at.getTime() - token.created_at.getTime(),
    ).toBeGreaterThanOrEqual(1199999);
    const e = await emailEmployee();
    await confirm(code, e.token).expect(401);
    await confirm(code).expect(204);
    await confirm(code).expect(401);
    expect((await status().expect(200)).body.emailVerified).toBe(true);
    await me().expect(200);
    expect(
      (
        await migrator.query("SELECT revision FROM core.users WHERE id=$1", [
          ownerId,
        ])
      ).rows[0].revision,
    ).toBe(1);
  });
  it("reenvío de verificación revoca anterior y tipo de token no se cruza", async () => {
    await verifyRequest().expect(202);
    const first = lastCode("VERIFY_EMAIL");
    await verifyRequest().expect(202);
    const next = lastCode("VERIFY_EMAIL");
    expect(first).not.toBe(next);
    await confirm(first).expect(401);
    await resetPassword(next).expect(401);
    await confirm(next).expect(204);
    await forgot().expect(202);
    await confirm(lastCode("RESET_PASSWORD")).expect(401);
  });
  it("invitación EMAIL no expone código al administrador y verifica al activar", async () => {
    const i = await invite().expect(201);
    expect(i.body).toMatchObject({ delivery: "EMAIL", mailStatus: "ACCEPTED" });
    expect(i.body).not.toHaveProperty("activationToken");
    const code = lastCode("INVITATION");
    expect(
      (await migrator.query("SELECT token_hash,delivery FROM core.invitations"))
        .rows[0],
    ).toMatchObject({ token_hash: tokens.digest(code), delivery: "EMAIL" });
    await activate(code).expect(204);
    await activate(code).expect(401);
    const l = await login("employee@example.test").expect(200);
    expect(
      (await status(l.body.accessToken).expect(200)).body.emailVerified,
    ).toBe(true);
    expect((await status().expect(200)).body.emailVerified).toBe(false);
  });
  it("reenvío EMAIL invalida anterior y no permite degradar a manual", async () => {
    const i = await invite().expect(201);
    const first = lastCode("INVITATION");
    await userOp(i.body.user.id, "resend", 1, "LOCAL_MANUAL").expect(409);
    const r = await userOp(i.body.user.id, "resend", 1, "EMAIL").expect(200);
    expect(r.body).not.toHaveProperty("activationToken");
    await activate(first).expect(401);
    await activate(lastCode("INVITATION")).expect(204);
  });
  it("titular recupera clave, conserva identidad y revoca JWT, refresh y challenge; aviso sin secreto", async () => {
    await verifyOwner();
    const challenge = (await login().expect(409)).body.challengeToken;
    const response = await forgot(" TITULAR@EXAMPLE.TEST ").expect(202);
    expect(response.body).toEqual({ status: "accepted" });
    const code = lastCode("RESET_PASSWORD");
    await resetPassword(code).expect(204);
    await resetPassword(code).expect(401);
    await me().expect(401);
    await authPost("/refresh", { refreshToken: ownerRefresh }).expect(401);
    await authPost("/replace-session", { challengeToken: challenge }).expect(
      401,
    );
    await login().expect(401);
    const l = await login(ownerEmail, newPassword).expect(200);
    expect(l.body.user.isOwner).toBe(true);
    expect(messages.at(-1)).toEqual({
      kind: "PASSWORD_RESET_NOTICE",
      to: ownerEmail,
    });
    const audit = JSON.stringify(
      (await migrator.query("SELECT * FROM ops.audit_events")).rows,
    );
    for (const secret of [
      code,
      tokens.digest(code),
      password,
      newPassword,
      ownerToken,
    ])
      expect(audit).not.toContain(secret);
  });
  it("recuperación no afecta sesión del titular si otro empleado cambia su clave", async () => {
    const e = await emailEmployee();
    await forgot("employee@example.test").expect(202);
    await resetPassword(lastCode("RESET_PASSWORD")).expect(204);
    await me(e.token).expect(401);
    await me().expect(200);
    await login("employee@example.test", newPassword).expect(200);
  });
  it("reset expirado, sustituido, o emitido antes de cambio de revisión no funciona", async () => {
    await verifyOwner();
    await forgot().expect(202);
    const first = lastCode("RESET_PASSWORD");
    await forgot().expect(202);
    const second = lastCode("RESET_PASSWORD");
    await resetPassword(first).expect(401);
    await migrator.query(
      "UPDATE core.account_tokens SET created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour' WHERE token_hash=$1",
      [tokens.digest(second)],
    );
    await resetPassword(second).expect(401);
    await forgot().expect(202);
    const third = lastCode("RESET_PASSWORD");
    await request(app)
      .patch(authUrl + "/password")
      .set("Authorization", "Bearer " + ownerToken)
      .send({ currentPassword: password, newPassword })
      .expect(204);
    await resetPassword(third).expect(401);
  });
  it("baja y reactivación invalidan reset previo; olvidé sigue genérico", async () => {
    const e = await emailEmployee();
    await forgot("employee@example.test").expect(202);
    const code = lastCode("RESET_PASSWORD");
    await userOp(e.id, "disable", 2).expect(200);
    const count = messages.length;
    await forgot("employee@example.test").expect(202);
    expect(messages).toHaveLength(count);
    await userOp(e.id, "enable", 3).expect(200);
    await resetPassword(code).expect(401);
  });
  it("dos reset concurrentes consumen una sola vez", async () => {
    await verifyOwner();
    await forgot().expect(202);
    const code = lastCode("RESET_PASSWORD");
    const results = await Promise.all([
      resetPassword(code),
      resetPassword(code, "Otra clave recuperada de prueba!"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 401]);
    expect(
      (
        await migrator.query(
          "SELECT count(*)::int AS n FROM ops.audit_events WHERE action='user.password_reset'",
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it("fallo de auditoría revierte contraseña, token y sesión", async () => {
    await verifyOwner();
    await forgot().expect(202);
    const code = lastCode("RESET_PASSWORD");
    await migrator.query(
      "ALTER TABLE ops.audit_events ADD CONSTRAINT test_reset_audit CHECK(action<>'user.password_reset')",
    );
    await resetPassword(code).expect(500);
    await me().expect(200);
    expect(
      (
        await migrator.query(
          "SELECT used_at FROM core.account_tokens WHERE token_hash=$1",
          [tokens.digest(code)],
        )
      ).rows[0].used_at,
    ).toBeNull();
    await migrator.query(
      "ALTER TABLE ops.audit_events DROP CONSTRAINT test_reset_audit",
    );
    await resetPassword(code).expect(204);
  });
  it("SMTP fallido no entrega código al admin ni finge rollback; puede reenviar", async () => {
    mailStatus = "NOT_CONFIRMED";
    const i = await invite().expect(201);
    expect(i.body).toMatchObject({
      delivery: "EMAIL",
      mailStatus: "NOT_CONFIRMED",
    });
    expect(i.body).not.toHaveProperty("activationToken");
    expect(
      (
        await migrator.query("SELECT status FROM core.users WHERE id=$1", [
          i.body.user.id,
        ])
      ).rows[0].status,
    ).toBe("INVITED");
    await verifyRequest().expect(503);
    mailStatus = "ACCEPTED";
    await userOp(i.body.user.id, "resend", 1, "EMAIL").expect(200);
    await verifyRequest().expect(202);
    await confirm(lastCode("VERIFY_EMAIL")).expect(204);
    mailStatus = "NOT_CONFIRMED";
    await forgot().expect(202);
  });
  it("límite de solicitudes por correo devuelve la misma respuesta; no emite cuarta", async () => {
    await verifyOwner();
    for (let i = 0; i < 4; i++) await forgot().expect(202);
    expect(messages.filter((m) => m.kind === "RESET_PASSWORD")).toHaveLength(3);
  });
  it("sin correo configurado conserva modo manual y no escribe ni envía recuperación", async () => {
    app = buildApp(false);
    expect((await status().expect(200)).body).toEqual({
      emailVerified: false,
      mailEnabled: false,
    });
    await invite().expect(503);
    await verifyRequest().expect(503);
    await forgot().expect(202);
    expect(messages).toHaveLength(0);
    await invite("manual@example.test", "LOCAL_MANUAL").expect(201);
    expect(
      (
        await migrator.query(
          "SELECT count(*)::int AS n FROM core.account_tokens",
        )
      ).rows[0].n,
    ).toBe(0);
  });
  it("runtime no puede marcar correo ni consumir token por UPDATE directo", async () => {
    const e = await emailEmployee();
    await expect(
      runtime.query(
        "UPDATE core.users SET email_verified_at=now() WHERE id=$1",
        [e.id],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await forgot("employee@example.test").expect(202);
    await expect(
      runtime.query("UPDATE core.account_tokens SET used_at=now()"),
    ).rejects.toMatchObject({ code: "42501" });
  });
  it("upgrade 004→005 preserva historial, titular y sesión sin inventar verificación", async () => {
    await reset();
    const prior = migrations.filter((m) => m.version <= 4);
    await runMigrations(migrator, prior);
    ownerId = (await bootstrap(prior)).ownerId;
    ownerToken = (await login().expect(200)).body.accessToken;
    const history = (
      await migrator.query(
        "SELECT * FROM ops.schema_migrations ORDER BY version",
      )
    ).rows;
    expect(await runMigrations(migrator, migrations)).toMatchObject({
      applied: ["005_account_recovery.sql", "006_owner_transfer.sql"],
    });
    expect(
      (
        await migrator.query(
          "SELECT * FROM ops.schema_migrations WHERE version<=4 ORDER BY version",
        )
      ).rows,
    ).toEqual(history);
    await me().expect(200);
    expect((await status().expect(200)).body.emailVerified).toBe(false);
    await verifyOwner();
  });
});
