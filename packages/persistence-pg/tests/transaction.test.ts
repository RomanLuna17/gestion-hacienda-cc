import pg, { type PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { withTransaction } from "../src/transaction.js";

function fakeConnection() {
  const query = vi.fn(async (sql: string) => ({ command: sql.split(" ")[0] }));
  const release = vi.fn();
  const connect = vi.fn(async () => ({
    // Dobles limitados a fallos de protocolo; integración usa PG real.
    query: query as unknown as PoolClient["query"],
    release,
  }));
  return { query, release, connect, pool: { connect } };
}

describe("protocolo de transacción", () => {
  it("confirma una vez y recién entonces entrega el resultado", async () => {
    const { pool, query, release } = fakeConnection();
    expect(
      await withTransaction(pool, async (tx) => {
        await tx.query("SELECT 1");
        return "resultado";
      }),
    ).toBe("resultado");
    expect(query.mock.calls).toEqual([
      ["BEGIN ISOLATION LEVEL READ COMMITTED"],
      ["SELECT 1"],
      ["COMMIT"],
    ]);
    expect(release).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("si no obtiene conexión, no ejecuta el trabajo", async () => {
    const { pool, connect } = fakeConnection();
    connect.mockRejectedValueOnce(new Error("no hay red"));
    const work = vi.fn();
    await expect(withTransaction(pool, work)).rejects.toMatchObject({
      code: "DB_UNAVAILABLE",
    });
    expect(work).not.toHaveBeenCalled();
  });

  it("descarta la conexión si BEGIN falla", async () => {
    const { pool, query, release } = fakeConnection();
    query.mockRejectedValueOnce(new Error("begin no recibido"));
    const work = vi.fn();
    await expect(withTransaction(pool, work)).rejects.toMatchObject({
      code: "BEGIN_FAILED",
    });
    expect(work).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("rollback cuando falla el trabajo y conserva el error original", async () => {
    const { pool, query, release } = fakeConnection();
    const failure = new Error("error de dominio");
    await expect(
      withTransaction(pool, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(query.mock.calls).toEqual([
      ["BEGIN ISOLATION LEVEL READ COMMITTED"],
      ["ROLLBACK"],
    ]);
    expect(release).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("descarta si rollback falla", async () => {
    const { pool, query, release } = fakeConnection();
    query
      .mockResolvedValueOnce({ command: "BEGIN" })
      .mockRejectedValueOnce(new Error("red"));
    await expect(
      withTransaction(pool, async () => {
        throw new Error("fallo");
      }),
    ).rejects.toMatchObject({ code: "ROLLBACK_FAILED" });
    expect(release).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("un COMMIT sin respuesta es incierto, sin reintento ni rollback", async () => {
    const { pool, query, release } = fakeConnection();
    query
      .mockResolvedValueOnce({ command: "BEGIN" })
      .mockRejectedValueOnce(new Error("socket cerrado"));
    const work = vi.fn(async () => "escrito");
    await expect(withTransaction(pool, work)).rejects.toMatchObject({
      code: "COMMIT_OUTCOME_UNKNOWN",
    });
    expect(work).toHaveBeenCalledOnce();
    expect(query.mock.calls).toEqual([
      ["BEGIN ISOLATION LEVEL READ COMMITTED"],
      ["COMMIT"],
    ]);
    expect(release).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("un COMMIT que responde ROLLBACK no es éxito", async () => {
    const { pool, query, release } = fakeConnection();
    query
      .mockResolvedValueOnce({ command: "BEGIN" })
      .mockResolvedValueOnce({ command: "ROLLBACK" });
    await expect(
      withTransaction(pool, async () => "no confirmado"),
    ).rejects.toMatchObject({ code: "TRANSACTION_ABORTED" });
    expect(release).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("clasifica serialización rechazada sin reintentar automáticamente", async () => {
    const { pool, query, release } = fakeConnection();
    const rejected = new pg.DatabaseError("serialization failure", 0, "error");
    rejected.code = "40001";
    query
      .mockResolvedValueOnce({ command: "BEGIN" })
      .mockRejectedValueOnce(rejected);
    const work = vi.fn(async () => "escrito");
    await expect(
      withTransaction(pool, work, "SERIALIZABLE"),
    ).rejects.toMatchObject({ code: "TRANSACTION_TRANSIENT" });
    expect(work).toHaveBeenCalledOnce();
    expect(query.mock.calls).toEqual([
      ["BEGIN ISOLATION LEVEL SERIALIZABLE"],
      ["COMMIT"],
      ["ROLLBACK"],
    ]);
    expect(release).toHaveBeenCalledExactlyOnceWith(false);
  });
});
