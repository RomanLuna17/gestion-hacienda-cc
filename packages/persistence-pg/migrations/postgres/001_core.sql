-- Identidad de una instalación. No tenant_id ni cupos.
CREATE TABLE core.users (
    id uuid PRIMARY KEY,
    email_norm varchar(254) NOT NULL UNIQUE,
    name varchar(160) NOT NULL CHECK (length(btrim(name)) > 0),
    password_hash text,
    role text NOT NULL CHECK (role IN ('ADMIN', 'EMPLEADO')),
    is_owner boolean NOT NULL DEFAULT false,
    status text NOT NULL CHECK (status IN ('INVITED', 'ACTIVE', 'DISABLED')),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_email_normalized CHECK (
        email_norm = lower(email_norm)
        AND email_norm ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
        AND email_norm ~ '^[!-~]+$'
    ),
    CONSTRAINT user_password_format CHECK (
        password_hash IS NULL OR
        (password_hash LIKE '$argon2id$%' AND length(password_hash) <= 512)
    ),
    CONSTRAINT active_requires_password CHECK (status <> 'ACTIVE' OR password_hash IS NOT NULL),
    CONSTRAINT invited_without_password CHECK (status <> 'INVITED' OR password_hash IS NULL),
    CONSTRAINT owner_active_admin CHECK (NOT is_owner OR (role = 'ADMIN' AND status = 'ACTIVE')),
    UNIQUE (id, is_owner)
);

CREATE UNIQUE INDEX users_one_owner ON core.users (is_owner) WHERE is_owner;

CREATE TABLE core.empresa (
    id uuid PRIMARY KEY,
    singleton boolean NOT NULL DEFAULT true UNIQUE CHECK (singleton),
    owner_user_id uuid NOT NULL,
    razon_social varchar(160) NOT NULL CHECK (length(btrim(razon_social)) > 0),
    cuit varchar(11) NOT NULL CHECK (cuit ~ '^[0-9]{11}$' AND cuit <> '00000000000'),
    nombre_comercial varchar(160),
    contact_email varchar(254),
    telefono varchar(60),
    domicilio varchar(300),
    timezone text NOT NULL DEFAULT 'America/Argentina/Buenos_Aires',
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- singleton siempre true: obliga a referenciar al usuario cuyo is_owner=true.
    -- Diferida para permitir futura transferencia explícita en una transacción.
    CONSTRAINT company_active_owner FOREIGN KEY (owner_user_id, singleton)
        REFERENCES core.users (id, is_owner) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE core.permissions (
    code text PRIMARY KEY,
    employee_grantable boolean NOT NULL,
    UNIQUE (code, employee_grantable)
);

INSERT INTO core.permissions(code, employee_grantable) VALUES
    ('clients.read', true),
    ('clients.write', true),
    ('deals.read', true),
    ('deals.draft.write', true),
    ('documents.read', true),
    ('documents.draft.write', true),
    ('documents.confirm', true),
    ('agenda.read', true),
    ('reports.read', true),
    ('payments.register', true),
    ('payments.confirm', true),
    ('interest.calculate', true),
    ('interest.apply', true),
    ('interest.waive', true),
    ('installments.extend', true),
    ('movements.reverse', true),
    ('banks.read', true),
    ('banks.write', true),
    ('banks.verify', true),
    ('banks.instructions', true),
    ('users.manage', false),
    ('company.manage', false),
    ('policies.manage', false),
    ('backups.manage', false),
    ('services.manage', false),
    ('notifications.manage', false),
    ('audit.read', false),
    ('owner.transfer', false);

CREATE TABLE core.user_permissions (
    user_id uuid NOT NULL REFERENCES core.users(id),
    permission_code text NOT NULL,
    employee_grantable boolean NOT NULL DEFAULT true CHECK (employee_grantable),
    allowed boolean NOT NULL,
    changed_by uuid NOT NULL REFERENCES core.users(id),
    changed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, permission_code),
    FOREIGN KEY (permission_code, employee_grantable)
        REFERENCES core.permissions(code, employee_grantable)
);

-- Auditoría base. El bootstrap registra un evento en la misma transacción.
CREATE TABLE ops.audit_events (
    id uuid PRIMARY KEY,
    actor_id uuid REFERENCES core.users(id),
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    request_id uuid NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    reason text,
    before_data jsonb,
    after_data jsonb,
    source text NOT NULL CHECK (source IN ('CLI', 'API', 'WORKER'))
);
CREATE INDEX audit_events_recorded_at_idx ON ops.audit_events (recorded_at, id);

-- En esta entrega la API no escribe identidad ni consulta hashes.
-- Los grants restantes se incorporan junto con casos de uso autorizados.
GRANT SELECT ON core.empresa, core.permissions, core.user_permissions TO hacienda_runtime;
GRANT SELECT (id, email_norm, name, role, is_owner, status, revision, created_at, updated_at)
    ON core.users TO hacienda_runtime;
