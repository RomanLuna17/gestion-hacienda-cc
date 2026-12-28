import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type {
  AuthCredentials,
  AuthRepository,
  LoginOutcome,
  SessionOutcome,
  SessionSeed,
  SessionView,
} from "@hacienda/application";
import { withTransaction, type PgExecutor } from "../transaction.js";
import { lockUser, readSession } from "./session-state.js";

type CredentialRow = {
  user_id: string;
  revision: number;
  password_hash: string | null;
  status: AuthCredentials["status"];
};
type ActiveRow = { id: string; valid: boolean; user_revision: number };

async function audit(
  tx: PgExecutor,
  userId: string,
  sessionId: string,
  action: string,
  requestId: string,
  detail: Record<string, string> = {},
) {
  await tx.query(
    `INSERT INTO ops.audit_events(id, actor_id, action, entity_type, entity_id, request_id, after_data, source)
       VALUES($1,$2,$3,'session',$4,$5,$6::jsonb,'API')`,
    [
      randomUUID(),
      userId,
      action,
      sessionId,
      requestId,
      JSON.stringify(detail),
    ],
  );
}

async function revoke(tx: PgExecutor, sessionId: string, reason: string) {
  await tx.query(
    `UPDATE core.sessions SET status='REVOKED', revoked_at=clock_timestamp(), revoke_reason=$2
        WHERE id=$1 AND status='ACTIVE'`,
    [sessionId, reason],
  );
}
async function createSession(
  tx: PgExecutor,
  input: SessionSeed,
  userId: string,
  revision: number,
): Promise<SessionView> {
  await tx.query(
    "INSERT INTO core.sessions(id,user_id,user_revision) VALUES($1,$2,$3)",
    [input.sessionId, userId, revision],
  );
  await tx.query(
    "INSERT INTO core.refresh_tokens(token_hash,family_id) VALUES($1,$2)",
    [input.refreshHash, input.sessionId],
  );
  const session = await readSession(tx, input.sessionId, userId);
  if (!session) throw new Error("SESSION_CREATION_INCONSISTENT");
  return session;
}
const invalid = { kind: "invalid" } as const;

