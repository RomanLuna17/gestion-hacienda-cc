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
  createUserAdminService,
} from "@hacienda/application";
import {
  createAuthRepository,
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

describe("Administración HTTP + PostgreSQL 17 real — exclusivamente hacienda_test", () => {
  let migrator: ReturnType<typeof createPgPool>;
  let runtime: ReturnType<typeof createPgPool>;
  let migrations: Awaited<ReturnType<typeof loadMigrations>>;
  let dummyHash: string;
  let app: ReturnType<typeof createApp>;
  let ownerId: string;
  let ownerToken: string;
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
  function buildApp() {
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
      users: createUserAdminService({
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
    await runMigrations(migrator, migrations);
    ownerId = (await bootstrap()).ownerId;
    app = buildApp();
    ownerToken = (await login(ownerEmail).expect(200)).body.accessToken;
  });
  afterAll(async () => {
    try {
      if (verified) await reset();
    } finally {
      await Promise.all([runtime?.end(), migrator?.end()]);
    }
  });
  function login(email: string) {
    return request(app)
      .post(authUrl + "/login")
      .send({ email, password });
  }
  function me(token: string) {
    return request(app)
      .get(authUrl + "/me")
      .set("Authorization", "Bearer " + token);
  }
  function refresh(token: string) {
    return request(app)
      .post(authUrl + "/refresh")
      .send({ refreshToken: token });
  }
  function list(token = ownerToken, query = "") {
    return request(app)
      .get(userUrl + query)
      .set("Authorization", "Bearer " + token);
  }
  function invite(
    email = "empleado@example.test",
    role = "EMPLEADO",
    permissions = ["clients.read"],
    token = ownerToken,
  ) {
    return request(app)
      .post(userUrl + "/invite")
      .set("Authorization", "Bearer " + token)
      .send({ email, name: " Empleado Demo ", role, permissions });
  }
  function activate(token: string, pw = password) {
    return request(app)
      .post(authUrl + "/activate")
      .send({ activationToken: token, password: pw });
  }
  function operation(
    id: string,
    expectedRevision: number,
    action: string,
    token = ownerToken,
  ) {
    return request(app)
      .post(userUrl + "/" + id + "/" + action)
      .set("Authorization", "Bearer " + token)
      .send({ expectedRevision });
  }
  function edit(
    id: string,
    expectedRevision: number,
    role: string,
    permissions: string[],
    token = ownerToken,
  ) {
    return request(app)
      .patch(userUrl + "/" + id)
      .set("Authorization", "Bearer " + token)
      .send({ expectedRevision, name: "Nuevo nombre", role, permissions });
  }
  async function active(
    email = "empleado@example.test",
    role = "EMPLEADO",
    permissions = ["clients.read"],
  ) {
    const i = await invite(email, role, permissions).expect(201);
    await activate(i.body.activationToken).expect(204);
    const l = await login(email).expect(200);
    return {
      id: i.body.user.id as string,
      revision: 2,
      accessToken: l.body.accessToken as string,
      refreshToken: l.body.refreshToken as string,
    };
  }
  it("lista paginada autorizada, titular y sesión sin exponer hashes", async () => {
    await invite().expect(201);
    const a = await list(ownerToken, "?limit=1&offset=0").expect(200);
    expect(a.body.users).toHaveLength(1);
    expect(a.body.hasMore).toBe(true);
    const b = await list(ownerToken, "?limit=1&offset=1").expect(200);
    expect(b.body.users).toHaveLength(1);
    expect(b.body.hasMore).toBe(false);
    const rows = [...a.body.users, ...b.body.users];
    expect(rows).toContainEqual(
      expect.objectContaining({
        id: ownerId,
        isOwner: true,
        role: "ADMIN",
        status: "ACTIVE",
        hasActiveSession: true,
      }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        isOwner: false,
        status: "INVITED",
        hasActiveSession: false,
        permissions: ["clients.read"],
      }),
    );
    expect(JSON.stringify(rows)).not.toContain("password");
    await list(ownerToken, "?limit=101").expect(400);
    await request(app).get(userUrl).expect(401);
  });
  it("invitación y activación local de un uso; hash Argon2id, auditoría sin secretos", async () => {
    const i = await invite(" EMPLEADO@Example.test ").expect(201);
    expect(i.body.delivery).toBe("LOCAL_MANUAL");
    expect(i.body.user).toMatchObject({
      email: "empleado@example.test",
      name: "Empleado Demo",
      status: "INVITED",
      revision: 1,
    });
    const hash = (
      await migrator.query(
        "SELECT token_hash,expires_at,created_at FROM core.invitations",
      )
    ).rows[0];
    expect(hash?.token_hash).toBe(tokens.digest(i.body.activationToken));
    expect(hash?.expires_at.getTime() - hash?.created_at.getTime()).toBe(
      24 * 60 * 60 * 1000,
    );
    await login("empleado@example.test").expect(401);
    await activate(i.body.activationToken).expect(204);
    await activate(i.body.activationToken).expect(401);
    const row = (
      await migrator.query(
        "SELECT status,password_hash,revision FROM core.users WHERE id=$1",
        [i.body.user.id],
      )
    ).rows[0];
    expect(row).toMatchObject({ status: "ACTIVE", revision: 2 });
    expect(await passwords.verify(password, row?.password_hash)).toBe(true);
    const l = await login("empleado@example.test").expect(200);
    expect(l.body.user.permissions).toEqual(["clients.read"]);
    const audit = (
      await migrator.query(
        "SELECT action,before_data,after_data FROM ops.audit_events WHERE entity_type='user'",
      )
    ).rows;
    expect(audit.map((r) => r.action).sort()).toEqual([
      "user.activated",
      "user.invited",
    ]);
    const text = JSON.stringify(audit);
    for (const secret of [
      i.body.activationToken,
      tokens.digest(i.body.activationToken),
      password,
      row?.password_hash,
      "empleado@example.test",
    ])
      expect(text).not.toContain(secret);
  });
  it("empleado no puede listar, invitar, editar ni administrar cuentas", async () => {
    const employee = await active();
    await list(employee.accessToken).expect(403);
    await invite("otro@example.test", "ADMIN", [], employee.accessToken).expect(
      403,
    );
    await edit(ownerId, 1, "EMPLEADO", [], employee.accessToken).expect(403);
    await operation(ownerId, 1, "disable", employee.accessToken).expect(403);
  });
  it("valida rol, grants reservados/duplicados, cuerpo extra, origin y UUID", async () => {
    await invite("a@example.test", "LECTOR", []).expect(400);
    await invite("a@example.test", "EMPLEADO", ["users.manage"]).expect(400);
    await invite("a@example.test", "EMPLEADO", ["owner.transfer"]).expect(400);
    await invite("a@example.test", "EMPLEADO", [
      "clients.read",
      "clients.read",
    ]).expect(400);
    await invite("a@example.test", "ADMIN", ["clients.read"]).expect(400);
    await request(app)
      .post(userUrl + "/invite")
      .set("Authorization", "Bearer " + ownerToken)
      .send({
        name: "Otro",
        email: "x@example.test",
        role: "ADMIN",
        permissions: [],
        isOwner: true,
      })
      .expect(400);
    await request(app)
      .get(userUrl)
      .set("Origin", "https://example.test")
      .set("Authorization", "Bearer " + ownerToken)
      .expect(403);
    await operation("not-a-uuid", 1, "disable").expect(400);
    expect(
      (await migrator.query("SELECT count(*) AS total FROM core.users")).rows[0]
        ?.total,
    ).toBe("1");
  });
  it("correo único normalizado y carrera de invitación sin duplicados", async () => {
    const results = await Promise.all([
      invite(" EMPLEADO@Example.test "),
      invite("empleado@example.test"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const failure = results.find((r) => r.status === 409);
    expect(failure?.body.error.code).toBe("EMAIL_IN_USE");
    expect(
      (await migrator.query("SELECT count(*) AS total FROM core.invitations"))
        .rows[0]?.total,
    ).toBe("1");
  });
  it("reenvío invalida anterior y controla revisión", async () => {
    const i = await invite().expect(201);
    const r = await operation(i.body.user.id, 1, "resend").expect(200);
    expect(r.body.activationToken).not.toBe(i.body.activationToken);
    expect(r.body.user.revision).toBe(2);
    await operation(i.body.user.id, 1, "resend").expect(409);
    await activate(i.body.activationToken).expect(401);
    await activate(r.body.activationToken).expect(204);
  });
  it("expiración, desconocido y consumido devuelven mismo error genérico", async () => {
    const i = await invite().expect(201);
    await migrator.query(
      "UPDATE core.invitations SET created_at=now()-interval '25 hours',expires_at=now()-interval '1 hour'",
    );
    const expired = await activate(i.body.activationToken).expect(401);
    const unknown = await activate(tokens.random()).expect(401);
    expect(expired.body.error.code).toBe("INVALID_INVITATION");
    expect(unknown.body.error.code).toBe(expired.body.error.code);
    expect(
      (
        await migrator.query(
          "SELECT status,password_hash FROM core.users WHERE id=$1",
          [i.body.user.id],
        )
      ).rows[0],
    ).toEqual({ status: "INVITED", password_hash: null });
  });
  it("consumo concurrente de invitación produce un único ganador", async () => {
    const i = await invite().expect(201);
    const results = await Promise.all([
      activate(i.body.activationToken),
      activate(i.body.activationToken),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 401]);
    expect(
      (
        await migrator.query("SELECT revision FROM core.users WHERE id=$1", [
          i.body.user.id,
        ])
      ).rows[0]?.revision,
    ).toBe(2);
    expect(
      (
        await migrator.query(
          "SELECT count(*) AS n FROM ops.audit_events WHERE action='user.activated'",
        )
      ).rows[0]?.n,
    ).toBe("1");
  });
  it("edición de permisos/rol invalida acceso y refresh, revisiones obsoletas no escriben", async () => {
    const e = await active();
    const change = await edit(e.id, 2, "EMPLEADO", ["clients.write"]).expect(
      200,
    );
    expect(change.body.user).toMatchObject({
      revision: 3,
      permissions: ["clients.write"],
      hasActiveSession: false,
    });
    await me(e.accessToken).expect(401);
    await refresh(e.refreshToken).expect(401);
    const stale = await edit(e.id, 2, "ADMIN", []).expect(409);
    expect(stale.body.error.code).toBe("REVISION_CONFLICT");
    const l = await login("empleado@example.test").expect(200);
    expect(l.body.user.permissions).toEqual(["clients.write"]);
    await edit(e.id, 3, "ADMIN", []).expect(200);
    await me(l.body.accessToken).expect(401);
    const admin = await login("empleado@example.test").expect(200);
    expect(admin.body.user.role).toBe("ADMIN");
    expect(admin.body.user.permissions).toContain("users.manage");
    expect(admin.body.user.permissions).not.toContain("owner.transfer");
  });
  it("delegado puede gestionar otro empleado pero no titular ni a sí mismo", async () => {
    const admin = await active("admin@example.test", "ADMIN", []);
    await list(admin.accessToken).expect(200);
    await invite(
      "e2@example.test",
      "EMPLEADO",
      ["clients.read"],
      admin.accessToken,
    ).expect(201);
    for (const action of ["disable", "enable", "revoke-sessions", "resend"]) {
      const r = await operation(ownerId, 1, action, admin.accessToken).expect(
        403,
      );
      expect(r.body.error.code).toBe("PROTECTED_ACCOUNT");
    }
    await edit(ownerId, 1, "EMPLEADO", [], admin.accessToken).expect(403);
    const self = await operation(
      admin.id,
      2,
      "disable",
      admin.accessToken,
    ).expect(403);
    expect(self.body.error.code).toBe("SELF_MANAGEMENT_FORBIDDEN");
    await me(ownerToken).expect(200);
  });
  it("titular tampoco puede autodesactivarse ni alterarse por ruta genérica", async () => {
    await operation(ownerId, 1, "disable").expect(403);
    await edit(ownerId, 1, "EMPLEADO", []).expect(403);
    await me(ownerToken).expect(200);
  });
  it("baja y reactivación inmediata conservan clave pero jamás reactivan sesión", async () => {
    const e = await active();
    const d = await operation(e.id, 2, "disable").expect(200);
    expect(d.body.user).toMatchObject({
      status: "DISABLED",
      revision: 3,
      hasActiveSession: false,
    });
    await me(e.accessToken).expect(401);
    await refresh(e.refreshToken).expect(401);
    await login("empleado@example.test").expect(401);
    const on = await operation(e.id, 3, "enable").expect(200);
    expect(on.body.user).toMatchObject({
      status: "ACTIVE",
      revision: 4,
      hasActiveSession: false,
    });
    await login("empleado@example.test").expect(200);
    await refresh(e.refreshToken).expect(401);
  });
  it("baja de INVITED revoca código; reactivar vuelve INVITED y exige nuevo código", async () => {
    const i = await invite().expect(201);
    await operation(i.body.user.id, 1, "disable").expect(200);
    await activate(i.body.activationToken).expect(401);
    const e = await operation(i.body.user.id, 2, "enable").expect(200);
    expect(e.body.user.status).toBe("INVITED");
    await activate(i.body.activationToken).expect(401);
    const resent = await operation(i.body.user.id, 3, "resend").expect(200);
    await activate(resent.body.activationToken).expect(204);
  });
  it("revocación administrativa invalida challenge, JWT y refresh", async () => {
    const e = await active();
    const c = await login("empleado@example.test").expect(409);
    const revoked = await operation(e.id, 2, "revoke-sessions").expect(200);
    expect(revoked.body.user).toMatchObject({
      status: "ACTIVE",
      revision: 3,
      hasActiveSession: false,
    });
    await request(app)
      .post(authUrl + "/replace-session")
      .send({ challengeToken: c.body.challengeToken })
      .expect(401);
    await me(e.accessToken).expect(401);
    await refresh(e.refreshToken).expect(401);
    await login("empleado@example.test").expect(200);
  });
  it("actor revocado no puede escribir aunque se invoque el puerto sin middleware", async () => {
    const admin = await active("admin@example.test", "ADMIN", []);
    const claims = await access.verify(admin.accessToken);
    expect(claims).toBeDefined();
    await operation(admin.id, 2, "disable").expect(200);
    await expect(
      createUserAdminRepository(runtime).invite(
        { userId: admin.id, sessionId: claims!.sessionId },
        {
          id: randomUUID(),
          email: "after@example.test",
          name: "Otro",
          role: "ADMIN",
          permissions: [],
          invitationId: randomUUID(),
          tokenHash: tokens.digest(tokens.random()),
          delivery: "LOCAL_MANUAL",
        },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: "INVALID_SESSION" });
    expect(
      (
        await migrator.query(
          "SELECT count(*) AS n FROM core.users WHERE email_norm='after@example.test'",
        )
      ).rows[0]?.n,
    ).toBe("0");
  });
  it("dos administradores que se desactivan mutuamente: un ganador, sin deadlock", async () => {
    const a = await active("a@example.test", "ADMIN", []);
    const b = await active("b@example.test", "ADMIN", []);
    const results = await Promise.all([
      operation(a.id, 2, "disable", b.accessToken),
      operation(b.id, 2, "disable", a.accessToken),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    await me(ownerToken).expect(200);
    const count = await migrator.query(
      "SELECT count(*) AS n FROM core.users WHERE status='DISABLED'",
    );
    expect(count.rows[0]?.n).toBe("1");
  });
  it("fallo de escritura en nuevo reenvío revierte revocación anterior", async () => {
    const i = await invite().expect(201);
    const claims = await access.verify(ownerToken);
    await expect(
      createUserAdminRepository(runtime).resend(
        { userId: ownerId, sessionId: claims!.sessionId },
        i.body.user.id,
        1,
        randomUUID(),
        tokens.digest(i.body.activationToken),
        randomUUID(),
        "LOCAL_MANUAL",
      ),
    ).rejects.toThrow();
    const r = (await migrator.query("SELECT revoked_at FROM core.invitations"))
      .rows[0];
    expect(r?.revoked_at).toBeNull();
    await activate(i.body.activationToken).expect(204);
  });
  it("sin cupo comercial: 15 empleados más titular, paginación consistente", async () => {
    for (let i = 0; i < 15; i++)
      await invite(`empleado${i}@example.test`).expect(201);
    // Un usuario más también se admite; 15 es carga de referencia, no cupo.
    await invite("extra@example.test").expect(201);
    const result = await list().expect(200);
    expect(result.body.users).toHaveLength(17);
  });
  it("runtime mantiene límites: no borrar usuarios, alterar titularidad/email, catálogo o secretos de invitación", async () => {
    await invite().expect(201);
    for (const sql of [
      "DELETE FROM core.users",
      "UPDATE core.users SET is_owner=false",
      "UPDATE core.users SET email_norm='x@example.test'",
      "DELETE FROM core.permissions",
      "DELETE FROM core.invitations",
      "UPDATE core.invitations SET token_hash=repeat('a',64)",
      "UPDATE core.invitations SET expires_at=now()",
      "SELECT * FROM ops.audit_events",
      "DELETE FROM ops.audit_events",
    ])
      await expect(runtime.query(sql)).rejects.toMatchObject({ code: "42501" });
    // El CHECK y FK existentes son también barrera ante migrator, incluso con grants mayores.
    await expect(
      migrator.query("UPDATE core.users SET status='DISABLED' WHERE is_owner"),
    ).rejects.toMatchObject({ code: "23514" });
  });
  it("RLS protege incluso contraseña/nombre del titular desde runtime", async () => {
    const before = (
      await migrator.query(
        "SELECT name,password_hash,revision FROM core.users WHERE id=$1",
        [ownerId],
      )
    ).rows[0];
    const result = await runtime.query(
      "UPDATE core.users SET name='Otro',password_hash=$2,revision=revision+1 WHERE id=$1",
      [ownerId, "$argon2id$fake"],
    );
    expect(result.rowCount).toBe(0);
    const after = (
      await migrator.query(
        "SELECT name,password_hash,revision FROM core.users WHERE id=$1",
        [ownerId],
      )
    ).rows[0];
    expect(after).toEqual(before);
    await me(ownerToken).expect(200);
  });
  it("fallo en auditoría de invitación revierte usuario, permiso y token", async () => {
    const claims = await access.verify(ownerToken);
    const id = randomUUID();
    await expect(
      createUserAdminRepository(runtime).invite(
        { userId: ownerId, sessionId: claims!.sessionId },
        {
          id,
          email: "rollback@example.test",
          name: "Otro",
          role: "EMPLEADO",
          permissions: ["clients.read"],
          invitationId: randomUUID(),
          tokenHash: tokens.digest(tokens.random()),
          delivery: "LOCAL_MANUAL",
        },
        "invalid-request-id",
      ),
    ).rejects.toThrow();
    for (const table of [
      "core.users",
      "core.user_permissions",
      "core.invitations",
    ]) {
      const key = table === "core.users" ? "id" : "user_id";
      const r = await migrator.query(
        "SELECT count(*) AS n FROM " + table + " WHERE " + key + "=$1",
        [id],
      );
      expect(r.rows[0]?.n).toBe("0");
    }
  });
  it("upgrade 002→003 no reescribe historia, conserva titular y sesión vigente", async () => {
    await reset();
    const prior = migrations.filter((m) => m.version <= 2);
    await runMigrations(migrator, prior);
    const initial = await bootstrap(prior);
    const before = (
      await migrator.query(
        "SELECT * FROM ops.schema_migrations ORDER BY version",
      )
    ).rows;
    app = buildApp();
    const a = await login(ownerEmail).expect(200);
    expect(await runMigrations(migrator, migrations)).toMatchObject({
      applied: [
        "003_user_admin.sql",
        "004_account_password.sql",
        "005_account_recovery.sql",
        "006_owner_transfer.sql",
      ],
      alreadyApplied: 3,
    });
    expect(
      (
        await migrator.query(
          "SELECT * FROM ops.schema_migrations ORDER BY version",
        )
      ).rows.slice(0, 3),
    ).toEqual(before);
    await me(a.body.accessToken).expect(200);
    const r = await list(a.body.accessToken).expect(200);
    expect(r.body.users).toEqual([
      expect.objectContaining({
        id: initial.ownerId,
        isOwner: true,
        status: "ACTIVE",
        hasActiveSession: true,
      }),
    ]);
  });
});
