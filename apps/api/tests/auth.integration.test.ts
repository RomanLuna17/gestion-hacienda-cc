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
} from "@hacienda/application";
import {
  createAuthRepository,
  createBootstrapRepository,
  createPgPool,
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

const url = "/api/v1/auth";
const password = "Ficción auth prueba 03B!";
const email = "titular@example.test";
const credentials = { email, password };
const passwords = createArgon2PasswordHasher();
const tokens = createTokenMaterial();

describe("Auth HTTP + PostgreSQL 17 real — exclusivamente hacienda_test", () => {
  let migrator: ReturnType<typeof createPgPool>;
  let runtime: ReturnType<typeof createPgPool>;
  let migrations: Awaited<ReturnType<typeof loadMigrations>>;
  let ownerId: string;
  let dummyHash: string;
  let employeeHash: string;
  let verified = false;
  let app: ReturnType<typeof createApp>;
  const access = createAccessTokenCodec(randomBytes(32).toString("hex"));
  async function reset() {
    if (!verified) throw new Error("DB de pruebas no verificada");
    await migrator.query("DROP SCHEMA IF EXISTS core, docs, fin, ops CASCADE");
  }
  async function bootstrap(base = migrations) {
    return bootstrapInstallation(
      {
        razonSocial: "Consignación Demo",
        cuit: "30-12345678-1",
        ownerName: "Titular Demo",
        ownerEmail: email,
        password,
      },
      {
        repository: createBootstrapRepository(migrator, base),
        passwords,
        newId: randomUUID,
      },
    );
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
        current_setting('server_version_num') AS major, rolsuper,rolcreatedb,rolcreaterole,rolbypassrls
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
    employeeHash = await passwords.hash(password);
  });
  beforeEach(async () => {
    await reset();
    await runMigrations(migrator, migrations);
    ownerId = (await bootstrap()).ownerId;
    app = createApp({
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
    });
  });
  afterAll(async () => {
    try {
      if (verified) await reset();
    } finally {
      await Promise.all([runtime?.end(), migrator?.end()]);
    }
  });
  function login(input = credentials) {
    return request(app)
      .post(url + "/login")
      .send(input);
  }
  function me(token: string) {
    return request(app)
      .get(url + "/me")
      .set("Authorization", "Bearer " + token);
  }
  function refresh(token: string) {
    return request(app)
      .post(url + "/refresh")
      .send({ refreshToken: token });
  }
  function replace(token: string) {
    return request(app)
      .post(url + "/replace-session")
      .send({ challengeToken: token });
  }
  function logout(token: string) {
    return request(app)
      .post(url + "/logout")
      .set("Authorization", "Bearer " + token)
      .send({});
  }
  async function activeCount() {
    return (
      await migrator.query(
        "SELECT count(*) AS total FROM core.sessions WHERE status='ACTIVE'",
      )
    ).rows[0]?.total;
  }
  async function createEmployee(
    status: "ACTIVE" | "DISABLED" | "INVITED" = "ACTIVE",
  ) {
    const id = randomUUID();
    await migrator.query(
      `INSERT INTO core.users(id,email_norm,name,role,status,password_hash)
      VALUES($1,$2,'Empleado Demo','EMPLEADO',$3,$4)`,
      [
        id,
        "empleado@example.test",
        status,
        status === "INVITED" ? null : employeeHash,
      ],
    );
    return id;
  }

  it("login real, JWT, me y logout con revocación inmediata y auditoría sin secretos", async () => {
    const a = await login().expect(200);
    expect(a.body.user).toMatchObject({
      id: ownerId,
      email,
      role: "ADMIN",
      isOwner: true,
    });
    expect(a.body.user.permissions).toContain("owner.transfer");
    expect(a.body.tokenType).toBe("Bearer");
    expect(a.body.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.text).not.toContain("$argon2id");
    const view = await me(a.body.accessToken).expect(200);
    expect(view.body.user).toEqual(a.body.user);
    const rows = (
      await migrator.query("SELECT token_hash FROM core.refresh_tokens")
    ).rows;
    expect(rows).toEqual([{ token_hash: tokens.digest(a.body.refreshToken) }]);
    await logout(a.body.accessToken).expect(204);
    await me(a.body.accessToken).expect(401);
    await refresh(a.body.refreshToken).expect(401);
    const audit = (
      await migrator.query(
        "SELECT action,after_data FROM ops.audit_events ORDER BY recorded_at",
      )
    ).rows;
    expect(audit.map((r) => r.action)).toEqual([
      "installation.bootstrap",
      "session.login",
      "session.logout",
    ]);
    for (const secret of [
      password,
      a.body.accessToken,
      a.body.refreshToken,
      tokens.digest(a.body.refreshToken),
    ])
      expect(JSON.stringify(audit)).not.toContain(secret);
  });

  it("email normalizado y credenciales incorrectas no revelan existencia ni estado", async () => {
    await createEmployee("DISABLED");
    for (const input of [
      { email: "ausente@example.test", password },
      { email, password: "Contraseña incorrecta 03B!" },
      { email: "empleado@example.test", password },
    ]) {
      const r = await login(input).expect(401);
      expect(r.body.error.code).toBe("INVALID_CREDENTIALS");
    }
    expect(await activeCount()).toBe("0");
    await login({ email: " TITULAR@EXAMPLE.TEST ", password }).expect(200);
  });

  it("invitado no puede iniciar sesión", async () => {
    await createEmployee("INVITED");
    await login({ email: "empleado@example.test", password }).expect(401);
    expect(await activeCount()).toBe("0");
  });

  it("segundo login no revoca hasta confirmar challenge y lo consume una sola vez", async () => {
    const a = await login().expect(200);
    const b = await login().expect(409);
    expect(b.body.error.code).toBe("SESSION_ACTIVE");
    expect(b.body.accessToken).toBeUndefined();
    expect(b.body.refreshToken).toBeUndefined();
    await me(a.body.accessToken).expect(200);
    expect(await activeCount()).toBe("1");
    const c = await replace(b.body.challengeToken).expect(200);
    await replace(b.body.challengeToken).expect(401);
    await me(a.body.accessToken).expect(401);
    await refresh(a.body.refreshToken).expect(401);
    await me(c.body.accessToken).expect(200);
    expect(await activeCount()).toBe("1");
  });

  it("login concurrente mantiene exactamente una sesión activa", async () => {
    const responses = await Promise.all([login(), login()]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await activeCount()).toBe("1");
  });

  it("confirmación concurrente del mismo challenge produce un ganador", async () => {
    await login().expect(200);
    const b = await login().expect(409);
    const responses = await Promise.all([
      replace(b.body.challengeToken),
      replace(b.body.challengeToken),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await activeCount()).toBe("1");
  });

  it("un challenge pendiente anterior no puede revocar una sesión posterior", async () => {
    await login().expect(200);
    const b = await login().expect(409);
    const c = await login().expect(409);
    const current = await replace(b.body.challengeToken).expect(200);
    await replace(c.body.challengeToken).expect(401);
    await me(current.body.accessToken).expect(200);
  });

  it("refresh rotativo mantiene expiración absoluta, reuso revoca la familia", async () => {
    const a = await login().expect(200);
    const b = await refresh(a.body.refreshToken).expect(200);
    expect(b.body.sessionExpiresAt).toBe(a.body.sessionExpiresAt);
    expect(b.body.refreshToken).not.toBe(a.body.refreshToken);
    await me(b.body.accessToken).expect(200);
    await refresh(a.body.refreshToken).expect(401);
    await me(b.body.accessToken).expect(401);
    await refresh(b.body.refreshToken).expect(401);
    expect(await activeCount()).toBe("0");
    const r = (await migrator.query("SELECT revoke_reason FROM core.sessions"))
      .rows[0];
    expect(r?.revoke_reason).toBe("REFRESH_REUSE");
    expect(
      (
        await migrator.query(
          "SELECT action FROM ops.audit_events WHERE action='session.refresh_reuse'",
        )
      ).rowCount,
    ).toBe(1);
  });

  it("refresh concurrente del mismo token detecta reuso sin crear dos tokens vigentes", async () => {
    const a = await login().expect(200);
    const results = await Promise.all([
      refresh(a.body.refreshToken),
      refresh(a.body.refreshToken),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    const winner = results.find((r) => r.status === 200);
    await me(winner?.body.accessToken).expect(401);
    expect(await activeCount()).toBe("0");
  });

  it("refresh viejo de una sesión reemplazada no afecta la nueva", async () => {
    const a = await login().expect(200);
    const rotated = await refresh(a.body.refreshToken).expect(200);
    const b = await login().expect(409);
    const c = await replace(b.body.challengeToken).expect(200);
    await refresh(a.body.refreshToken).expect(401);
    await refresh(rotated.body.refreshToken).expect(401);
    await me(c.body.accessToken).expect(200);
  });

  it("challenge expirado no cierra sesión anterior", async () => {
    const a = await login().expect(200);
    const b = await login().expect(409);
    await migrator.query(
      "UPDATE core.session_challenges SET created_at=now()-interval '3 minutes',expires_at=now()-interval '1 minute'",
    );
    await replace(b.body.challengeToken).expect(401);
    await me(a.body.accessToken).expect(200);
  });

  it("sesión expirada invalida JWT y refresh aunque JWT todavía sea válido", async () => {
    const a = await login().expect(200);
    await migrator.query(
      "UPDATE core.sessions SET created_at=now()-interval '8 days',expires_at=now()-interval '1 day'",
    );
    await me(a.body.accessToken).expect(401);
    await refresh(a.body.refreshToken).expect(401);
    await login().expect(200);
    expect(await activeCount()).toBe("1");
  });

  it("revisión de usuario y desactivación invalidan acceso y refresh sin confiar en JWT", async () => {
    const id = await createEmployee();
    const creds = { email: "empleado@example.test", password };
    const a = await login(creds).expect(200);
    await migrator.query(
      "UPDATE core.users SET revision=revision+1 WHERE id=$1",
      [id],
    );
    await me(a.body.accessToken).expect(401);
    await refresh(a.body.refreshToken).expect(401);
    const b = await login(creds).expect(200);
    await migrator.query(
      "UPDATE core.users SET status='DISABLED' WHERE id=$1",
      [id],
    );
    await me(b.body.accessToken).expect(401);
    await refresh(b.body.refreshToken).expect(401);
    await login(creds).expect(401);
  });

  it("permisos de empleado se resuelven desde DB en cada petición", async () => {
    const id = await createEmployee();
    await migrator.query(
      "INSERT INTO core.user_permissions(user_id,permission_code,allowed,changed_by) VALUES($1,'clients.read',true,$2)",
      [id, ownerId],
    );
    const a = await login({ email: "empleado@example.test", password }).expect(
      200,
    );
    expect(a.body.user.permissions).toEqual(["clients.read"]);
    await migrator.query(
      "UPDATE core.user_permissions SET allowed=false WHERE user_id=$1",
      [id],
    );
    const b = await me(a.body.accessToken).expect(200);
    expect(b.body.user.permissions).toEqual([]);
  });

  it("fallo de escritura de refresh durante reemplazo revierte revocación y consumo", async () => {
    const a = await login().expect(200);
    const b = await login().expect(409);
    await expect(
      createAuthRepository(runtime).replace({
        challengeHash: tokens.digest(b.body.challengeToken),
        sessionId: randomUUID(),
        refreshHash: tokens.digest(a.body.refreshToken),
        requestId: randomUUID(),
      }),
    ).rejects.toThrow();
    await me(a.body.accessToken).expect(200);
    await replace(b.body.challengeToken).expect(200);
    expect(await activeCount()).toBe("1");
  });

  it("runtime no modifica titularidad ni email, no borra tokens ni lee/modifica auditoría", async () => {
    await login().expect(200);
    for (const sql of [
      "UPDATE core.users SET is_owner=false",
      "UPDATE core.users SET email_norm='otro@example.test'",
      "DELETE FROM core.users",
      "DELETE FROM core.sessions",
      "UPDATE core.sessions SET expires_at=now()",
      "DELETE FROM core.refresh_tokens",
      "UPDATE core.refresh_tokens SET token_hash=repeat('a',64)",
      "SELECT * FROM ops.audit_events",
      "DELETE FROM ops.audit_events",
    ])
      await expect(runtime.query(sql)).rejects.toMatchObject({ code: "42501" });
  });

  it("upgrade desde 001 conserva titular e historial y habilita grants de autenticación", async () => {
    await reset();
    const prior = migrations.filter((m) => m.version <= 1);
    await runMigrations(migrator, prior);
    const owner = (await bootstrap(prior)).ownerId;
    const before = (
      await migrator.query(
        "SELECT * FROM ops.schema_migrations ORDER BY version",
      )
    ).rows;
    await expect(
      runtime.query("SELECT password_hash FROM core.users"),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await runMigrations(migrator, migrations)).toMatchObject({
      applied: [
        "002_auth_sessions.sql",
        "003_user_admin.sql",
        "004_account_password.sql",
        "005_account_recovery.sql",
        "006_owner_transfer.sql",
      ],
      alreadyApplied: 2,
    });
    const after = (
      await migrator.query(
        "SELECT * FROM ops.schema_migrations ORDER BY version",
      )
    ).rows;
    expect(after.slice(0, 2)).toEqual(before);
    expect((await login().expect(200)).body.user.id).toBe(owner);
  });
});
