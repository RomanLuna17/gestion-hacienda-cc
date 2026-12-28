-- Transferencia bilateral: el runtime nunca escribe directamente titularidad.
CREATE TABLE core.owner_transfers (
    id uuid PRIMARY KEY,
    source_user_id uuid NOT NULL REFERENCES core.users(id),
    target_user_id uuid NOT NULL REFERENCES core.users(id),
    source_session_id uuid NOT NULL,
    source_revision integer NOT NULL CHECK (source_revision > 0),
    target_revision integer NOT NULL CHECK (target_revision > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '15 minutes'),
    accepted_at timestamptz,
    cancelled_at timestamptz,
    CHECK (source_user_id <> target_user_id),
    CHECK (expires_at > created_at),
    CHECK (accepted_at IS NULL OR cancelled_at IS NULL),
    FOREIGN KEY (source_session_id, source_user_id) REFERENCES core.sessions(id,user_id)
);
CREATE UNIQUE INDEX owner_transfer_one_open ON core.owner_transfers(source_user_id)
    WHERE accepted_at IS NULL AND cancelled_at IS NULL;

-- Vista de elegibilidad compartida. La sesión del titular solicitante sigue vigente.
CREATE VIEW core.eligible_owner_transfers AS
    SELECT t.id,t.source_user_id,t.target_user_id,t.source_session_id,t.source_revision,
           t.target_revision,t.expires_at,a.name AS source_name,b.name AS target_name
    FROM core.owner_transfers t
    JOIN core.users a ON a.id=t.source_user_id
    JOIN core.users b ON b.id=t.target_user_id
    JOIN core.empresa c ON c.owner_user_id=a.id
    JOIN core.sessions s ON s.id=t.source_session_id AND s.user_id=a.id
    WHERE t.accepted_at IS NULL AND t.cancelled_at IS NULL
      AND t.expires_at>clock_timestamp()
      AND a.is_owner AND a.role='ADMIN' AND a.status='ACTIVE' AND a.revision=t.source_revision
      AND NOT b.is_owner AND b.role='ADMIN' AND b.status='ACTIVE' AND b.revision=t.target_revision
      AND s.status='ACTIVE' AND s.user_revision=a.revision AND s.expires_at>clock_timestamp();

CREATE FUNCTION core.request_owner_transfer(
    p_id uuid,p_source uuid,p_session uuid,p_revision integer,p_prior text,p_target uuid,p_request uuid
) RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
    SELECT pg_advisory_xact_lock(hashtextextended(least(p_source,p_target)::text,731994));
    SELECT pg_advisory_xact_lock(hashtextextended(greatest(p_source,p_target)::text,731994));
    WITH eligible AS (
        SELECT a.id AS source_id,b.id AS target_id,a.revision AS source_rev,b.revision AS target_rev
        FROM core.users a JOIN core.empresa c ON c.owner_user_id=a.id
        JOIN core.sessions s ON s.user_id=a.id
        JOIN core.users b ON b.id=p_target
        WHERE a.id=p_source AND a.is_owner AND a.status='ACTIVE' AND a.role='ADMIN'
          AND a.revision=p_revision AND a.password_hash=p_prior
          AND s.id=p_session AND s.status='ACTIVE' AND s.user_revision=a.revision AND s.expires_at>clock_timestamp()
          AND b.id<>a.id AND NOT b.is_owner AND b.status='ACTIVE' AND b.role='ADMIN'
    ), cancelled AS (
        UPDATE core.owner_transfers t SET cancelled_at=clock_timestamp()
        FROM eligible e WHERE t.source_user_id=e.source_id AND t.accepted_at IS NULL AND t.cancelled_at IS NULL
        RETURNING t.id
    ), inserted AS (
        INSERT INTO core.owner_transfers(id,source_user_id,target_user_id,source_session_id,source_revision,target_revision)
        SELECT p_id,source_id,target_id,p_session,source_rev,target_rev FROM eligible
        WHERE (SELECT count(*) FROM cancelled)>=0 RETURNING id,target_user_id
    ), recorded AS (
        INSERT INTO ops.audit_events(id,actor_id,action,entity_type,entity_id,request_id,after_data,source)
        SELECT gen_random_uuid(),p_source,'owner.transfer_requested','owner_transfer',id,p_request,
          jsonb_build_object('targetUserId',target_user_id,'superseded',(SELECT count(*) FROM cancelled)),'API'
        FROM inserted RETURNING id
    )
    SELECT EXISTS(SELECT 1 FROM recorded);
$fn$;

