-- Solo para inicializacion local de un cluster nuevo por entrypoint oficial.
\getenv db_name POSTGRES_DB
\getenv migrator_password HACIENDA_MIGRATOR_PASSWORD
\getenv runtime_password HACIENDA_RUNTIME_PASSWORD
BEGIN;

CREATE ROLE hacienda_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'migrator_password';
CREATE ROLE hacienda_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'runtime_password';
-- Reservados; se habilitan y otorgan permisos exactos en etapa de operación.
CREATE ROLE hacienda_backup NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE hacienda_diagnostic NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

REVOKE ALL ON DATABASE :"db_name" FROM PUBLIC;
GRANT CONNECT, CREATE ON DATABASE :"db_name" TO hacienda_migrator;
GRANT CONNECT ON DATABASE :"db_name" TO hacienda_runtime;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

ALTER DATABASE :"db_name" SET timezone TO 'UTC';
ALTER ROLE hacienda_migrator SET search_path TO pg_catalog;
ALTER ROLE hacienda_runtime SET search_path TO pg_catalog;

COMMIT;
