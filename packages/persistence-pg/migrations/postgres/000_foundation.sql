-- Esquemas de propiedad según V1.2 p. 49.
-- ops y su historial son gestionados por el runner bajo lock.
CREATE SCHEMA core;
CREATE SCHEMA docs;
CREATE SCHEMA fin;

REVOKE ALL ON SCHEMA core, docs, fin, ops FROM PUBLIC;
GRANT USAGE ON SCHEMA core, docs, fin, ops TO hacienda_runtime;

-- No GRANT ALL ni privilegios por defecto sobre futuras tablas.
-- Cada módulo define permisos mínimos en su migración (001_core.sql, etc.).
