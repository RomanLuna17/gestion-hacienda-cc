-- Escritura acotada incluso para el titular; no relajar RLS de 003.
-- El caso de uso verifica Argon2 fuera de la transaccion.
-- La funcion compara la fotografia y sesion vigentes bajo el lock comun.
CREATE FUNCTION core.change_own_password(
    p_user uuid, p_session uuid, p_revision integer,
    p_prior text, p_next text, p_request uuid
) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
    SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user::text, 731994));

    WITH changed AS (
        UPDATE core.users u
        SET password_hash=p_next, revision=u.revision+1, updated_at=clock_timestamp()
        WHERE u.id=p_user AND u.status='ACTIVE' AND u.revision=p_revision
          AND u.password_hash=p_prior AND p_prior<>p_next
          AND p_next ~ '^[$]argon2id[$]v=19[$]m=65536,t=3,p=1[$][A-Za-z0-9+/]{22}[$][A-Za-z0-9+/]{43}$'
          AND EXISTS (
            SELECT 1 FROM core.sessions s WHERE s.id=p_session AND s.user_id=u.id
              AND s.status='ACTIVE' AND s.user_revision=u.revision
              AND s.expires_at>clock_timestamp()
          )
        RETURNING u.id,u.revision
    ), revoked AS (
        UPDATE core.sessions s SET status='REVOKED',revoked_at=clock_timestamp(),
            revoke_reason='CREDENTIALS_CHANGED'
        FROM changed c WHERE s.user_id=c.id AND s.status='ACTIVE'
        RETURNING s.id
    ), recorded AS (
        INSERT INTO ops.audit_events(id,actor_id,action,entity_type,entity_id,request_id,after_data,source)
        SELECT gen_random_uuid(), c.id,'user.password_changed','user',c.id,p_request,
          jsonb_build_object('revision',c.revision,'sessionsRevoked',(SELECT count(*) FROM revoked)),'API'
        FROM changed c RETURNING id
    )
    SELECT EXISTS (SELECT 1 FROM recorded);
$fn$;

REVOKE ALL ON FUNCTION core.change_own_password(uuid,uuid,integer,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.change_own_password(uuid,uuid,integer,text,text,uuid) TO hacienda_runtime;
