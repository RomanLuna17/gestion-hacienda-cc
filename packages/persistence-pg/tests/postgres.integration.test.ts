import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readIntegrationUrls } from "../src/config.js";
import { createPgPool } from "../src/pool.js";
import { createReadinessCheck } from "../src/readiness.js";
import {
  loadMigrations,
  readHistory,
  runMigrations,
  type Migration,
} from "../src/migrations.js";
import { withTransaction } from "../src/transaction.js";

function extra(version: number, name: string, sql: string): Migration {
  return {
    version,
    filename: `${String(version).padStart(3, "0")}_${name}.sql`,
    checksum: createHash("sha256").update(sql, "utf8").digest("hex"),
    sql,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("PostgreSQL 17 real — exclusivamente hacienda_test", () => {
  let runtime: Pool;
  let migrator: Pool;
  let base: readonly Migration[];
  let verifiedTestDatabase = false;

  async function resetTestSchemas() {
    if (!verifiedTestDatabase) throw new Error("DB de pruebas no verificada");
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
    for (const [pool, user] of [
      [runtime, "hacienda_runtime"],
      [migrator, "hacienda_migrator"],
    ] as const) {
      const result = await pool.query<{
        db: string;
        role: string;
        major: string;
        rolsuper: boolean;
        rolcreatedb: boolean;
        rolcreaterole: boolean;
      }>(
        `SELECT current_database() AS db, current_user AS role, current_setting('server_version_num') AS major,
                 rolsuper, rolcreatedb, rolcreaterole
          FROM pg_catalog.pg_roles WHERE rolname = current_user`,
      );
      expect(result.rows[0]).toMatchObject({
        db: "hacienda_test",
        role: user,
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
      });
      expect(result.rows[0]?.major).toMatch(/^17\d{4}$/);
    }
    verifiedTestDatabase = true;
    base = await loadMigrations();
  });

  beforeEach(resetTestSchemas);
  afterAll(async () => {
    try {
      if (verifiedTestDatabase) await resetTestSchemas();
    } finally {
      await Promise.all([runtime?.end(), migrator?.end()]);
    }
  });

  async function createFixture() {
    await runMigrations(migrator, base);
    await migrator.query(`
      CREATE TABLE fin.fixture (
        id integer PRIMARY KEY, balance numeric(18,2) NOT NULL CHECK (balance >= 0)
      );
      INSERT INTO fin.fixture VALUES (1, 100.00), (2, 100.00);
      GRANT SELECT, INSERT, UPDATE ON fin.fixture TO hacienda_runtime;
    `);
  }

  async function balances() {
    const result = await runtime.query<{ id: number; balance: string }>(
      "SELECT id, balance FROM fin.fixture ORDER BY id",
    );
    return result.rows;
  }

  it("migración inicial, segunda ejecución sin reescritura, schemas y readiness", async () => {
    const ready = createReadinessCheck(runtime, base);
    expect(await ready()).toBe(false);
    const first = await runMigrations(migrator, base);
    expect(first).toEqual({
      applied: base.map((m) => m.filename),
      alreadyApplied: 0,
    });
    const rowsBefore = await runtime.query(
      "SELECT * FROM ops.schema_migrations ORDER BY version",
    );
    expect(await runMigrations(migrator, base)).toEqual({
      applied: [],
      alreadyApplied: base.length,
    });
    expect(
      (
        await runtime.query(
          "SELECT * FROM ops.schema_migrations ORDER BY version",
        )
      ).rows,
    ).toEqual(rowsBefore.rows);
    const schemas = await runtime.query<{ nspname: string }>(
      "SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname IN ('core','docs','fin','ops') ORDER BY nspname",
    );
    expect(schemas.rows.map((row) => row.nspname)).toEqual([
      "core",
      "docs",
      "fin",
      "ops",
    ]);
    expect(await ready()).toBe(true);
  });

  it("dos runners concurrentes aplican cada migración una sola vez", async () => {
    const results = await Promise.all([
      runMigrations(migrator, base),
      runMigrations(migrator, base),
    ]);
    expect(results.flatMap((result) => result.applied)).toEqual(
      base.map((m) => m.filename),
    );
    expect(await readHistory(runtime)).toHaveLength(base.length);
  });

  it("migrar incrementalmente conserva historia anterior y rechaza binario viejo", async () => {
    await runMigrations(migrator, base);
    const upgraded = [
      ...base,
      extra(
        base.length,
        "fixture_upgrade",
        "CREATE TABLE core.fixture_upgrade (id integer PRIMARY KEY);",
      ),
    ];
    expect((await runMigrations(migrator, upgraded)).applied).toEqual([
      upgraded.at(-1)?.filename,
    ]);
    expect(await createReadinessCheck(runtime, base)()).toBe(false);
    expect(await createReadinessCheck(runtime, upgraded)()).toBe(true);
    await expect(runMigrations(migrator, base)).rejects.toMatchObject({
      code: "MIGRATION_HISTORY_MISMATCH",
    });
    expect(await readHistory(runtime)).toHaveLength(upgraded.length);
  });

  it("rechaza un archivo aplicado alterado y no escribe migraciones nuevas", async () => {
    await runMigrations(migrator, base);
    const original = base[0]!;
    const sql = original.sql + "\n-- cambio prohibido\n";
    const tampered = [
      {
        ...original,
        sql,
        checksum: createHash("sha256").update(sql).digest("hex"),
      },
      ...base.slice(1),
      extra(
        base.length,
        "fixture_never",
        "CREATE TABLE core.fixture_never (id integer);",
      ),
    ];
    await expect(runMigrations(migrator, tampered)).rejects.toMatchObject({
      code: "MIGRATION_HISTORY_MISMATCH",
    });
    expect(await readHistory(runtime)).toHaveLength(base.length);
    expect(
      (await runtime.query("SELECT to_regclass('core.fixture_never') AS found"))
        .rows[0]?.found,
    ).toBeNull();
  });

  it("rechaza historia corrupta y deja readiness en false", async () => {
    await runMigrations(migrator, base);
    await migrator.query(
      "UPDATE ops.schema_migrations SET checksum = $1 WHERE version = 0",
      ["0".repeat(64)],
    );
    expect(await createReadinessCheck(runtime, base)()).toBe(false);
    await expect(runMigrations(migrator, base)).rejects.toMatchObject({
      code: "MIGRATION_HISTORY_MISMATCH",
    });
  });

  it("rollback del lote completo ante SQL fallido; permite aplicar luego el original", async () => {
    const broken = [
      ...base,
      extra(
        base.length,
        "fixture_first",
        "CREATE TABLE core.fixture_first(id integer);",
      ),
      extra(base.length + 1, "fixture_broken", "SELECT columna_que_no_existe;"),
    ];
    await expect(runMigrations(migrator, broken)).rejects.toMatchObject({
      code: "42703",
    });
    const result = await migrator.query(
      "SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname IN ('core','docs','fin','ops')",
    );
    expect(result.rows).toEqual([]);
    expect((await runMigrations(migrator, base)).applied).toEqual(
      base.map((m) => m.filename),
    );
  });

  it("runtime no puede migrar, crear tablas ni modificar el historial", async () => {
    await runMigrations(migrator, base);
    await expect(runMigrations(runtime, base)).rejects.toThrow(
      "MIGRATOR_ROLE_OR_PG17_REQUIRED",
    );
    await expect(
      runtime.query("CREATE TABLE core.no_permitido(id integer)"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query("DELETE FROM ops.schema_migrations"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query("CREATE TEMP TABLE temp_no_permitido(id integer)"),
    ).rejects.toMatchObject({ code: "42501" });
    await migrator.query("CREATE TABLE core.private_fixture(id integer)");
    await expect(
      runtime.query("SELECT * FROM core.private_fixture"),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await readHistory(runtime)).toHaveLength(base.length);
  });

  it("NUMERIC y DATE e INT8 son exactos como strings y DB usa UTC", async () => {
    const row = (
      await runtime.query(`
      SELECT 9999999999999999.99::numeric(18,2) AS money,
        (0.10::numeric + 0.20::numeric)::numeric(18,2) AS sum,
        ARRAY[9999999999999999.99::numeric, NULL, 0.10::numeric] AS money_array,
        ARRAY[DATE '2026-12-25', NULL] AS date_array,
        ARRAY[9223372036854775807::bigint, NULL] AS bigint_array,
        DATE '2026-12-25' AS day,
        9223372036854775807::bigint AS bigint,
        current_setting('timezone') AS tz
    `)
    ).rows[0];
    expect(row).toEqual({
      money: "9999999999999999.99",
      sum: "0.30",
      money_array: ["9999999999999999.99", null, "0.10"],
      date_array: ["2026-12-25", null],
      bigint_array: ["9223372036854775807", null],
      day: "2026-12-25",
      bigint: "9223372036854775807",
      tz: "UTC",
    });
  });

  it("dos escrituras confirman juntas, o ambas se revierten", async () => {
    await createFixture();
    const original = await balances();
    const updates = async (tx: Pick<PoolClient, "query">) => {
      await tx.query(
        "UPDATE fin.fixture SET balance = balance - $1::numeric WHERE id=1",
        ["10.00"],
      );
      await tx.query(
        "UPDATE fin.fixture SET balance = balance + $1::numeric WHERE id=2",
        ["10.00"],
      );
    };
    await expect(
      withTransaction(runtime, async (tx) => {
        await updates(tx);
        throw new Error("fallo después de ambas escrituras");
      }),
    ).rejects.toThrow("fallo después");
    expect(await balances()).toEqual(original);
    await withTransaction(runtime, updates);
    expect(await balances()).toEqual([
      { id: 1, balance: "90.00" },
      { id: 2, balance: "110.00" },
    ]);
    expect(runtime.waitingCount).toBe(0);
  });

  it("si el callback captura un error SQL, COMMIT=ROLLBACK no se reporta como éxito", async () => {
    await createFixture();
    await expect(
      withTransaction(runtime, async (tx) => {
        await tx.query("UPDATE fin.fixture SET balance = 10.00 WHERE id=1");
        try {
          await tx.query("INSERT INTO fin.fixture(id,balance) VALUES (2,1.00)");
        } catch {
          /* bug simulado */
        }
        return "no debe retornar";
      }),
    ).rejects.toMatchObject({ code: "TRANSACTION_ABORTED" });
    expect(await balances()).toEqual([
      { id: 1, balance: "100.00" },
      { id: 2, balance: "100.00" },
    ]);
  });

  it("rechazo definitivo en COMMIT por constraint diferida revierte todo", async () => {
    await runMigrations(migrator, base);
    await migrator.query(`
      CREATE TABLE fin.deferred_fixture (id integer UNIQUE DEFERRABLE INITIALLY DEFERRED);
      GRANT SELECT, INSERT ON fin.deferred_fixture TO hacienda_runtime;
    `);
    await expect(
      withTransaction(runtime, async (tx) => {
        await tx.query("INSERT INTO fin.deferred_fixture VALUES (1), (1)");
      }),
    ).rejects.toMatchObject({ code: "TRANSACTION_ABORTED" });
    expect(
      (await runtime.query("SELECT * FROM fin.deferred_fixture")).rows,
    ).toEqual([]);
  });

  it("pérdida de respuesta después de COMMIT real se marca incierta, no se repite", async () => {
    await createFixture();
    const injected = {
      async connect() {
        const client = await runtime.connect();
        const query = async (sql: string, values?: unknown[]) => {
          const result = await client.query(sql, values);
          if (sql === "COMMIT")
            throw new Error("respuesta perdida simulada después de COMMIT");
          return result;
        };
        return {
          query: query as unknown as PoolClient["query"],
          release: client.release.bind(client),
        };
      },
    };
    await expect(
      withTransaction(injected, async (tx) => {
        await tx.query(
          "UPDATE fin.fixture SET balance = balance - 10.00 WHERE id=1",
        );
      }),
    ).rejects.toMatchObject({ code: "COMMIT_OUTCOME_UNKNOWN" });
    expect((await balances())[0]?.balance).toBe("90.00");
  });

  it("dos conexiones compiten por 100, solo una aplica 80 tras lock real", async () => {
    await createFixture();
    const firstLocked = deferred<void>();
    const allowFirst = deferred<void>();
    const secondPid = deferred<number>();
    const first = withTransaction(runtime, async (tx) => {
      await tx.query("SELECT balance FROM fin.fixture WHERE id=1 FOR UPDATE");
      firstLocked.resolve();
      await allowFirst.promise;
      const changed = await tx.query(
        "UPDATE fin.fixture SET balance = balance - $1::numeric WHERE id=1 AND balance >= $1::numeric",
        ["80.00"],
      );
      return changed.rowCount === 1;
    });
    const second = withTransaction(runtime, async (tx) => {
      await firstLocked.promise;
      const pid = (
        await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]!.pid;
      secondPid.resolve(pid);
      await tx.query("SELECT balance FROM fin.fixture WHERE id=1 FOR UPDATE");
      const changed = await tx.query(
        "UPDATE fin.fixture SET balance = balance - $1::numeric WHERE id=1 AND balance >= $1::numeric",
        ["80.00"],
      );
      return changed.rowCount === 1;
    });
    // Observar espera del segundo backend antes de soltar el primero;
    // no depender solo de sleeps para afirmar competencia real.
    const completion = Promise.allSettled([first, second]);
    let observedLock = false;
    try {
      const pid = await secondPid.promise;
      for (let attempt = 0; attempt < 80; attempt++) {
        const row = (
          await runtime.query<{ wait_event_type: string }>(
            "SELECT wait_event_type FROM pg_catalog.pg_stat_activity WHERE pid=$1",
            [pid],
          )
        ).rows[0];
        if (row?.wait_event_type === "Lock") {
          observedLock = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      allowFirst.resolve();
    }
    expect(await completion).toEqual([
      { status: "fulfilled", value: true },
      { status: "fulfilled", value: false },
    ]);
    expect(observedLock).toBe(true);
    expect((await balances())[0]?.balance).toBe("20.00");
  });

  it("deadlock real: se revierte un competidor, no se reintenta a ciegas", async () => {
    await createFixture();
    const aLocked = deferred<void>();
    const bLocked = deferred<void>();
    const a = withTransaction(runtime, async (tx) => {
      await tx.query(
        "UPDATE fin.fixture SET balance = balance - 10.00 WHERE id=1",
      );
      aLocked.resolve();
      await bLocked.promise;
      await tx.query(
        "UPDATE fin.fixture SET balance = balance - 10.00 WHERE id=2",
      );
    });
    const b = withTransaction(runtime, async (tx) => {
      await tx.query(
        "UPDATE fin.fixture SET balance = balance - 10.00 WHERE id=2",
      );
      bLocked.resolve();
      await aLocked.promise;
      await tx.query(
        "UPDATE fin.fixture SET balance = balance - 10.00 WHERE id=1",
      );
    });
    const outcomes = await Promise.allSettled([a, b]);
    expect(
      outcomes.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const rejected = outcomes.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({
      status: "rejected",
      reason: { code: "TRANSACTION_TRANSIENT" },
    });
    expect(await balances()).toEqual([
      { id: 1, balance: "90.00" },
      { id: 2, balance: "90.00" },
    ]);
  });
});
