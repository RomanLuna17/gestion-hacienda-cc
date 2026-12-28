import { randomUUID } from "node:crypto";
import {
  bootstrapInstallation,
  type BootstrapWrite,
} from "@hacienda/application";
import { permissionCatalog } from "@hacienda/domain";
import { createArgon2PasswordHasher } from "@hacienda/security";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readIntegrationUrls } from "../src/config.js";
import { createPgPool } from "../src/pool.js";
import {
  loadMigrations,
  readHistory,
  runMigrations,
  type Migration,
} from "../src/migrations.js";
import { createBootstrapRepository } from "../src/core/bootstrap-repository.js";

const password = "Ficción prueba identidad 032!";
const passwords = createArgon2PasswordHasher();
const input = {
  razonSocial: " Consignación Demo ",
  cuit: "30-12345678-1",
  ownerName: " Titular Demo ",
  ownerEmail: " TITULAR@Example.test ",
  password,
};

describe("Bootstrap e identidad — exclusivamente hacienda_test", () => {
  let runtime: Pool;
  let migrator: Pool;
  let base: readonly Migration[];
  let encoded: string;
  let verified = false;

  async function reset() {
    if (!verified) throw new Error("DB de pruebas no verificada");
    await migrator.query("DROP SCHEMA IF EXISTS core, docs, fin, ops CASCADE");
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
        await pool.query(`SELECT current_database() AS db, current_user AS role,
         current_setting('server_version_num') AS major, rolsuper, rolcreatedb, rolcreaterole
         FROM pg_catalog.pg_roles WHERE rolname=current_user`);
      expect(rows[0]).toMatchObject({
        db: "hacienda_test",
        role,
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
      });
      expect(rows[0]?.major).toMatch(/^17\d{4}$/);
    }
    verified = true;
    base = await loadMigrations();
    encoded = await passwords.hash(password);
  });
  beforeEach(async () => {
    await reset();
    await runMigrations(migrator, base);
  });
  afterAll(async () => {
    try {
      if (verified) await reset();
    } finally {
      await Promise.all([runtime?.end(), migrator?.end()]);
    }
  });

  function repo() {
    return createBootstrapRepository(migrator, base);
  }
  function write(): BootstrapWrite {
    return {
      company: {
        id: randomUUID(),
        razonSocial: "Empresa Demo",
        cuit: "30123456781",
      },
      owner: {
        id: randomUUID(),
        name: "Titular Demo",
        email: "demo@example.test",
        passwordHash: encoded,
      },
      audit: { id: randomUUID(), requestId: randomUUID() },
    };
  }
  async function counts() {
    const { rows } =
      await migrator.query(`SELECT (SELECT count(*) FROM core.empresa) AS company,
       (SELECT count(*) FROM core.users) AS users, (SELECT count(*) FROM ops.audit_events) AS audit`);
    return rows[0];
  }
  async function employee(email = "empleado@example.test") {
    const id = randomUUID();
    await migrator.query(
      `INSERT INTO core.users(id,email_norm,name,role,status) VALUES ($1,$2,'Empleado','EMPLEADO','INVITED')`,
      [id, email],
    );
    return id;
  }

  it("crea empresa, titular con hash verificable y un evento de auditoría atómico", async () => {
    expect(await repo().getState()).toBe("EMPTY");
    const result = await bootstrapInstallation(input, {
      repository: repo(),
      passwords,
      newId: randomUUID,
    });
    expect(Object.keys(result).sort()).toEqual(["companyId", "ownerId"]);
    const company = await runtime.query(
      "SELECT id, owner_user_id, razon_social, cuit FROM core.empresa",
    );
    expect(company.rows[0]).toEqual({
      id: result.companyId,
      owner_user_id: result.ownerId,
      razon_social: "Consignación Demo",
      cuit: "30123456781",
    });
    const users = await migrator.query(
      "SELECT id,email_norm,name,role,status,is_owner,password_hash FROM core.users",
    );
    expect(users.rows[0]).toMatchObject({
      id: result.ownerId,
      email_norm: "titular@example.test",
      name: "Titular Demo",
      role: "ADMIN",
      status: "ACTIVE",
      is_owner: true,
    });
    expect(await passwords.verify(password, users.rows[0]?.password_hash)).toBe(
      true,
    );
    const audit = await migrator.query(
      "SELECT actor_id,entity_id,action,source,after_data FROM ops.audit_events",
    );
    expect(audit.rows).toEqual([
      {
        actor_id: result.ownerId,
        entity_id: result.companyId,
        action: "installation.bootstrap",
        source: "CLI",
        after_data: {
          ownerId: result.ownerId,
          role: "ADMIN",
          status: "ACTIVE",
        },
      },
    ]);
    expect(JSON.stringify(audit.rows)).not.toContain("titular@example.test");
    expect(JSON.stringify(audit.rows)).not.toContain("$argon2");
    expect(JSON.stringify(audit.rows)).not.toContain(password);
    expect(await counts()).toEqual({ company: "1", users: "1", audit: "1" });
    expect(await repo().getState()).toBe("INITIALIZED");
  });

  it("catálogo persistido idéntico al dominio", async () => {
    const { rows } = await runtime.query(
      "SELECT code, employee_grantable AS employee FROM core.permissions ORDER BY code",
    );
    expect(rows).toEqual(
      [...permissionCatalog].sort((a, b) =>
        a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
      ),
    );
  });

  it("una segunda inicialización no altera los registros", async () => {
    await repo().initialize(write());
    await expect(repo().initialize(write())).rejects.toMatchObject({
      code: "ALREADY_INITIALIZED",
    });
    expect(await counts()).toEqual({ company: "1", users: "1", audit: "1" });
  });
  it("dos inicializaciones concurrentes producen un solo ganador", async () => {
    const results = await Promise.allSettled([
      repo().initialize(write()),
      repo().initialize(write()),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toEqual([
      expect.objectContaining({
        reason: expect.objectContaining({ code: "ALREADY_INITIALIZED" }),
      }),
    ]);
    expect(await counts()).toEqual({ company: "1", users: "1", audit: "1" });
  });
  it("si falla la auditoría se revierten empresa y titular", async () => {
    const data = write();
    await expect(
      repo().initialize({
        ...data,
        audit: { ...data.audit, id: "invalid-uuid" },
      }),
    ).rejects.toThrow();
    expect(await counts()).toEqual({ company: "0", users: "0", audit: "0" });
    expect(await repo().getState()).toBe("EMPTY");
    await repo().initialize(data);
    expect(await repo().getState()).toBe("INITIALIZED");
  });

  it("impide desactivar, degradar, quitar marca y eliminar al titular", async () => {
    const data = write();
    await repo().initialize(data);
    for (const sql of [
      "UPDATE core.users SET role='EMPLEADO' WHERE id=$1",
      "UPDATE core.users SET status='DISABLED' WHERE id=$1",
      "UPDATE core.users SET is_owner=false WHERE id=$1",
      "DELETE FROM core.users WHERE id=$1",
    ])
      await expect(migrator.query(sql, [data.owner.id])).rejects.toThrow();
    expect(await repo().getState()).toBe("INITIALIZED");
  });

  it("impide una segunda empresa y un segundo titular", async () => {
    const data = write();
    await repo().initialize(data);
    await expect(
      migrator.query(
        `INSERT INTO core.empresa(id,owner_user_id,razon_social,cuit) VALUES ($1,$2,'Otra','30123456781')`,
        [randomUUID(), data.owner.id],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      migrator.query(
        `INSERT INTO core.users(id,email_norm,name,role,status,is_owner,password_hash)
      VALUES ($1,'otro@example.test','Otro','ADMIN','ACTIVE',true,$2)`,
        [randomUUID(), encoded],
      ),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("valida email único normalizado, roles/estados y permisos asignables", async () => {
    const data = write();
    await repo().initialize(data);
    const id = await employee();
    await expect(employee()).rejects.toMatchObject({ code: "23505" });
    await expect(employee("EMPLEADO@example.test")).rejects.toMatchObject({
      code: "23514",
    });
    for (const [role, status, hash] of [
      ["LECTOR", "INVITED", null],
      ["EMPLEADO", "ACTIVE", null],
      ["EMPLEADO", "INVITED", encoded],
    ]) {
      await expect(
        migrator.query(
          `INSERT INTO core.users(id,email_norm,name,role,status,password_hash)
       VALUES ($1,'invalido@example.test','Empleado',$2,$3,$4)`,
          [randomUUID(), role, status, hash],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }
    await migrator.query(
      "INSERT INTO core.user_permissions(user_id,permission_code,allowed,changed_by) VALUES ($1,'clients.read',true,$2)",
      [id, data.owner.id],
    );
    await expect(
      migrator.query(
        "INSERT INTO core.user_permissions(user_id,permission_code,allowed,changed_by) VALUES ($1,'users.manage',true,$2)",
        [id, data.owner.id],
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("rechaza instalación parcial sin modificarla", async () => {
    await employee();
    expect(await repo().getState()).toBe("INCONSISTENT");
    await expect(repo().initialize(write())).rejects.toMatchObject({
      code: "INCONSISTENT_INSTALLATION",
    });
    expect(await counts()).toEqual({ company: "0", users: "1", audit: "0" });
  });

  it("runtime no puede alterar titularidad, empresa, catálogo ni ejecutar bootstrap", async () => {
    const data = write();
    await repo().initialize(data);
    const users = await runtime.query(
      "SELECT id,email_norm,role,status,is_owner FROM core.users",
    );
    expect(users.rows).toHaveLength(1);
    for (const sql of [
      "UPDATE core.users SET is_owner=false",
      "UPDATE core.users SET email_norm='otro@example.test'",
      "DELETE FROM core.users",
      "UPDATE core.empresa SET razon_social='Otra'",
      "SELECT * FROM ops.audit_events",
      "DELETE FROM core.permissions",
    ])
      await expect(runtime.query(sql)).rejects.toMatchObject({ code: "42501" });
    await expect(
      createBootstrapRepository(runtime, base).getState(),
    ).rejects.toMatchObject({ code: "BOOTSTRAP_ROLE_REQUIRED" });
  });

  it("actualiza desde 000 sin reescribir historia y rechaza bootstrap prematuro", async () => {
    await reset();
    const initial = base.filter((m) => m.version === 0);
    expect(initial).toHaveLength(1);
    await runMigrations(migrator, initial);
    const before = await readHistory(migrator);
    await expect(repo().getState()).rejects.toMatchObject({
      code: "SCHEMA_NOT_READY",
    });
    await runMigrations(migrator, base);
    expect((await readHistory(migrator)).slice(0, 1)).toEqual(before);
    expect(await repo().getState()).toBe("EMPTY");
  });
});
