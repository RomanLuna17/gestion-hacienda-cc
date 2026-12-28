-- Invitacion local manual. Canal email se incorporara en entrega posterior.
CREATE TABLE core.invitations (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES core.users(id),
    invited_by uuid NOT NULL REFERENCES core.users(id),
    token_hash char(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    delivery text NOT NULL DEFAULT 'LOCAL_MANUAL' CHECK (delivery = 'LOCAL_MANUAL'),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
    used_at timestamptz,
    revoked_at timestamptz,
    CHECK (expires_at > created_at),
    CHECK (used_at IS NULL OR used_at >= created_at),
    CHECK (revoked_at IS NULL OR revoked_at >= created_at),
    CHECK (used_at IS NULL OR revoked_at IS NULL)
);
CREATE UNIQUE INDEX invitations_one_open_user ON core.invitations(user_id)
    WHERE used_at IS NULL AND revoked_at IS NULL;

ALTER TABLE core.sessions DROP CONSTRAINT sessions_revoke_reason_check;
ALTER TABLE core.sessions ADD CONSTRAINT sessions_revoke_reason_check
    CHECK (revoke_reason IN ('LOGOUT','REPLACED','EXPIRED','CREDENTIALS_CHANGED',
       'REFRESH_REUSE','USER_DISABLED','ACCESS_CHANGED','ADMIN_REVOKED'));

-- No escribir is_owner, email existente, empresa, catalogo o borrar usuarios.
GRANT INSERT (id,email_norm,name,role,status) ON core.users TO hacienda_runtime;
GRANT UPDATE (name,role,status,password_hash,revision,updated_at) ON core.users TO hacienda_runtime;
GRANT INSERT (user_id,permission_code,allowed,changed_by) ON core.user_permissions TO hacienda_runtime;
GRANT DELETE ON core.user_permissions TO hacienda_runtime;
GRANT SELECT ON core.invitations TO hacienda_runtime;
GRANT INSERT (id,user_id,invited_by,token_hash) ON core.invitations TO hacienda_runtime;
GRANT UPDATE (used_at,revoked_at) ON core.invitations TO hacienda_runtime;
GRANT INSERT (before_data) ON ops.audit_events TO hacienda_runtime;

-- El titular queda fuera de las escrituras genéricas de runtime.
-- El futuro cambio de clave/transferencia del titular requerira un puerto
-- y una operacion SQL acotada, con reautenticacion y auditoria.
ALTER TABLE core.users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_runtime_read ON core.users FOR SELECT TO hacienda_runtime USING (true);
CREATE POLICY users_runtime_invite ON core.users FOR INSERT TO hacienda_runtime
    WITH CHECK (NOT is_owner AND status = 'INVITED' AND password_hash IS NULL);
CREATE POLICY users_runtime_manage ON core.users FOR UPDATE TO hacienda_runtime
    USING (NOT is_owner) WITH CHECK (NOT is_owner);
