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
  createUserAdminService,
} from "@hacienda/application";
import {
  createAuthRepository,
  createAccountRepository,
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

describe("Seguridad de cuentas HTTP + PostgreSQL 17 real — exclusivamente hacienda_test", () => {
  let migrator: ReturnType<typeof createPgPool>;
  let runtime: ReturnType<typeof createPgPool>;
  let migrations: Awaited<ReturnType<typeof loadMigrations>>;
  let dummyHash: string;
  let app: ReturnType<typeof createApp>;
  let ownerId: string;
  let ownerToken: string;
  let ownerRefresh: string;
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
      accounts: createAccountService({
        repository: createAccountRepository(runtime),
        passwords,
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
  function login(email: string, pw = password) {
    return request(app)
      .post(authUrl + "/login")
      .send({ email, password: pw });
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

  const nextPassword = "Nueva contraseña de prueba 03C2A!";
  function change(
    token: string,
    currentPassword = password,
    newPassword = nextPassword,
  ) {
    return request(app)
      .patch(authUrl + "/password")
      .set("Authorization", "Bearer " + token)
      .send({ currentPassword, newPassword });
  }
  async function ownerRow() {
    return (
      await migrator.query("SELECT * FROM core.users WHERE id=$1", [ownerId])
    ).rows[0];
  }
  it("titular cambia su contraseña conservando identidad y revocando JWT, refresh y challenges", async () => {
    const prior = await ownerRow();
    const challenge = (await login(ownerEmail).expect(409)).body.challengeToken;
    await change(ownerToken).expect(204);
    const after = await ownerRow();
    expect(after).toMatchObject({
      id: ownerId,
      is_owner: true,
      role: "ADMIN",
      status: "ACTIVE",
      email_norm: ownerEmail,
      revision: prior.revision + 1,
    });
    expect(after.password_hash).not.toBe(prior.password_hash);
    expect(await passwords.verify(nextPassword, after.password_hash)).toBe(
      true,
    );
    await me(ownerToken).expect(401);
    await refresh(ownerRefresh).expect(401);
    await request(app)
      .post(authUrl + "/replace-session")
      .send({ challengeToken: challenge })
      .expect(401);
    await login(ownerEmail).expect(401);
    await login(ownerEmail, nextPassword).expect(200);
    const audit = (
      await migrator.query(
        "SELECT * FROM ops.audit_events WHERE action='user.password_changed'",
      )
    ).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_id: ownerId,
      entity_id: ownerId,
      after_data: { revision: after.revision, sessionsRevoked: 1 },
    });
    const serialized = JSON.stringify(audit);
    for (const secret of [
      password,
      nextPassword,
      prior.password_hash,
      after.password_hash,
      ownerToken,
      ownerRefresh,
      challenge,
    ])
      expect(serialized).not.toContain(secret);
  });
  it("empleado sin users.manage cambia solo su clave; titular no afectado", async () => {
    const before = await ownerRow();
    const employee = await active();
    await change(employee.accessToken).expect(204);
    await me(employee.accessToken).expect(401);
    await refresh(employee.refreshToken).expect(401);
    await me(ownerToken).expect(200);
    expect(await ownerRow()).toEqual(before);
    await login("empleado@example.test", nextPassword).expect(200);
  });
  it("clave actual incorrecta, nueva corta, misma clave o campo userId no escriben", async () => {
    const before = await ownerRow();
    await change(ownerToken, "Otra clave completamente errónea!").expect(401);
    await change(ownerToken, password, "corta").expect(400);
    await change(ownerToken, password, password).expect(400);
    await request(app)
      .patch(authUrl + "/password")
      .set("Authorization", "Bearer " + ownerToken)
      .send({
        currentPassword: password,
        newPassword: nextPassword,
        userId: randomUUID(),
      })
      .expect(400);
    expect(await ownerRow()).toEqual(before);
    await me(ownerToken).expect(200);
  });
  it("rechaza sesión inválida, origen y Content-Type sin JSON", async () => {
    await change("invalid").expect(401);
    await request(app)
      .patch(authUrl + "/password")
      .set("Origin", "http://localhost")
      .set("Authorization", "Bearer " + ownerToken)
      .send({ currentPassword: password, newPassword: nextPassword })
      .expect(403);
    await request(app)
      .patch(authUrl + "/password")
      .set("Authorization", "Bearer " + ownerToken)
      .type("text")
      .send("test")
      .expect(415);
  });
  it("cinco intentos por usuario; sexto limitado", async () => {
    for (let i = 0; i < 5; i++)
      await change(ownerToken, "Otra clave incorrecta válida!").expect(401);
    const limited = await change(ownerToken).expect(429);
    expect(limited.headers["retry-after"]).toBe("60");
    await me(ownerToken).expect(200);
  });
  it("dos cambios concurrentes exactamente un ganador", async () => {
    const results = await Promise.all([
      change(ownerToken),
      change(ownerToken, password, "Otra nueva contraseña prueba!"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 401]);
    const after = await ownerRow();
    expect(after.revision).toBe(2);
    expect(
      (
        await migrator.query(
          "SELECT count(*)::int AS n FROM ops.audit_events WHERE action='user.password_changed'",
        )
      ).rows[0]?.n,
    ).toBe(1);
  });
  it("revisión y sesión obsoletas no escriben desde el puerto aunque haya hash correcto", async () => {
    const employee = await active();
    const row = (
      await migrator.query(
        "SELECT password_hash,revision FROM core.users WHERE id=$1",
        [employee.id],
      )
    ).rows[0];
    const claims = await access.verify(employee.accessToken);
    if (!claims) throw new Error("claims");
    const nextHash = await passwords.hash(nextPassword);
    const repo = createAccountRepository(runtime);
    const cmd = {
      userId: employee.id,
      sessionId: claims.sessionId,
      revision: row.revision,
      priorHash: row.password_hash,
      nextHash,
      requestId: randomUUID(),
    };
    expect(
      await repo.changePassword({ ...cmd, revision: row.revision - 1 }),
    ).toBe(false);
    expect(await repo.changePassword({ ...cmd, sessionId: randomUUID() })).toBe(
      false,
    );
    expect(await repo.changePassword({ ...cmd, priorHash: "invalido" })).toBe(
      false,
    );
    await operation(employee.id, employee.revision, "disable").expect(200);
    expect(await repo.changePassword(cmd)).toBe(false);
    expect(
      (
        await migrator.query(
          "SELECT password_hash FROM core.users WHERE id=$1",
          [employee.id],
        )
      ).rows[0]?.password_hash,
    ).toBe(row.password_hash);
  });
  it("no permite actualizar titular por SQL genérico ni función con sesión de otro", async () => {
    const before = await ownerRow();
    expect(
      (
        await runtime.query(
          "UPDATE core.users SET name='Cambio prohibido' WHERE id=$1",
          [ownerId],
        )
      ).rowCount,
    ).toBe(0);
    const employee = await active();
    const claims = await access.verify(employee.accessToken);
    if (!claims) throw new Error("claims");
    const nextHash = await passwords.hash(nextPassword);
    const result = await runtime.query(
      "SELECT core.change_own_password($1,$2,$3,$4,$5,$6) AS changed",
      [
        ownerId,
        claims.sessionId,
        before.revision,
        before.password_hash,
        nextHash,
        randomUUID(),
      ],
    );
    expect(result.rows[0]?.changed).toBe(false);
    expect(await ownerRow()).toEqual(before);
    const acl = await migrator.query(`SELECT p.prosecdef, p.proconfig,
      NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_revoked
      FROM pg_proc p WHERE p.oid='core.change_own_password(uuid,uuid,integer,text,text,uuid)'::regprocedure`);
    expect(acl.rows[0]).toMatchObject({
      prosecdef: true,
      proconfig: ["search_path=pg_catalog"],
      public_revoked: true,
    });
  });
  it("fallo de auditoría revierte clave, revisión y revocación", async () => {
    const before = await ownerRow();
    await migrator.query(
      "ALTER TABLE ops.audit_events ADD CONSTRAINT test_password_audit CHECK(action<>'user.password_changed')",
    );
    await change(ownerToken).expect(500);
    expect(await ownerRow()).toEqual(before);
    await me(ownerToken).expect(200);
    await refresh(ownerRefresh).expect(200);
    await migrator.query(
      "ALTER TABLE ops.audit_events DROP CONSTRAINT test_password_audit",
    );
    await change(ownerToken).expect(204);
  });
  it("upgrade desde 003 preserva titular, sesión e historial", async () => {
    await reset();
    const prior = migrations.filter((m) => m.version <= 3);
    await runMigrations(migrator, prior);
    ownerId = (await bootstrap(prior)).ownerId;
    ownerToken = (await login(ownerEmail).expect(200)).body.accessToken;
    const before = await ownerRow();
    const history = (
      await migrator.query(
        "SELECT * FROM ops.schema_migrations ORDER BY version",
      )
    ).rows;
    expect(await runMigrations(migrator, migrations)).toMatchObject({
      applied: [
        "004_account_password.sql",
        "005_account_recovery.sql",
        "006_owner_transfer.sql",
      ],
    });
    expect(
      (
        await migrator.query(
          "SELECT * FROM ops.schema_migrations WHERE version<=3 ORDER BY version",
        )
      ).rows,
    ).toEqual(history);
    expect(await ownerRow()).toEqual({ ...before, email_verified_at: null });
    await me(ownerToken).expect(200);
    await change(ownerToken).expect(204);
  });
});
