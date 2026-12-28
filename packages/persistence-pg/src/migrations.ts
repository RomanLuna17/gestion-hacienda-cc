import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool, QueryResultRow } from "pg";
import { withTransaction, type PgExecutor } from "./transaction.js";
import { hasExpectedRole } from "./identity.js";

export const MIGRATION_DIR = fileURLToPath(
  new URL("../migrations/postgres/", import.meta.url),
);
const filePattern = /^(\d{3})_[a-z][a-z0-9_]*\.sql$/;
const checksumPattern = /^[0-9a-f]{64}$/;
// El corpus inicial es DDL/DML sencillo. Protección conservadora: rechaza
// tokens de control incluso en comentarios/literales. SQL procedimental
// (p.ej. CASE ... END o funciones) necesitará una regla revisada/ADR.
// No es un parser ni permite ejecutar SQL aportado por terceros.
const txControlToken =
  /\b(?:BEGIN|END|COMMIT|ROLLBACK|ABORT|SAVEPOINT|START\s+TRANSACTION|PREPARE\s+TRANSACTION)\b/i;

export interface Migration {
  readonly version: number;
  readonly filename: string;
  readonly checksum: string;
  readonly sql: string;
}

interface MigrationRow extends QueryResultRow {
  version: number;
  filename: string;
  checksum: string;
}

export class MigrationIntegrityError extends Error {
  constructor(
    public readonly code:
      "INVALID_MIGRATION_SET" | "MIGRATION_HISTORY_MISMATCH",
  ) {
    super(code);
    this.name = "MigrationIntegrityError";
  }
}

function digest(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

// Bytes canónicos: UTF-8 sin BOM, LF. CRLF se normaliza solo para portabilidad.
export async function loadMigrations(
  directory = MIGRATION_DIR,
): Promise<readonly Migration[]> {
  const entries = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => /\.sql$/i.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  const result: Migration[] = [];
  for (const entry of entries) {
    const match = filePattern.exec(entry.name);
    if (!entry.isFile() || !match)
      throw new MigrationIntegrityError("INVALID_MIGRATION_SET");
    const bytes = await readFile(join(directory, entry.name));
    if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) {
      throw new MigrationIntegrityError("INVALID_MIGRATION_SET");
    }
    let sql: string;
    try {
      sql = new TextDecoder("utf-8", { fatal: true })
        .decode(bytes)
        .replace(/\r\n/g, "\n");
    } catch {
      throw new MigrationIntegrityError("INVALID_MIGRATION_SET");
    }
    result.push(
      Object.freeze({
        version: Number(match[1]),
        filename: entry.name,
        checksum: digest(sql),
        sql,
      }),
    );
  }
  validateSet(result);
  return Object.freeze(result);
}

function validateSet(migrations: readonly Migration[]) {
  if (migrations.length === 0)
    throw new MigrationIntegrityError("INVALID_MIGRATION_SET");
  for (const [index, migration] of migrations.entries()) {
    const match = filePattern.exec(migration.filename);
    if (
      migration.version !== index ||
      !match ||
      Number(match[1]) !== index ||
      !migration.sql.trim() ||
      txControlToken.test(migration.sql) ||
      migration.sql.includes("\r") ||
      migration.sql.startsWith("\uFEFF") ||
      !checksumPattern.test(migration.checksum) ||
      digest(migration.sql) !== migration.checksum
    ) {
      throw new MigrationIntegrityError("INVALID_MIGRATION_SET");
    }
  }
}

export async function readHistory(
  executor: PgExecutor,
): Promise<readonly MigrationRow[]> {
  const result = await executor.query<MigrationRow>(
    "SELECT version, filename, checksum FROM ops.schema_migrations ORDER BY version",
  );
  return result.rows;
}

function matchesPrefix(
  rows: readonly MigrationRow[],
  migrations: readonly Migration[],
) {
  return (
    rows.length <= migrations.length &&
    rows.every((row, index) => {
      const expected = migrations[index];
      return (
        expected !== undefined &&
        row.version === expected.version &&
        row.filename === expected.filename &&
        row.checksum === expected.checksum
      );
    })
  );
}

export function hasExactHistory(
  rows: readonly MigrationRow[],
  migrations: readonly Migration[],
): boolean {
  return rows.length === migrations.length && matchesPrefix(rows, migrations);
}

export interface MigrationResult {
  readonly applied: readonly string[];
  readonly alreadyApplied: number;
}

// El runner es el único escritor de historial. Un lock transaccional por
// base se mantiene desde antes de crear metadata hasta confirmar todo el lote.
export async function runMigrations(
  pool: Pool,
  migrations: readonly Migration[],
): Promise<MigrationResult> {
  // Snapshot inmutable de lo que se va a validar y aplicar.
  const manifest = migrations.map((migration) =>
    Object.freeze({ ...migration }),
  );
  validateSet(manifest);
  return withTransaction(pool, async (tx) => {
    if (!(await hasExpectedRole(tx, "hacienda_migrator"))) {
      throw new Error("MIGRATOR_ROLE_OR_PG17_REQUIRED");
    }
    // Namespaces constantes, independientes de actor o proceso.
    await tx.query(
      "SELECT pg_catalog.pg_advisory_xact_lock($1, $2)",
      [723581, 1],
    );
    await tx.query("CREATE SCHEMA IF NOT EXISTS ops");
    await tx.query(`CREATE TABLE IF NOT EXISTS ops.schema_migrations (
      version integer PRIMARY KEY CHECK (version BETWEEN 0 AND 999),
      filename text NOT NULL UNIQUE,
      checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    await tx.query("REVOKE ALL ON ops.schema_migrations FROM PUBLIC");
    await tx.query("GRANT USAGE ON SCHEMA ops TO hacienda_runtime");
    await tx.query("GRANT SELECT ON ops.schema_migrations TO hacienda_runtime");
    const rows = await readHistory(tx);
    if (!matchesPrefix(rows, manifest)) {
      throw new MigrationIntegrityError("MIGRATION_HISTORY_MISMATCH");
    }
    const applied: string[] = [];
    for (const migration of manifest.slice(rows.length)) {
      // SQL versionado de confianza. No se acepta SQL del usuario ni
      // transacciones propias en archivos. DDL no transaccional requiere otro ADR.
      await tx.query(migration.sql);
      await tx.query(
        "INSERT INTO ops.schema_migrations(version, filename, checksum) VALUES ($1, $2, $3)",
        [migration.version, migration.filename, migration.checksum],
      );
      applied.push(migration.filename);
    }
    // withTransaction no entrega este resultado hasta COMMIT confirmado.
    return { applied, alreadyApplied: rows.length };
  });
}
