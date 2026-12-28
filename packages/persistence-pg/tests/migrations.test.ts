import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasExactHistory, loadMigrations } from "../src/migrations.js";

describe("archivos versionados de migración", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "hacienda-migrations-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("ordena versiones y normaliza LF / CRLF a un checksum estable", async () => {
    await writeFile(join(dir, "001_core.sql"), "SELECT 2;\r\n");
    await writeFile(join(dir, "000_foundation.sql"), "SELECT 1;\n");
    const first = await loadMigrations(dir);
    expect(first.map((migration) => migration.version)).toEqual([0, 1]);
    expect(first[1]?.sql).toBe("SELECT 2;\n");
    await writeFile(join(dir, "001_core.sql"), "SELECT 2;\n");
    expect(await loadMigrations(dir)).toEqual(first);
  });

  it("rechaza huecos, nombres inválidos y versiones duplicadas", async () => {
    await writeFile(join(dir, "000_foundation.sql"), "SELECT 1;");
    await writeFile(join(dir, "002_skip.sql"), "SELECT 2;");
    await expect(loadMigrations(dir)).rejects.toMatchObject({
      code: "INVALID_MIGRATION_SET",
    });
    await rm(join(dir, "002_skip.sql"));
    await writeFile(join(dir, "000_duplicate.sql"), "SELECT 2;");
    await expect(loadMigrations(dir)).rejects.toMatchObject({
      code: "INVALID_MIGRATION_SET",
    });
    await rm(join(dir, "000_duplicate.sql"));
    await writeFile(join(dir, "invalid.sql"), "SELECT 2;");
    await expect(loadMigrations(dir)).rejects.toMatchObject({
      code: "INVALID_MIGRATION_SET",
    });
  });

  it("rechaza BOM y archivos vacíos", async () => {
    const path = join(dir, "000_foundation.sql");
    await writeFile(path, "\uFEFFSELECT 1;");
    await expect(loadMigrations(dir)).rejects.toMatchObject({
      code: "INVALID_MIGRATION_SET",
    });
    await writeFile(path, "\n");
    await expect(loadMigrations(dir)).rejects.toMatchObject({
      code: "INVALID_MIGRATION_SET",
    });
  });

  it("rechaza control transaccional explícito en archivos SQL", async () => {
    for (const statement of [
      "COMMIT;",
      "END;",
      "ROLLBACK;",
      "START TRANSACTION;",
    ]) {
      await writeFile(
        join(dir, "000_foundation.sql"),
        "SELECT 1;\n" + statement,
      );
      await expect(loadMigrations(dir)).rejects.toMatchObject({
        code: "INVALID_MIGRATION_SET",
      });
    }
  });

  it("readiness exige historial exacto, incluido nombre y checksum", async () => {
    await writeFile(join(dir, "000_foundation.sql"), "SELECT 1;");
    const versions = await loadMigrations(dir);
    const rows = versions.map(({ version, filename, checksum }) => ({
      version,
      filename,
      checksum,
    }));
    expect(hasExactHistory(rows, versions)).toBe(true);
    expect(hasExactHistory([], versions)).toBe(false);
    expect(hasExactHistory([...rows, ...rows], versions)).toBe(false);
    expect(
      hasExactHistory(
        rows.map((row) => ({ ...row, checksum: "0".repeat(64) })),
        versions,
      ),
    ).toBe(false);
    expect(
      hasExactHistory(
        rows.map((row) => ({ ...row, filename: "other.sql" })),
        versions,
      ),
    ).toBe(false);
  });
});