CREATE FUNCTION core.accept_owner_transfer(
    p_id uuid,p_source uuid,p_target uuid,p_session uuid,p_revision integer,p_prior text,p_request uuid
) RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
    SELECT pg_advisory_xact_lock(hashtextextended(least(p_source,p_target)::text,731994));
    SELECT pg_advisory_xact_lock(hashtextextended(greatest(p_source,p_target)::text,731994));
    WITH eligible AS (
        SELECT t.source_user_id,t.target_user_id
        FROM core.eligible_owner_transfers t
        JOIN core.users b ON b.id=t.target_user_id
        JOIN core.sessions s ON s.user_id=b.id
        WHERE t.id=p_id AND t.source_user_id=p_source AND t.target_user_id=p_target
          AND b.revision=p_revision AND b.password_hash=p_prior
          AND s.id=p_session AND s.status='ACTIVE' AND s.user_revision=b.revision AND s.expires_at>clock_timestamp()
    ), released AS (
        UPDATE core.users u SET is_owner=false,revision=u.revision+1,updated_at=clock_timestamp()
        FROM eligible e WHERE u.id=e.source_user_id RETURNING u.id
    ), promoted AS (
        UPDATE core.users u SET is_owner=true,revision=u.revision+1,updated_at=clock_timestamp()
        FROM eligible e JOIN released r ON r.id=e.source_user_id
        WHERE u.id=e.target_user_id RETURNING u.id
    ), company_changed AS (
        UPDATE core.empresa c SET owner_user_id=p.id,revision=c.revision+1,updated_at=clock_timestamp()
        FROM promoted p WHERE c.owner_user_id=p_source RETURNING c.id,c.revision
    ), consumed AS (
        UPDATE core.owner_transfers t SET accepted_at=clock_timestamp()
        FROM company_changed c WHERE t.id=p_id RETURNING t.id
    ), revoked AS (
        UPDATE core.sessions s SET status='REVOKED',revoked_at=clock_timestamp(),revoke_reason='ACCESS_CHANGED'
        FROM consumed t WHERE s.user_id IN (p_source,p_target) AND s.status='ACTIVE'
        RETURNING s.id
    ), recorded AS (
        INSERT INTO ops.audit_events(id,actor_id,action,entity_type,entity_id,request_id,after_data,source)
        SELECT gen_random_uuid(),p_target,'owner.transferred','company',c.id,p_request,
          jsonb_build_object('transferId',t.id,'previousOwnerId',p_source,'newOwnerId',p_target,
            'companyRevision',c.revision,'sessionsRevoked',(SELECT count(*) FROM revoked)),'API'
        FROM company_changed c CROSS JOIN consumed t RETURNING id
    )
    SELECT EXISTS(SELECT 1 FROM recorded);
$fn$;

CREATE FUNCTION core.cancel_owner_transfer(
    p_id uuid,p_source uuid,p_target uuid,p_actor uuid,p_session uuid,p_request uuid
) RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
    SELECT pg_advisory_xact_lock(hashtextextended(least(p_source,p_target)::text,731994));
    SELECT pg_advisory_xact_lock(hashtextextended(greatest(p_source,p_target)::text,731994));
    WITH changed AS (
        UPDATE core.owner_transfers t SET cancelled_at=clock_timestamp()
        WHERE t.id=p_id AND t.source_user_id=p_source AND t.target_user_id=p_target
          AND p_actor IN (p_source,p_target) AND t.accepted_at IS NULL AND t.cancelled_at IS NULL
          AND EXISTS (SELECT 1 FROM core.sessions s JOIN core.users u ON u.id=s.user_id
              WHERE s.id=p_session AND u.id=p_actor AND u.status='ACTIVE' AND s.status='ACTIVE'
                AND s.user_revision=u.revision AND s.expires_at>clock_timestamp())
        RETURNING t.id
    ), recorded AS (
        INSERT INTO ops.audit_events(id,actor_id,action,entity_type,entity_id,request_id,after_data,source)
        SELECT gen_random_uuid(),p_actor,'owner.transfer_cancelled','owner_transfer',id,p_request,
          jsonb_build_object('sourceUserId',p_source,'targetUserId',p_target),'API'
        FROM changed RETURNING id
    )
    SELECT EXISTS(SELECT 1 FROM recorded);
$fn$;

GRANT SELECT ON core.owner_transfers,core.eligible_owner_transfers TO hacienda_runtime;
REVOKE ALL ON FUNCTION core.request_owner_transfer(uuid,uuid,uuid,integer,text,uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.accept_owner_transfer(uuid,uuid,uuid,uuid,integer,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION core.cancel_owner_transfer(uuid,uuid,uuid,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.request_owner_transfer(uuid,uuid,uuid,integer,text,uuid,uuid) TO hacienda_runtime;
GRANT EXECUTE ON FUNCTION core.accept_owner_transfer(uuid,uuid,uuid,uuid,integer,text,uuid) TO hacienda_runtime;
GRANT EXECUTE ON FUNCTION core.cancel_owner_transfer(uuid,uuid,uuid,uuid,uuid,uuid) TO hacienda_runtime;
