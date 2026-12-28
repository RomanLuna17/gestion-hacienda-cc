import type { SessionUser, SessionView } from "@hacienda/application";
import type { PgExecutor } from "../transaction.js";
type SessionRow = {
  session_id: string;
  expires_at: Date;
  user_id: string;
  name: string;
  email_norm: string;
  role: SessionUser["role"];
  status: SessionUser["status"];
  is_owner: boolean;
  grants: SessionUser["grants"];
};
export async function lockUser(tx: PgExecutor, userId: string) {
  // Contrato para futuras bajas/cambios de contraseña: adquirir el mismo lock
  // ANTES de alterar la identidad y revocar sus sesiones. No retener durante Argon2.
  await tx.query(
    "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1::text, 731994))",
    [userId.toLowerCase()],
  );
}

export async function readSession(
  tx: PgExecutor,
  sessionId: string,
  userId: string,
): Promise<SessionView | undefined> {
  const { rows } = await tx.query<SessionRow>(
    `SELECT s.id AS session_id, s.expires_at, u.id AS user_id, u.name, u.email_norm,
       u.role, u.status, u.is_owner,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('code', p.permission_code, 'allowed', p.allowed))
         FROM core.user_permissions p WHERE p.user_id=u.id), '[]'::jsonb) AS grants
       FROM core.sessions s JOIN core.users u ON u.id=s.user_id
       WHERE s.id=$1 AND s.user_id=$2 AND s.status='ACTIVE'
         AND s.expires_at > clock_timestamp() AND u.status='ACTIVE' AND u.revision=s.user_revision`,
    [sessionId, userId],
  );
  const r = rows[0];
  if (!r) return undefined;
  return {
    sessionId: r.session_id,
    expiresAt: r.expires_at,
    user: {
      id: r.user_id,
      name: r.name,
      email: r.email_norm,
      role: r.role,
      status: r.status,
      isOwner: r.is_owner,
      grants: r.grants,
    },
  };
}
