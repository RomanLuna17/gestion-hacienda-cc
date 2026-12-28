import type {
  OwnershipRepository,
  OwnerCredentials,
  PendingOwnerTransfer,
} from "@hacienda/application";
import type { Pool } from "pg";
import { withTransaction, type PgExecutor } from "../transaction.js";
import { lockUser } from "./session-state.js";

async function lockPair(tx: PgExecutor, a: string, b: string) {
  for (const id of [...new Set([a.toLowerCase(), b.toLowerCase()])].sort())
    await lockUser(tx, id);
}
async function participants(tx: PgExecutor, id: string) {
  const { rows } = await tx.query<{
    source_user_id: string;
    target_user_id: string;
  }>(
    "SELECT source_user_id,target_user_id FROM core.owner_transfers WHERE id=$1",
    [id],
  );
  return rows[0];
}
export function createOwnershipRepository(pool: Pool): OwnershipRepository {
  return {
    async credentials(actor) {
      const { rows } = await pool.query<{
        id: string;
        revision: number;
        password_hash: string;
        role: OwnerCredentials["role"];
        is_owner: boolean;
        status: OwnerCredentials["status"];
      }>(
        `SELECT u.id,u.revision,u.password_hash,u.status,u.role,u.is_owner FROM core.users u
         JOIN core.sessions s ON s.user_id=u.id AND s.user_revision=u.revision
         WHERE u.id=$1 AND s.id=$2 AND u.status='ACTIVE' AND s.status='ACTIVE' AND s.expires_at>clock_timestamp()`,
        [actor.userId, actor.sessionId],
      );
      const r = rows[0];
      return (
        r && {
          userId: r.id,
          revision: r.revision,
          passwordHash: r.password_hash,
          status: r.status,
          role: r.role,
          isOwner: r.is_owner,
        }
      );
    },
    request(input) {
      return withTransaction(pool, async (tx) => {
        await lockPair(tx, input.userId, input.targetUserId);
        const { rows } = await tx.query<{ ok: boolean }>(
          "SELECT core.request_owner_transfer($1,$2,$3,$4,$5,$6,$7) AS ok",
          [
            input.id,
            input.userId,
            input.sessionId,
            input.revision,
            input.priorHash,
            input.targetUserId,
            input.requestId,
          ],
        );
        return rows[0]?.ok === true;
      });
    },
    async pending(actor) {
      const { rows } = await pool.query<PendingOwnerTransfer>(
        `SELECT t.id,t.source_user_id AS "sourceUserId",t.source_name AS "sourceName",
          t.target_user_id AS "targetUserId",t.target_name AS "targetName",
          to_char(t.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt"
         FROM core.eligible_owner_transfers t
         JOIN core.users u ON u.id=$1 AND u.id IN(t.source_user_id,t.target_user_id)
         JOIN core.sessions s ON s.user_id=u.id AND s.id=$2 AND s.user_revision=u.revision
         WHERE s.status='ACTIVE' AND s.expires_at>clock_timestamp() ORDER BY t.id`,
        [actor.userId, actor.sessionId],
      );
      return rows;
    },
    accept(input) {
      return withTransaction(pool, async (tx) => {
        const pair = await participants(tx, input.id);
        if (!pair || pair.target_user_id !== input.userId) return false;
        await lockPair(tx, pair.source_user_id, pair.target_user_id);
        const { rows } = await tx.query<{ ok: boolean }>(
          "SELECT core.accept_owner_transfer($1,$2,$3,$4,$5,$6,$7) AS ok",
          [
            input.id,
            pair.source_user_id,
            input.userId,
            input.sessionId,
            input.revision,
            input.priorHash,
            input.requestId,
          ],
        );
        return rows[0]?.ok === true;
      });
    },
    cancel(actor, id, requestId) {
      return withTransaction(pool, async (tx) => {
        const pair = await participants(tx, id);
        if (
          !pair ||
          ![pair.source_user_id, pair.target_user_id].includes(actor.userId)
        )
          return false;
        await lockPair(tx, pair.source_user_id, pair.target_user_id);
        const { rows } = await tx.query<{ ok: boolean }>(
          "SELECT core.cancel_owner_transfer($1,$2,$3,$4,$5,$6) AS ok",
          [
            id,
            pair.source_user_id,
            pair.target_user_id,
            actor.userId,
            actor.sessionId,
            requestId,
          ],
        );
        return rows[0]?.ok === true;
      });
    },
  };
}
