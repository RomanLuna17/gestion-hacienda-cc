import {
  BootstrapError,
  type BootstrapRepository,
  type BootstrapState,
  type BootstrapWrite,
} from "@hacienda/application";
import type { Pool } from "pg";
import { hasExpectedRole } from "../identity.js";
import { hasExactHistory, readHistory, type Migration } from "../migrations.js";
import { withTransaction, type PgExecutor } from "../transaction.js";

async function readState(tx: PgExecutor): Promise<BootstrapState> {
  const { rows } = await tx.query<{
    company: boolean;
    users: boolean;
    owner: boolean;
    audited: boolean;
    auditAny: boolean;
  }>(`SELECT
      EXISTS(SELECT 1 FROM core.empresa) AS company,
      EXISTS(SELECT 1 FROM core.users) AS users,
      EXISTS(SELECT 1 FROM core.empresa e JOIN core.users u ON u.id=e.owner_user_id
        WHERE u.is_owner AND u.role='ADMIN' AND u.status='ACTIVE') AS owner,
      EXISTS(SELECT 1 FROM ops.audit_events a JOIN core.empresa e ON e.id=a.entity_id
        WHERE a.action='installation.bootstrap' AND a.entity_type='company' AND a.source='CLI') AS audited,
      EXISTS(SELECT 1 FROM ops.audit_events) AS "auditAny"`);
  const row = rows[0];
  if (!row) return "INCONSISTENT";
  if (row.company && row.users && row.owner && row.audited)
    return "INITIALIZED";
  if (!row.company && !row.users && !row.auditAny) return "EMPTY";
  return "INCONSISTENT";
}

export function createBootstrapRepository(
  pool: Pool,
  migrations: readonly Migration[],
): BootstrapRepository {
  const expected = migrations.map((item) => Object.freeze({ ...item }));
  async function withCheckedState<T>(
    work: (tx: PgExecutor, state: BootstrapState) => Promise<T>,
  ): Promise<T> {
    return withTransaction(pool, async (tx) => {
      if (!(await hasExpectedRole(tx, "hacienda_migrator"))) {
        throw new BootstrapError("BOOTSTRAP_ROLE_REQUIRED");
      }
      // Mismo lock de migraciones: sincroniza bootstrap con otros bootstrap
      // y con cambios de esquema. No se retiene mientras el operador escribe.
      await tx.query(
        "SELECT pg_catalog.pg_advisory_xact_lock($1, $2)",
        [723581, 1],
      );
      try {
        const history = await readHistory(tx);
        if (
          !hasExactHistory(history, expected) ||
          !expected.some((m) => m.filename === "001_core.sql")
        ) {
          throw new BootstrapError("SCHEMA_NOT_READY");
        }
      } catch {
        throw new BootstrapError("SCHEMA_NOT_READY");
      }
      return work(tx, await readState(tx));
    });
  }

  return {
    getState() {
      return withCheckedState(async (_tx, state) => state);
    },
    initialize(data: BootstrapWrite) {
      return withCheckedState(async (tx, state) => {
        if (state === "INITIALIZED")
          throw new BootstrapError("ALREADY_INITIALIZED");
        if (state !== "EMPTY")
          throw new BootstrapError("INCONSISTENT_INSTALLATION");
        await tx.query(
          `INSERT INTO core.users(id, email_norm, name, password_hash, role, is_owner, status)
           VALUES ($1, $2, $3, $4, 'ADMIN', true, 'ACTIVE')`,
          [
            data.owner.id,
            data.owner.email,
            data.owner.name,
            data.owner.passwordHash,
          ],
        );
        await tx.query(
          `INSERT INTO core.empresa(id, owner_user_id, razon_social, cuit)
           VALUES ($1, $2, $3, $4)`,
          [
            data.company.id,
            data.owner.id,
            data.company.razonSocial,
            data.company.cuit,
          ],
        );
        // Datos mínimos, sin email, CUIT, nombre, password ni hash.
        await tx.query(
          `INSERT INTO ops.audit_events(id, actor_id, action, entity_type, entity_id, request_id, after_data, source)
           VALUES ($1, $2, 'installation.bootstrap', 'company', $3, $4, $5::jsonb, 'CLI')`,
          [
            data.audit.id,
            data.owner.id,
            data.company.id,
            data.audit.requestId,
            JSON.stringify({
              ownerId: data.owner.id,
              role: "ADMIN",
              status: "ACTIVE",
            }),
          ],
        );
      });
    },
  };
}
