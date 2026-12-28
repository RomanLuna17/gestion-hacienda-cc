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
  createOwnershipService,
  createUserAdminService,
} from "@hacienda/application";
import {
  createAuthRepository,
  createOwnershipRepository,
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

describe("Transferencia de titularidad HTTP + PostgreSQL 17 real — exclusivamente hacienda_test", () => {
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
      ownership: createOwnershipService({
        repository: createOwnershipRepository(runtime),
        passwords,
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
    const l = await login(ownerEmail).expect(200);
    ownerToken = l.body.accessToken;
    ownerRefresh = l.body.refreshToken;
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
  const delegated = () => active("admin@example.test", "ADMIN", []);
  function post(path: string, token: string, data: object) {
    return request(app)
      .post(authUrl + "/owner-transfer/" + path)
      .set("Authorization", "Bearer " + token)
      .send(data);
  }
  function propose(
    targetUserId: string,
    token = ownerToken,
    currentPassword = password,
  ) {
    return post("request", token, { targetUserId, currentPassword });
  }
  function accept(
    transferId: string,
    token: string,
    currentPassword = password,
  ) {
    return post("accept", token, { transferId, currentPassword });
  }
  function pending(token: string) {
    return request(app)
      .get(authUrl + "/owner-transfer/pending")
      .set("Authorization", "Bearer " + token);
  }
  async function company() {
    return (
      await migrator.query("SELECT owner_user_id,revision FROM core.empresa")
    ).rows[0];
  }
  async function proposeToAdmin() {
    const target = await delegated();
    const id = (await propose(target.id).expect(201)).body.id as string;
    return { target, id };
  }
  it("solicitud bilateral, transferencia atómica, permisos y sesiones", async () => {
    const employee = await active();
    const { target, id } = await proposeToAdmin();
    expect(await company()).toMatchObject({
      owner_user_id: ownerId,
      revision: 1,
    });
    expect((await pending(ownerToken).expect(200)).body.transfers).toHaveLength(
      1,
    );
    expect(
      (await pending(target.accessToken).expect(200)).body.transfers[0],
    ).toMatchObject({ id, sourceUserId: ownerId, targetUserId: target.id });
    expect(
      (await pending(employee.accessToken).expect(200)).body.transfers,
    ).toEqual([]);
    await accept(id, target.accessToken).expect(204);
    expect(await company()).toMatchObject({
      owner_user_id: target.id,
      revision: 2,
    });
    const { rows } = await migrator.query(
      "SELECT id,is_owner,role,status,revision FROM core.users WHERE id IN ($1,$2) ORDER BY is_owner",
      [ownerId, target.id],
    );
    expect(rows).toEqual([
      {
        id: ownerId,
        is_owner: false,
        role: "ADMIN",
        status: "ACTIVE",
        revision: 2,
      },
      {
        id: target.id,
        is_owner: true,
        role: "ADMIN",
        status: "ACTIVE",
        revision: 3,
      },
    ]);
    await me(ownerToken).expect(401);
    await me(target.accessToken).expect(401);
    await refresh(ownerRefresh).expect(401);
    await refresh(target.refreshToken).expect(401);
    await me(employee.accessToken).expect(200);
    const old = (await login(ownerEmail).expect(200)).body.accessToken;
    const next = (await login("admin@example.test").expect(200)).body
      .accessToken;
    const oldPrincipal = (await me(old).expect(200)).body.user;
    const nextPrincipal = (await me(next).expect(200)).body.user;
    expect(oldPrincipal.permissions).not.toContain("owner.transfer");
    expect(nextPrincipal.permissions).toContain("owner.transfer");
    expect((await pending(next).expect(200)).body.transfers).toEqual([]);
    const audits = (
      await migrator.query(
        "SELECT actor_id,after_data FROM ops.audit_events WHERE action='owner.transferred'",
      )
    ).rows;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_id: target.id,
      after_data: {
        transferId: id,
        previousOwnerId: ownerId,
        newOwnerId: target.id,
        sessionsRevoked: 2,
      },
    });
    expect(JSON.stringify(audits)).not.toContain(password);
  });
  it("sólo el titular puede solicitar, y sólo destinatario admin activo puede aceptar", async () => {
    const admin = await delegated();
    const other = await active("other@example.test", "ADMIN", []);
    const employee = await active();
    await propose(ownerId, admin.accessToken).expect(403);
    await propose(admin.id, ownerToken, "Contraseña incorrecta 123!").expect(
      401,
    );
    await propose(employee.id).expect(409);
    await propose(ownerId).expect(409);
    const id = (await propose(admin.id).expect(201)).body.id;
    await accept(id, ownerToken).expect(403);
    await accept(id, other.accessToken).expect(409);
    await accept(id, employee.accessToken).expect(403);
    await accept(id, admin.accessToken, "Contraseña incorrecta 123!").expect(
      401,
    );
    expect(await company()).toMatchObject({ owner_user_id: ownerId });
  });
  it("rechaza destinatarios invitados, deshabilitados o inexistentes", async () => {
    const invited = (
      await invite("invite@example.test", "ADMIN", []).expect(201)
    ).body.user.id;
    const disabled = await delegated();
    await operation(disabled.id, disabled.revision, "disable").expect(200);
    await propose(invited).expect(409);
    await propose(disabled.id).expect(409);
    await propose(randomUUID()).expect(409);
  });
  it("reemisión cancela anterior; rechazo del destinatario y cancelación del titular", async () => {
    const { target, id } = await proposeToAdmin();
    const newer = (await propose(target.id).expect(201)).body.id;
    expect(newer).not.toBe(id);
    await accept(id, target.accessToken).expect(409);
    await post("cancel", target.accessToken, { transferId: newer }).expect(204);
    await accept(newer, target.accessToken).expect(409);
    const latest = (await propose(target.id).expect(201)).body.id;
    await post("cancel", ownerToken, { transferId: latest }).expect(204);
    await accept(latest, target.accessToken).expect(409);
    expect(await company()).toMatchObject({ owner_user_id: ownerId });
  });
  it("dos aceptaciones concurrentes: una sola titularidad confirmada", async () => {
    const { target, id } = await proposeToAdmin();
    const results = await Promise.all([
      accept(id, target.accessToken),
      accept(id, target.accessToken),
    ]);
    expect(results.filter((r) => r.status === 204)).toHaveLength(1);
    expect([401, 403, 409]).toContain(
      results.find((r) => r.status !== 204)?.status,
    );
    expect(await company()).toMatchObject({
      owner_user_id: target.id,
      revision: 2,
    });
    expect(
      (
        await migrator.query(
          "SELECT count(*)::int AS n FROM ops.audit_events WHERE action='owner.transferred'",
        )
      ).rows[0]?.n,
    ).toBe(1);
  });
  it("logout del titular invalida solicitud aunque vuelva a iniciar sesión", async () => {
    const { target, id } = await proposeToAdmin();
    await request(app)
      .post(authUrl + "/logout")
      .set("Authorization", "Bearer " + ownerToken)
      .send({})
      .expect(204);
    await login(ownerEmail).expect(200);
    expect(
      (await pending(target.accessToken).expect(200)).body.transfers,
    ).toEqual([]);
    await accept(id, target.accessToken).expect(409);
  });
  it("revision del destinatario y caducidad invalidan la aceptación", async () => {
    const { target, id } = await proposeToAdmin();
    await migrator.query(
      "UPDATE core.owner_transfers SET created_at=clock_timestamp()-interval '16 minutes',expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",
      [id],
    );
    await accept(id, target.accessToken).expect(409);
    const newer = (await propose(target.id).expect(201)).body.id;
    await operation(target.id, target.revision, "disable").expect(200);
    await me(target.accessToken).expect(401);
    await operation(target.id, target.revision + 1, "enable").expect(200);
    const token = (await login("admin@example.test").expect(200)).body
      .accessToken;
    await accept(newer, token).expect(409);
  });
  it("fallo de auditoría revierte titular, empresa, sesiones y consumo", async () => {
    const { target, id } = await proposeToAdmin();
    await migrator.query(
      "ALTER TABLE ops.audit_events ADD CONSTRAINT reject_transfer CHECK (action<>'owner.transferred')",
    );
    await accept(id, target.accessToken).expect(500);
    expect(await company()).toMatchObject({
      owner_user_id: ownerId,
      revision: 1,
    });
    await me(ownerToken).expect(200);
    await me(target.accessToken).expect(200);
    expect(
      (await pending(target.accessToken).expect(200)).body.transfers,
    ).toHaveLength(1);
    await migrator.query(
      "ALTER TABLE ops.audit_events DROP CONSTRAINT reject_transfer",
    );
    await accept(id, target.accessToken).expect(204);
  });
  it("runtime no cambia columnas protegidas ni consume solicitudes directamente", async () => {
    const { target, id } = await proposeToAdmin();
    await expect(
      runtime.query("UPDATE core.users SET is_owner=true WHERE id=$1", [
        target.id,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query("UPDATE core.empresa SET owner_user_id=$1", [target.id]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query(
        "UPDATE core.owner_transfers SET accepted_at=now() WHERE id=$1",
        [id],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await company()).toMatchObject({ owner_user_id: ownerId });
  });
  it("migración 005 a 006 preserva titular y sesiones existentes", async () => {
    await reset();
    const previous = migrations.slice(0, 6);
    await runMigrations(migrator, previous);
    const original = (await bootstrap(previous)).ownerId;
    const existing = (await login(ownerEmail).expect(200)).body.accessToken;
    await expect(runMigrations(migrator, migrations)).resolves.toMatchObject({
      applied: ["006_owner_transfer.sql"],
    });
    expect(await company()).toMatchObject({
      owner_user_id: original,
      revision: 1,
    });
    await me(existing).expect(200);
    expect((await pending(existing).expect(200)).body.transfers).toEqual([]);
  });
});
