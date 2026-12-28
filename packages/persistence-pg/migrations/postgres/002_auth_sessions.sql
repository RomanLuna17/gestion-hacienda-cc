-- Sesion unica, refresh por familia y challenge explicito de reemplazo.
CREATE TABLE core.sessions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES core.users(id),
    user_revision integer NOT NULL CHECK (user_revision > 0),
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
    revoked_at timestamptz,
    revoke_reason text CHECK (revoke_reason IN ('LOGOUT','REPLACED','EXPIRED','CREDENTIALS_CHANGED','REFRESH_REUSE')),
    CHECK (expires_at > created_at AND last_seen_at >= created_at),
    CHECK ((status = 'ACTIVE' AND revoked_at IS NULL AND revoke_reason IS NULL)
        OR (status = 'REVOKED' AND revoked_at IS NOT NULL AND revoke_reason IS NOT NULL)),
    UNIQUE (id, user_id)
);
CREATE UNIQUE INDEX sessions_one_active_user ON core.sessions(user_id) WHERE status = 'ACTIVE';

CREATE TABLE core.refresh_tokens (
    token_hash char(64) PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    family_id uuid NOT NULL REFERENCES core.sessions(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    rotated_at timestamptz,
    CHECK (rotated_at IS NULL OR rotated_at >= created_at)
);
CREATE UNIQUE INDEX refresh_one_current ON core.refresh_tokens(family_id) WHERE rotated_at IS NULL;

CREATE TABLE core.session_challenges (
    token_hash char(64) PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    user_id uuid NOT NULL,
    prior_session_id uuid NOT NULL,
    user_revision integer NOT NULL CHECK (user_revision > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '2 minutes'),
    consumed_at timestamptz,
    CHECK (expires_at > created_at),
    CHECK (consumed_at IS NULL OR consumed_at >= created_at),
    FOREIGN KEY (prior_session_id, user_id) REFERENCES core.sessions(id, user_id)
);
CREATE INDEX session_challenges_prior ON core.session_challenges(prior_session_id);

-- Runtime autentica; no puede editar usuarios, empresa ni catalogo de permisos.
GRANT SELECT (password_hash) ON core.users TO hacienda_runtime;
GRANT SELECT ON core.sessions, core.refresh_tokens, core.session_challenges TO hacienda_runtime;
GRANT INSERT (id, user_id, user_revision) ON core.sessions TO hacienda_runtime;
GRANT UPDATE (status, last_seen_at, revoked_at, revoke_reason) ON core.sessions TO hacienda_runtime;
GRANT INSERT (token_hash, family_id) ON core.refresh_tokens TO hacienda_runtime;
GRANT UPDATE (rotated_at) ON core.refresh_tokens TO hacienda_runtime;
GRANT INSERT (token_hash, user_id, prior_session_id, user_revision) ON core.session_challenges TO hacienda_runtime;
GRANT UPDATE (consumed_at) ON core.session_challenges TO hacienda_runtime;
GRANT INSERT (id, actor_id, action, entity_type, entity_id, request_id, after_data, source)
    ON ops.audit_events TO hacienda_runtime;
