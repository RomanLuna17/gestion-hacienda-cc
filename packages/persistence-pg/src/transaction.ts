import pg, { type PoolClient } from "pg";

export type TransactionCode =
  | "DB_UNAVAILABLE"
  | "BEGIN_FAILED"
  | "ROLLBACK_FAILED"
  | "TRANSACTION_ABORTED"
  | "TRANSACTION_TRANSIENT"
  | "COMMIT_OUTCOME_UNKNOWN";

export class PgTransactionError extends Error {
  constructor(
    public readonly code: TransactionCode,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "PgTransactionError";
  }
}

export type IsolationLevel = "READ COMMITTED" | "SERIALIZABLE";
export type TransactionConnection = Pick<PoolClient, "query" | "release">;
export interface TransactionPool {
  connect(): Promise<TransactionConnection>;
}

export type PgExecutor = Pick<PoolClient, "query">;

function isTransient(error: unknown): boolean {
  return (
    error instanceof pg.DatabaseError &&
    ["40001", "40P01"].includes(error.code ?? "")
  );
}

function isKnownCommitRejection(error: unknown): boolean {
  return (
    error instanceof pg.DatabaseError &&
    (isTransient(error) || (error.code?.startsWith("23") ?? false))
  );
}

// Helper técnico exclusivo de persistencia. Los casos de uso recibirán
// repositorios ligados a esta conexión, no PgExecutor ni SQL.
// Por contrato work no controla la transacción, no libera la conexión,
// no realiza I/O externo ni conserva referencias después de terminar.
export async function withTransaction<T>(
  pool: TransactionPool,
  work: (executor: PgExecutor) => Promise<T>,
  isolation: IsolationLevel = "READ COMMITTED",
): Promise<T> {
  // Selección cerrada aun ante un caller JavaScript sin chequeo TS.
  if (isolation !== "READ COMMITTED" && isolation !== "SERIALIZABLE") {
    throw new Error("Nivel de aislamiento inválido");
  }
  let client: TransactionConnection;
  try {
    client = await pool.connect();
  } catch (cause) {
    throw new PgTransactionError("DB_UNAVAILABLE", { cause });
  }
  let discard = false;
  async function rollback(cause: unknown) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackCause) {
      discard = true;
      throw new PgTransactionError("ROLLBACK_FAILED", {
        cause: new AggregateError([cause, rollbackCause]),
      });
    }
  }

  try {
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
    } catch (cause) {
      // No sabemos si BEGIN llegó al servidor; descartar la conexión.
      discard = true;
      throw new PgTransactionError("BEGIN_FAILED", { cause });
    }

    let result: T;
    try {
      const executor: PgExecutor = { query: client.query.bind(client) };
      result = await work(executor);
    } catch (cause) {
      await rollback(cause);
      if (isTransient(cause)) {
        throw new PgTransactionError("TRANSACTION_TRANSIENT", { cause });
      }
      throw cause;
    }

    // Nunca retornar éxito antes de recibir COMMIT confirmado.
    let command: string;
    try {
      const committed = await client.query("COMMIT");
      command = committed.command;
    } catch (cause) {
      if (isKnownCommitRejection(cause)) {
        await rollback(cause);
        throw new PgTransactionError(
          isTransient(cause) ? "TRANSACTION_TRANSIENT" : "TRANSACTION_ABORTED",
          { cause },
        );
      }
      // Red/timeout/etc. No asumir que no se escribió. No hacer rollback/retry
      // sobre una conexión de estado incierto. La futura idempotencia
      // será la que permita reconciliar una intención de escritura.
      discard = true;
      throw new PgTransactionError("COMMIT_OUTCOME_UNKNOWN", { cause });
    }

    if (command !== "COMMIT") {
      // PostgreSQL responde ROLLBACK cuando la tx estaba abortada.
      discard = true;
      throw new PgTransactionError(
        command === "ROLLBACK"
          ? "TRANSACTION_ABORTED"
          : "COMMIT_OUTCOME_UNKNOWN",
      );
    }
    return result;
  } finally {
    client.release(discard);
  }
}
