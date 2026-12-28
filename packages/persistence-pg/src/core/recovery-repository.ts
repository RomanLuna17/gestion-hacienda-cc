import type {
  RecoveryRepository,
  VerificationCredentials,
} from "@hacienda/application";
import type { Pool } from "pg";
import { withTransaction, type PgExecutor } from "../transaction.js";
import { lockUser } from "./session-state.js";

type Row = {
  id: string;
  revision: number;
  email_norm: string;
  email_verified_at: Date | null;
  password_hash: string;
  status: VerificationCredentials["status"];
};
async function own(tx: PgExecutor, userId: string, sessionId: string) {
  return (
    await tx.query<Row>(
      `SELECT u.id,u.revision,u.email_norm,u.email_verified_at,u.password_hash,u.status FROM core.users u
     JOIN core.sessions s ON s.user_id=u.id AND s.user_revision=u.revision
     WHERE u.id=$1 AND s.id=$2 AND u.status='ACTIVE' AND s.status='ACTIVE' AND s.expires_at>clock_timestamp()`,
      [userId, sessionId],
    )
  ).rows[0];
}
async function issue(
  tx: PgExecutor,
  row: Row,
  purpose: "VERIFY_EMAIL" | "RESET_PASSWORD",
  hash: string,
  requestId: string,
) {
  await tx.query(
    "UPDATE core.account_tokens SET revoked_at=clock_timestamp() WHERE user_id=$1 AND purpose=$2 AND revoked_at IS NULL AND used_at IS NULL",
    [row.id, purpose],
  );
  const result = await tx.query<{ expires_at: Date }>(
    "INSERT INTO core.account_tokens(token_hash,user_id,purpose,user_revision,email_norm) VALUES($1,$2,$3,$4,$5) RETURNING expires_at",
    [hash, row.id, purpose, row.revision, row.email_norm],
  );
  const expiresAt = result.rows[0]?.expires_at;
  if (!expiresAt) throw new Error("TOKEN_WRITE_FAILED");
  await tx.query(
    "INSERT INTO ops.audit_events(id,actor_id,action,entity_type,entity_id,request_id,source) VALUES(gen_random_uuid(),$1,$2,'user',$3,$4,'API')",
    [
      purpose === "VERIFY_EMAIL" ? row.id : null,
      purpose === "VERIFY_EMAIL"
        ? "user.email_verification_requested"
        : "user.password_reset_requested",
      row.id,
      requestId,
    ],
  );
  return { email: row.email_norm, expiresAt };
}
const validReset = `SELECT t.user_id FROM core.account_tokens t JOIN core.users u ON u.id=t.user_id
 WHERE t.token_hash=$1 AND t.purpose='RESET_PASSWORD' AND t.used_at IS NULL AND t.revoked_at IS NULL
 AND t.expires_at>clock_timestamp() AND u.status='ACTIVE' AND u.email_verified_at IS NOT NULL
 AND t.user_revision=u.revision AND t.email_norm=u.email_norm`;
export function createRecoveryRepository(pool: Pool): RecoveryRepository {
  return {
    async credentials(actor) {
      const row = await own(pool, actor.userId, actor.sessionId);
      return (
        row && {
          userId: row.id,
          revision: row.revision,
          passwordHash: row.password_hash,
          status: row.status,
          emailVerified: row.email_verified_at !== null,
        }
      );
    },
    issueVerification(input) {
      return withTransaction(pool, async (tx) => {
        await lockUser(tx, input.userId);
        const row = await own(tx, input.userId, input.sessionId);
        if (
          !row ||
          row.email_verified_at ||
          row.revision !== input.revision ||
          row.password_hash !== input.priorHash
        )
          return undefined;
        return issue(tx, row, "VERIFY_EMAIL", input.tokenHash, input.requestId);
      });
    },
    confirmVerification(actor, tokenHash, requestId) {
      return withTransaction(pool, async (tx) => {
        await lockUser(tx, actor.userId);
        const result = await tx.query<{ confirmed: boolean }>(
          "SELECT core.confirm_account_email($1,$2,$3,$4) AS confirmed",
          [actor.userId, actor.sessionId, tokenHash, requestId],
        );
        return result.rows[0]?.confirmed === true;
      });
    },
    issueReset(email, tokenHash, requestId) {
      return withTransaction(pool, async (tx) => {
        const candidate = (
          await tx.query<{ id: string }>(
            "SELECT id FROM core.users WHERE email_norm=$1 AND status='ACTIVE' AND email_verified_at IS NOT NULL",
            [email],
          )
        ).rows[0];
        if (!candidate) return undefined;
        await lockUser(tx, candidate.id);
        const row = (
          await tx.query<Row>(
            "SELECT id,revision,email_norm,email_verified_at,status,password_hash FROM core.users WHERE id=$1 AND email_norm=$2 AND status='ACTIVE' AND email_verified_at IS NOT NULL",
            [candidate.id, email],
          )
        ).rows[0];
        if (!row) return undefined;
        return issue(tx, row, "RESET_PASSWORD", tokenHash, requestId);
      });
    },
    async canReset(tokenHash) {
      return Boolean((await pool.query(validReset, [tokenHash])).rows[0]);
    },
    reset(tokenHash, nextHash, requestId) {
      return withTransaction(pool, async (tx) => {
        const candidate = (
          await tx.query<{ user_id: string }>(validReset, [tokenHash])
        ).rows[0];
        if (!candidate) return undefined;
        await lockUser(tx, candidate.user_id);
        const result = await tx.query<{ email: string | null }>(
          "SELECT core.reset_account_password($1,$2,$3,$4) AS email",
          [candidate.user_id, tokenHash, nextHash, requestId],
        );
        return result.rows[0]?.email ?? undefined;
      });
    },
  };
}
