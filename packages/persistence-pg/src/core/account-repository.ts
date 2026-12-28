import type { AccountRepository, AuthCredentials } from "@hacienda/application";
import type { Pool } from "pg";
import { withTransaction } from "../transaction.js";
import { lockUser } from "./session-state.js";

export function createAccountRepository(pool: Pool): AccountRepository {
  return {
    async credentials(actor) {
      const result = await pool.query<{
        id: string;
        revision: number;
        password_hash: string;
        status: AuthCredentials["status"];
      }>(
        `SELECT u.id,u.revision,u.password_hash,u.status FROM core.users u
         JOIN core.sessions s ON s.user_id=u.id AND s.user_revision=u.revision
         WHERE u.id=$1 AND s.id=$2 AND u.status='ACTIVE' AND s.status='ACTIVE'
           AND s.expires_at>clock_timestamp()`,
        [actor.userId, actor.sessionId],
      );
      const row = result.rows[0];
      return (
        row && {
          userId: row.id,
          revision: row.revision,
          passwordHash: row.password_hash,
          status: row.status,
        }
      );
    },
    changePassword(input) {
      return withTransaction(pool, async (tx) => {
        // Mismo orden de locks que login, refresh y administracion.
        await lockUser(tx, input.userId);
        const result = await tx.query<{ changed: boolean }>(
          "SELECT core.change_own_password($1,$2,$3,$4,$5,$6) AS changed",
          [
            input.userId,
            input.sessionId,
            input.revision,
            input.priorHash,
            input.nextHash,
            input.requestId,
          ],
        );
        return result.rows[0]?.changed === true;
      });
    },
  };
}
