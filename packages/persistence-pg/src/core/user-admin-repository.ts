import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  AuthError,
  UserAdminError,
  type AdminActor,
  type ManagedUser,
  type UserAdminRepository,
  type InvitationResult,
  type UserOperation,
  type InvitationDelivery,
} from "@hacienda/application";
import {
  hasPermission,
  protectManagedAccount,
  enabledStatus,
  UserPolicyError,
  validateEmployeePermissions,
} from "@hacienda/domain";
import { withTransaction, type PgExecutor } from "../transaction.js";
import { lockUser, readSession } from "./session-state.js";

type UserRow = {
  id: string;
  name: string;
  email_norm: string;
  role: ManagedUser["role"];
  status: ManagedUser["status"];
  is_owner: boolean;
  revision: number;
  permissions: ManagedUser["permissions"];
  has_active_session: boolean;
  has_password: boolean;
};
const projection = `SELECT u.id,u.name,u.email_norm,u.role,u.status,u.is_owner,u.revision,
  ARRAY(SELECT p.permission_code FROM core.user_permissions p WHERE p.user_id=u.id AND p.allowed ORDER BY p.permission_code) AS permissions,
  EXISTS(SELECT 1 FROM core.sessions s WHERE s.user_id=u.id AND s.status='ACTIVE'
    AND s.expires_at>clock_timestamp() AND u.status='ACTIVE' AND s.user_revision=u.revision) AS has_active_session,
  (u.password_hash IS NOT NULL) AS has_password
  FROM core.users u`;
function view(row: UserRow): ManagedUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email_norm,
    role: row.role,
    status: row.status,
    isOwner: row.is_owner,
    revision: row.revision,
    permissions: row.role === "ADMIN" ? [] : [...row.permissions].sort(),
    hasActiveSession: row.has_active_session,
  };
}
async function rowFor(tx: PgExecutor, id: string): Promise<UserRow> {
  const row = (await tx.query<UserRow>(projection + " WHERE u.id=$1", [id]))
    .rows[0];
  if (!row) throw new UserAdminError("USER_NOT_FOUND");
  return row;
}
function policy<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof UserPolicyError) throw new UserAdminError(error.code);
    throw error;
  }
}
async function lockActors(tx: PgExecutor, ...ids: string[]) {
  // Orden estable entre actor/objetivo, compatible con auth que bloquea un usuario.
  for (const id of [...new Set(ids.map((id) => id.toLowerCase()))].sort())
    await lockUser(tx, id);
}
async function assertAdmin(tx: PgExecutor, actor: AdminActor) {
  const session = await readSession(tx, actor.sessionId, actor.userId);
  if (!session) throw new AuthError("INVALID_SESSION");
  if (!hasPermission(session.user, "users.manage"))
    throw new UserAdminError("FORBIDDEN");
}
async function managedTarget(
  tx: PgExecutor,
  actor: AdminActor,
  id: string,
  revision: number,
) {
  await lockActors(tx, actor.userId, id);
  await assertAdmin(tx, actor);
  const row = await rowFor(tx, id);
  policy(() =>
    protectManagedAccount(actor.userId, { id: row.id, isOwner: row.is_owner }),
  );
  if (row.revision !== revision) throw new UserAdminError("REVISION_CONFLICT");
  return row;
}
function auditData(row: UserRow) {
  // No guardar nombre, email, contraseña, hash o material de invitación.
  return {
    role: row.role,
    status: row.status,
    revision: row.revision,
    permissions: [...row.permissions].sort(),
  };
}
async function audit(
  tx: PgExecutor,
  actor: string,
  target: string,
  action: string,
  requestId: string,
  before: unknown,
  after: unknown,
) {
  await tx.query(
    `INSERT INTO ops.audit_events(id,actor_id,action,entity_type,entity_id,request_id,before_data,after_data,source)
    VALUES($1,$2,$3,'user',$4,$5,$6::jsonb,$7::jsonb,'API')`,
    [
      randomUUID(),
      actor,
      action,
      target,
      requestId,
      before === null ? null : JSON.stringify(before),
      JSON.stringify(after),
    ],
  );
}
async function setPermissions(
  tx: PgExecutor,
  actorId: string,
  targetId: string,
  permissions: readonly string[],
) {
  await tx.query("DELETE FROM core.user_permissions WHERE user_id=$1", [
    targetId,
  ]);
  if (permissions.length)
    await tx.query(
      "INSERT INTO core.user_permissions(user_id,permission_code,allowed,changed_by) SELECT $1,code,true,$2 FROM unnest($3::text[]) AS code",
      [targetId, actorId, permissions],
    );
}
async function revokeSessions(tx: PgExecutor, id: string, reason: string) {
  const result = await tx.query(
    `UPDATE core.sessions SET status='REVOKED',revoked_at=clock_timestamp(),revoke_reason=$2 WHERE user_id=$1 AND status='ACTIVE'`,
    [id, reason],
  );
  return result.rowCount ?? 0;
}
async function revokeInvitations(tx: PgExecutor, id: string) {
  await tx.query(
    "UPDATE core.invitations SET revoked_at=clock_timestamp() WHERE user_id=$1 AND used_at IS NULL AND revoked_at IS NULL",
    [id],
  );
}
async function newInvitation(
  tx: PgExecutor,
  actorId: string,
  userId: string,
  id: string,
  hash: string,
  delivery: InvitationDelivery,
): Promise<Date> {
  const result = await tx.query<{ expires_at: Date }>(
    `INSERT INTO core.invitations(id,user_id,invited_by,token_hash,delivery) VALUES($1,$2,$3,$4,$5) RETURNING expires_at`,
    [id, userId, actorId, hash, delivery],
  );
  if (!result.rows[0]) throw new Error("INVITATION_WRITE_FAILED");
  return result.rows[0].expires_at;
}
async function invitationUser(tx: PgExecutor, hash: string) {
  return (
    await tx.query<{ user_id: string }>(
      "SELECT user_id FROM core.invitations WHERE token_hash=$1",
      [hash],
    )
  ).rows[0];
}
async function validInvitation(tx: PgExecutor, hash: string) {
  const r = await tx.query<{
    id: string;
    user_id: string;
    delivery: InvitationDelivery;
  }>(
    `SELECT i.id,i.user_id,i.delivery FROM core.invitations i JOIN core.users u ON u.id=i.user_id
    WHERE i.token_hash=$1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>clock_timestamp()
      AND u.status='INVITED' AND u.password_hash IS NULL AND NOT u.is_owner`,
    [hash],
  );
  return r.rows[0];
}