export function createAuthRepository(pool: Pool): AuthRepository {
  return {
    async credentials(email) {
      const { rows } = await pool.query<CredentialRow>(
        "SELECT id AS user_id, revision, password_hash, status FROM core.users WHERE email_norm=$1",
        [email],
      );
      const r = rows[0];
      return (
        r && {
          userId: r.user_id,
          revision: r.revision,
          passwordHash: r.password_hash,
          status: r.status,
        }
      );
    },
    login(input): Promise<LoginOutcome> {
      return withTransaction(pool, async (tx) => {
        await lockUser(tx, input.userId);
        const { rows } = await tx.query<CredentialRow>(
          "SELECT id AS user_id, revision, password_hash, status FROM core.users WHERE id=$1",
          [input.userId],
        );
        const user = rows[0];
        if (
          !user ||
          user.status !== "ACTIVE" ||
          user.revision !== input.revision ||
          user.password_hash !== input.passwordHash
        )
          return invalid;
        const active = (
          await tx.query<ActiveRow>(
            "SELECT id, user_revision, expires_at > clock_timestamp() AS valid FROM core.sessions WHERE user_id=$1 AND status='ACTIVE'",
            [input.userId],
          )
        ).rows[0];
        if (active && active.valid && active.user_revision === user.revision) {
          const { rows } = await tx.query<{ expires_at: Date }>(
            `INSERT INTO core.session_challenges(token_hash,user_id,prior_session_id,user_revision)
              VALUES($1,$2,$3,$4) RETURNING expires_at`,
            [input.challengeHash, input.userId, active.id, user.revision],
          );
          const expiresAt = rows[0]?.expires_at;
          if (!expiresAt) throw new Error("CHALLENGE_CREATION_INCONSISTENT");
          return { kind: "challenge", expiresAt };
        }
        if (active) {
          const reason = active.valid ? "CREDENTIALS_CHANGED" : "EXPIRED";
          await revoke(tx, active.id, reason);
          await audit(
            tx,
            input.userId,
            active.id,
            "session.revoked",
            input.requestId,
            { reason },
          );
        }
        const session = await createSession(
          tx,
          input,
          input.userId,
          user.revision,
        );
        await audit(
          tx,
          input.userId,
          session.sessionId,
          "session.login",
          input.requestId,
        );
        return { kind: "session", session };
      });
    },
    replace(input): Promise<SessionOutcome> {
      return withTransaction(pool, async (tx) => {
        const found = (
          await tx.query<{ user_id: string }>(
            "SELECT user_id FROM core.session_challenges WHERE token_hash=$1",
            [input.challengeHash],
          )
        ).rows[0];
        if (!found) return invalid;
        await lockUser(tx, found.user_id);
        const { rows } = await tx.query<{
          user_id: string;
          prior_session_id: string;
          user_revision: number;
        }>(
          `SELECT c.user_id,c.prior_session_id,c.user_revision
           FROM core.session_challenges c JOIN core.sessions s ON s.id=c.prior_session_id
           JOIN core.users u ON u.id=c.user_id
           WHERE c.token_hash=$1 AND c.consumed_at IS NULL AND c.expires_at > clock_timestamp()
             AND s.status='ACTIVE' AND s.expires_at > clock_timestamp()
             AND s.user_revision=c.user_revision AND u.status='ACTIVE' AND u.revision=c.user_revision`,
          [input.challengeHash],
        );
        const c = rows[0];
        if (!c) return invalid;
        await tx.query(
          "UPDATE core.session_challenges SET consumed_at=clock_timestamp() WHERE token_hash=$1",
          [input.challengeHash],
        );
        await revoke(tx, c.prior_session_id, "REPLACED");
        const session = await createSession(
          tx,
          input,
          c.user_id,
          c.user_revision,
        );
        await audit(
          tx,
          c.user_id,
          session.sessionId,
          "session.replaced",
          input.requestId,
          { priorSessionId: c.prior_session_id },
        );
        return { kind: "session", session };
      });
    },
    rotate(input): Promise<SessionOutcome> {
      return withTransaction(pool, async (tx) => {
        const found = (
          await tx.query<{ user_id: string; family_id: string }>(
            "SELECT s.user_id,r.family_id FROM core.refresh_tokens r JOIN core.sessions s ON s.id=r.family_id WHERE r.token_hash=$1",
            [input.presentedHash],
          )
        ).rows[0];
        if (!found) return invalid;
        await lockUser(tx, found.user_id);
        const session = await readSession(tx, found.family_id, found.user_id);
        if (!session) return invalid;
        const r = (
          await tx.query<{ rotated_at: Date | null }>(
            "SELECT rotated_at FROM core.refresh_tokens WHERE token_hash=$1 AND family_id=$2",
            [input.presentedHash, found.family_id],
          )
        ).rows[0];
        if (!r) return invalid;
        if (r.rotated_at !== null) {
          // Reuso de token previo: revocar ESTA familia, no otra sesión posterior.
          // Retornar inválido, no lanzar aquí: la revocación debe confirmarse.
          await revoke(tx, session.sessionId, "REFRESH_REUSE");
          await audit(
            tx,
            found.user_id,
            session.sessionId,
            "session.refresh_reuse",
            input.requestId,
          );
          return invalid;
        }
        await tx.query(
          "UPDATE core.refresh_tokens SET rotated_at=clock_timestamp() WHERE token_hash=$1",
          [input.presentedHash],
        );
        await tx.query(
          "INSERT INTO core.refresh_tokens(token_hash,family_id) VALUES($1,$2)",
          [input.refreshHash, session.sessionId],
        );
        await tx.query(
          "UPDATE core.sessions SET last_seen_at=clock_timestamp() WHERE id=$1",
          [session.sessionId],
        );
        // Expiración absoluta. Rotar nunca extiende el vencimiento de la sesión.
        const current = await readSession(tx, session.sessionId, found.user_id);
        if (!current) throw new Error("SESSION_ROTATION_EXPIRED");
        return { kind: "session", session: current };
      });
    },
    session(sessionId, userId) {
      return readSession(pool, sessionId, userId);
    },
    logout(sessionId, userId, requestId) {
      return withTransaction(pool, async (tx) => {
        await lockUser(tx, userId);
        if (!(await readSession(tx, sessionId, userId))) return false;
        await revoke(tx, sessionId, "LOGOUT");
        await audit(tx, userId, sessionId, "session.logout", requestId);
        return true;
      });
    },
  };
}
