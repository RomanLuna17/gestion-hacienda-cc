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

describe("Web Auth HTTP + PostgreSQL 17 real — exclusivamente hacienda_test", () => {
  let migrator: ReturnType<typeof createPgPool>;
  let runtime: ReturnType<typeof createPgPool>;
  let migrations: Awaited<ReturnType<typeof loadMigrations>>;
  let dummyHash: string;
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
  });
  beforeEach(async () => {
    await reset();
    await runMigrations(migrator, migrations);
    await bootstrap();
    app = createApp({
      web: true,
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
  const origin = "http://127.0.0.1:5173";
  const refreshName = "hacienda_refresh_local";
  const userName = "hacienda_browser_user_local";
  function browserPost(
    path: string,
    data: object,
    cookie?: string,
    token?: string,
    site = "same-origin",
  ) {
    const r = request(app)
      .post(url + path)
      .set("X-Hacienda-Web", "1")
      .set("Origin", origin)
      .set("Sec-Fetch-Site", site);
    if (cookie) r.set("Cookie", cookie);
    if (token) r.set("Authorization", "Bearer " + token);
    return r.send(data);
  }
  function cookies(response: request.Response) {
    const headers = response.headers["set-cookie"] as unknown as string[];
    expect(headers).toHaveLength(2);
    return headers.map((x) => x.split(";")[0]).join("; ");
  }
  function me(token: string, cookie: string) {
    return request(app)
      .get(url + "/me")
      .set("X-Hacienda-Web", "1")
      .set("Sec-Fetch-Site", "same-origin")
      .set("Authorization", "Bearer " + token)
      .set("Cookie", cookie);
  }
  it("login navegador sin refresh en JSON, cookies HttpOnly y SameSite Strict, me y logout", async () => {
    const logged = await browserPost("/login", credentials).expect(200);
    expect(logged.body.refreshToken).toBeUndefined();
    const raw = logged.headers["set-cookie"] as unknown as string[];
    expect(raw[0]).toContain(refreshName + "=");
    expect(raw[0]).toContain("HttpOnly");
    expect(raw[0]).toContain("SameSite=Strict");
    expect(raw[0]).toContain("Path=/api/v1/auth/refresh");
    expect(raw.join(";")).not.toContain("Domain=");
    const cookie = cookies(logged);
    const accessToken = logged.body.accessToken;
    await me(accessToken, cookie).expect(200);
    await me(accessToken, userName + "=" + randomUUID()).expect(401);
    await request(app)
      .get(url + "/me")
      .set("Cookie", cookie)
      .set("X-Hacienda-Web", "1")
      .expect(401);
    const logout = await browserPost("/logout", {}, cookie, accessToken).expect(
      204,
    );
    expect(
      (logout.headers["set-cookie"] as unknown as string[]).join(";"),
    ).toContain("Expires=Thu, 01 Jan 1970");
    await me(accessToken, cookie).expect(401);
    await browserPost("/refresh", {}, cookie).expect(401);
  });
  it("refresh solamente en cookie y rotación real; reuso revoca familia", async () => {
    const logged = await browserPost("/login", credentials).expect(200);
    const previous = cookies(logged);
    const refreshed = await browserPost("/refresh", {}, previous).expect(200);
    const next = cookies(refreshed);
    expect(next).not.toBe(previous);
    expect(refreshed.body.refreshToken).toBeUndefined();
    await browserPost("/refresh", { refreshToken: "x" }, next).expect(400);
    await browserPost("/refresh", {}, previous + "; " + previous).expect(401);
    await me(refreshed.body.accessToken, next).expect(200);
    await browserPost("/refresh", {}, previous).expect(401);
    await me(refreshed.body.accessToken, next).expect(401);
  });
  it("protege login y refresh contra CSRF sin CORS", async () => {
    const r = await request(app)
      .post(url + "/login")
      .set("Origin", origin)
      .send(credentials)
      .expect(403);
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    await request(app)
      .post(url + "/login")
      .set("X-Hacienda-Web", "1")
      .send(credentials)
      .expect(403);
    await request(app)
      .post(url + "/login")
      .set("X-Hacienda-Web", "1")
      .set("Origin", "https://malicioso.example")
      .send(credentials)
      .expect(403);
    await browserPost(
      "/login",
      credentials,
      undefined,
      undefined,
      "cross-site",
    ).expect(403);
    const logged = await browserPost("/login", credentials).expect(200);
    const cookie = cookies(logged);
    await request(app)
      .post(url + "/refresh")
      .set("Cookie", cookie)
      .send({})
      .expect(403);
    await request(app)
      .post(url + "/refresh")
      .set("X-Hacienda-Web", "1")
      .set("Cookie", cookie)
      .set("Origin", "null")
      .send({})
      .expect(403);
    await browserPost("/refresh", {}, cookie).expect(200);
  });
  it("el contrato Bearer anterior continúa disponible y comparte sesión única", async () => {
    const cli = await request(app)
      .post(url + "/login")
      .send(credentials)
      .expect(200);
    expect(cli.body.refreshToken).toBeDefined();
    expect(cli.headers["set-cookie"]).toBeUndefined();
    const pending = await browserPost("/login", credentials).expect(409);
    expect(pending.body.error.code).toBe("SESSION_ACTIVE");
    expect(pending.headers["set-cookie"]).toBeUndefined();
    await request(app)
      .get(url + "/me")
      .set("Authorization", "Bearer " + cli.body.accessToken)
      .expect(200);
    const replacement = await browserPost("/replace-session", {
      challengeToken: pending.body.challengeToken,
    }).expect(200);
    await request(app)
      .get(url + "/me")
      .set("Authorization", "Bearer " + cli.body.accessToken)
      .expect(401);
    await me(replacement.body.accessToken, cookies(replacement)).expect(200);
    await browserPost("/replace-session", {
      challengeToken: pending.body.challengeToken,
    }).expect(401);
  });
  it("rechaza logout de pestaña cuyo vínculo de usuario cambió", async () => {
    const logged = await browserPost("/login", credentials).expect(200);
    await browserPost(
      "/logout",
      {},
      userName + "=" + randomUUID(),
      logged.body.accessToken,
    ).expect(401);
    await me(logged.body.accessToken, cookies(logged)).expect(200);
  });
  it("los limitadores de login no se duplican según transporte", async () => {
    for (let i = 0; i < 5; i++) {
      const invalid = { email, password: password + " incorrecta" };
      if (i % 2 === 0) await browserPost("/login", invalid).expect(401);
      else
        await request(app)
          .post(url + "/login")
          .send(invalid)
          .expect(401);
    }
    await browserPost("/login", credentials).expect(429);
  });
});
