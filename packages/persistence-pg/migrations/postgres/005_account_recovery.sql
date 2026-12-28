-- Una cuenta heredada/manual NO se presume verificada.
ALTER TABLE core.users ADD COLUMN email_verified_at timestamptz;
GRANT SELECT (email_verified_at) ON core.users TO hacienda_runtime;

ALTER TABLE core.invitations DROP CONSTRAINT invitations_delivery_check;
ALTER TABLE core.invitations ADD CONSTRAINT invitations_delivery_check CHECK(delivery IN ('LOCAL_MANUAL','EMAIL'));
GRANT INSERT (delivery) ON core.invitations TO hacienda_runtime;

CREATE TABLE core.account_tokens (
    token_hash char(64) PRIMARY KEY CHECK(token_hash ~ '^[0-9a-f]{64}$'),
    user_id uuid NOT NULL REFERENCES core.users(id),
    purpose text NOT NULL CHECK(purpose IN ('VERIFY_EMAIL','RESET_PASSWORD')),
    user_revision integer NOT NULL CHECK(user_revision>0),
    email_norm varchar(254) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '20 minutes'),
    used_at timestamptz,
    revoked_at timestamptz,
    CHECK(expires_at>created_at),
    CHECK(used_at IS NULL OR used_at>=created_at),
    CHECK(revoked_at IS NULL OR revoked_at>=created_at),
    CHECK(used_at IS NULL OR revoked_at IS NULL)
);
CREATE UNIQUE INDEX account_tokens_one_open ON core.account_tokens(user_id,purpose)
    WHERE used_at IS NULL AND revoked_at IS NULL;
GRANT SELECT ON core.account_tokens TO hacienda_runtime;
GRANT INSERT (token_hash,user_id,purpose,user_revision,email_norm) ON core.account_tokens TO hacienda_runtime;
GRANT UPDATE (revoked_at) ON core.account_tokens TO hacienda_runtime;

-- Marcar correo de una invitacion EMAIL consumida en la misma operacion.
-- El email es inmutable para runtime. No conceder UPDATE generico del atributo.
CREATE FUNCTION core.verify_invitation_email(p_user uuid,p_token text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $fn$
    SELECT pg_advisory_xact_lock(hashtextextended(p_user::text,731994));
    WITH verified AS (
        UPDATE core.users u SET email_verified_at=clock_timestamp()
        WHERE u.id=p_user AND u.status='ACTIVE' AND NOT u.is_owner
          AND u.email_verified_at IS NULL
          AND EXISTS (SELECT 1 FROM core.invitations i WHERE i.user_id=u.id AND i.token_hash=p_token
            AND i.delivery='EMAIL' AND i.used_at IS NOT NULL AND i.revoked_at IS NULL
            AND i.used_at<i.expires_at)
        RETURNING u.id
    )
    SELECT EXISTS(SELECT 1 FROM verified);
$fn$;

-- Prueba del buzon y sesion propia simultaneamente. El titular no requiere
-- una excepcion general de RLS. No cambiar revision por verificar el correo.
CREATE FUNCTION core.confirm_account_email(p_user uuid,p_session uuid,p_token text,p_request uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $fn$
    SELECT pg_advisory_xact_lock(hashtextextended(p_user::text,731994));
    WITH verified AS (
        UPDATE core.users u SET email_verified_at=clock_timestamp()
        WHERE u.id=p_user AND u.status='ACTIVE' AND u.email_verified_at IS NULL
          AND EXISTS(SELECT 1 FROM core.sessions s WHERE s.id=p_session AND s.user_id=u.id
            AND s.status='ACTIVE' AND s.user_revision=u.revision AND s.expires_at>clock_timestamp())
          AND EXISTS(SELECT 1 FROM core.account_tokens t WHERE t.token_hash=p_token
            AND t.user_id=u.id AND t.purpose='VERIFY_EMAIL' AND t.user_revision=u.revision
            AND t.email_norm=u.email_norm AND t.used_at IS NULL AND t.revoked_at IS NULL
            AND t.expires_at>clock_timestamp())
        RETURNING u.id
    ), consumed AS (
        UPDATE core.account_tokens t SET used_at=clock_timestamp()
        FROM verified v WHERE t.token_hash=p_token AND t.user_id=v.id RETURNING t.user_id
    ), recorded AS (
        INSERT INTO ops.audit_events(id,actor_id,action,entity_type,entity_id,request_id,source)
        SELECT gen_random_uuid(),c.user_id,'user.email_verified','user',c.user_id,p_request,'API'
        FROM consumed c RETURNING id
    )
    SELECT EXISTS(SELECT 1 FROM recorded);
$fn$;

-- Reset vinculado a correo verificado, tipo, revision y vigencia; no acepta
-- un objetivo del cliente. Token se consume junto con clave, revision y sesiones.
CREATE FUNCTION core.reset_account_password(p_user uuid,p_token text,p_next text,p_request uuid)
RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $fn$
    SELECT pg_advisory_xact_lock(hashtextextended(p_user::text,731994));
    WITH changed AS (
        UPDATE core.users u SET password_hash=p_next,revision=u.revision+1,updated_at=clock_timestamp()
        WHERE u.id=p_user AND u.status='ACTIVE' AND u.email_verified_at IS NOT NULL
          AND u.password_hash<>p_next
          AND p_next ~ '^[$]argon2id[$]v=19[$]m=65536,t=3,p=1[$][A-Za-z0-9+/]{22}[$][A-Za-z0-9+/]{43}$'
          AND EXISTS(SELECT 1 FROM core.account_tokens t WHERE t.token_hash=p_token
            AND t.user_id=u.id AND t.purpose='RESET_PASSWORD' AND t.user_revision=u.revision
            AND t.email_norm=u.email_norm AND t.used_at IS NULL AND t.revoked_at IS NULL
            AND t.expires_at>clock_timestamp())
        RETURNING u.id,u.revision,u.email_norm
    ), consumed AS (
        UPDATE core.account_tokens t SET used_at=clock_timestamp()
        FROM changed c WHERE t.token_hash=p_token AND t.user_id=c.id RETURNING t.user_id
    ), revoked AS (
        UPDATE core.sessions s SET status='REVOKED',revoked_at=clock_timestamp(),revoke_reason='CREDENTIALS_CHANGED'
        FROM changed c WHERE s.user_id=c.id AND s.status='ACTIVE' RETURNING s.id
    ), recorded AS (
        INSERT INTO ops.audit_events(id,actor_id,action,entity_type,entity_id,request_id,after_data,source)
        SELECT gen_random_uuid(),c.id,'user.password_reset','user',c.id,p_request,
          jsonb_build_object('revision',c.revision,'sessionsRevoked',(SELECT count(*) FROM revoked)),'API'
        FROM changed c JOIN consumed t ON t.user_id=c.id RETURNING entity_id
    )
    SELECT c.email_norm::text FROM changed c JOIN recorded r ON r.entity_id=c.id;
$fn$;
REVOKE ALL ON FUNCTION core.verify_invitation_email(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.confirm_account_email(uuid,uuid,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.reset_account_password(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.verify_invitation_email(uuid,text) TO hacienda_runtime;
GRANT EXECUTE ON FUNCTION core.confirm_account_email(uuid,uuid,text,uuid) TO hacienda_runtime;
GRANT EXECUTE ON FUNCTION core.reset_account_password(uuid,text,text,uuid) TO hacienda_runtime;