export function createUserAdminRepository(pool: Pool): UserAdminRepository {
  return {
    list(actor, limit, offset) {
      return withTransaction(pool, async (tx) => {
        await lockUser(tx, actor.userId);
        await assertAdmin(tx, actor);
        const result = await tx.query<UserRow>(
          projection + " ORDER BY lower(u.name),u.id LIMIT $1 OFFSET $2",
          [limit + 1, offset],
        );
        return {
          users: result.rows.slice(0, limit).map(view),
          limit,
          offset,
          hasMore: result.rows.length > limit,
        };
      });
    },
    invite(actor, data, requestId): Promise<InvitationResult> {
      return withTransaction(pool, async (tx) => {
        await lockUser(tx, actor.userId);
        await assertAdmin(tx, actor);
        const grants = policy(() =>
          validateEmployeePermissions(data.role, data.permissions),
        );
        const result = await tx.query(
          `INSERT INTO core.users(id,email_norm,name,role,status)
          VALUES($1,$2,$3,$4,'INVITED') ON CONFLICT(email_norm) DO NOTHING RETURNING id`,
          [data.id, data.email, data.name, data.role],
        );
        if (result.rowCount !== 1) throw new UserAdminError("EMAIL_IN_USE");
        await setPermissions(tx, actor.userId, data.id, grants);
        const expiresAt = await newInvitation(
          tx,
          actor.userId,
          data.id,
          data.invitationId,
          data.tokenHash,
          data.delivery,
        );
        const row = await rowFor(tx, data.id);
        await audit(
          tx,
          actor.userId,
          data.id,
          "user.invited",
          requestId,
          null,
          { ...auditData(row), delivery: data.delivery },
        );
        return { user: view(row), expiresAt };
      });
    },
    edit(actor, id, revision, data, requestId) {
      return withTransaction(pool, async (tx) => {
        const prior = await managedTarget(tx, actor, id, revision);
        const grants = policy(() =>
          validateEmployeePermissions(data.role, data.permissions),
        );
        const currentGrants = [...prior.permissions].sort();
        if (
          prior.name === data.name &&
          prior.role === data.role &&
          JSON.stringify(currentGrants) === JSON.stringify(grants)
        )
          return view(prior);
        await tx.query(
          "UPDATE core.users SET name=$2,role=$3,revision=revision+1,updated_at=clock_timestamp() WHERE id=$1",
          [id, data.name, data.role],
        );
        await setPermissions(tx, actor.userId, id, grants);
        const count = await revokeSessions(tx, id, "ACCESS_CHANGED");
        const row = await rowFor(tx, id);
        await audit(
          tx,
          actor.userId,
          id,
          "user.edited",
          requestId,
          auditData(prior),
          {
            ...auditData(row),
            nameChanged: prior.name !== row.name,
            sessionsRevoked: count,
          },
        );
        return view(row);
      });
    },
    transition(actor, id, revision, operation: UserOperation, requestId) {
      return withTransaction(pool, async (tx) => {
        const prior = await managedTarget(tx, actor, id, revision);
        let status = prior.status;
        let action: string;
        let reason: string;
        switch (operation) {
          case "disable":
            if (prior.status === "DISABLED")
              throw new UserAdminError("INVALID_USER_STATE");
            status = "DISABLED";
            action = "user.disabled";
            reason = "USER_DISABLED";
            await revokeInvitations(tx, id);
            break;
          case "enable":
            status = policy(() =>
              enabledStatus(prior.status, prior.has_password),
            );
            action = "user.enabled";
            reason = "ACCESS_CHANGED";
            // No resucitar invitaciones o sesiones viejas.
            break;
          case "revoke-sessions":
            if (prior.status !== "ACTIVE")
              throw new UserAdminError("INVALID_USER_STATE");
            action = "user.sessions_revoked";
            reason = "ADMIN_REVOKED";
            break;
          default:
            throw new UserAdminError("INVALID_INPUT");
        }
        await tx.query(
          "UPDATE core.users SET status=$2,revision=revision+1,updated_at=clock_timestamp() WHERE id=$1",
          [id, status],
        );
        const count = await revokeSessions(tx, id, reason);
        const row = await rowFor(tx, id);
        await audit(tx, actor.userId, id, action, requestId, auditData(prior), {
          ...auditData(row),
          sessionsRevoked: count,
        });
        return view(row);
      });
    },
    resend(actor, id, revision, invitationId, tokenHash, requestId, delivery) {
      return withTransaction(pool, async (tx) => {
        const prior = await managedTarget(tx, actor, id, revision);
        if (prior.status !== "INVITED" || prior.has_password)
          throw new UserAdminError("INVALID_USER_STATE");
        if (
          delivery === "LOCAL_MANUAL" &&
          (
            await tx.query(
              "SELECT 1 FROM core.invitations WHERE user_id=$1 AND delivery='EMAIL' LIMIT 1",
              [id],
            )
          ).rowCount
        )
          throw new UserAdminError("INVALID_USER_STATE");
        await revokeInvitations(tx, id);
        const expiresAt = await newInvitation(
          tx,
          actor.userId,
          id,
          invitationId,
          tokenHash,
          delivery,
        );
        await tx.query(
          "UPDATE core.users SET revision=revision+1,updated_at=clock_timestamp() WHERE id=$1",
          [id],
        );
        const row = await rowFor(tx, id);
        await audit(
          tx,
          actor.userId,
          id,
          "user.invitation_resent",
          requestId,
          auditData(prior),
          { ...auditData(row), delivery },
        );
        return { user: view(row), expiresAt };
      });
    },
    async canActivate(tokenHash) {
      return Boolean(await validInvitation(pool, tokenHash));
    },
    activate(tokenHash, passwordHash, requestId) {
      return withTransaction(pool, async (tx) => {
        const found = await invitationUser(tx, tokenHash);
        if (!found) return false;
        await lockUser(tx, found.user_id);
        const invite = await validInvitation(tx, tokenHash);
        if (!invite) return false;
        const prior = await rowFor(tx, invite.user_id);
        await tx.query(
          "UPDATE core.users SET password_hash=$2,status='ACTIVE',revision=revision+1,updated_at=clock_timestamp() WHERE id=$1",
          [invite.user_id, passwordHash],
        );
        await tx.query(
          "UPDATE core.invitations SET used_at=clock_timestamp() WHERE id=$1",
          [invite.id],
        );
        if (invite.delivery === "EMAIL") {
          const proof = await tx.query<{ verified: boolean }>(
            "SELECT core.verify_invitation_email($1,$2) AS verified",
            [invite.user_id, tokenHash],
          );
          if (proof.rows[0]?.verified !== true)
            throw new Error("INVITATION_EMAIL_PROOF_FAILED");
        }
        const row = await rowFor(tx, invite.user_id);
        await audit(
          tx,
          invite.user_id,
          invite.user_id,
          "user.activated",
          requestId,
          auditData(prior),
          { ...auditData(row), delivery: invite.delivery },
        );
        return true;
      });
    },
  };
}
