# ADR 0003 — PostgreSQL 17, migraciones y protocolo transaccional

Estado: implementado como infraestructura de desarrollo; aceptación Windows/CI pendiente.
Fecha: 2026-12-25.
Referencias: V1.2 pp. 39, 41–44, 49–51, 59, 62, 67, 74, 79, 135, 137–141.

## Contexto y alternativas

V16 dispone de pool pg, tx y runner SHA-256 con advisory lock, pero usa esquema y usuarios multiempresa incompatibles. Se conserva la idea; se reimplementa como workspace separado. Alternativas descartadas: API con superusuario, ORM que sincroniza esquema al arrancar, una única base compartida por desarrollo/tests, migraciones de V16 o SQLite como fallback.

## Decisión

- PostgreSQL 17 con Compose de desarrollo, volumen persistente y publicación en loopback 55432 para evitar conflicto con V16. Test separado por servicio, DB, credenciales y puerto 55433, con almacenamiento temporal. Etiqueta postgres:17 para desarrollo; antes de producción se requiere fijar/revisar imagen y proceso de parches.
- Bootstrap solo inicialización; migrator puede crear schema y aplica cambios; runtime tiene CONNECT/USAGE y solo SELECT de metadata al inicio. Backup/diagnóstico reservados NOLOGIN sin grants hasta diseño operativo. No grants globales ni default privileges que concedan escrituras futuras sin revisión.
- Workspace @hacienda/persistence-pg. Pools separados; API solo instancia runtime. PgExecutor y TransactionPool son contratos de infraestructura, NO puertos de dominio. Cada caso de uso futuro tendrá repositorios tipados y UoW que construye esos repositorios con una conexión. Sin repositorio genérico.
- Pool runtime 10 conexiones máximo, migrator 2. Conexión 3 s, statement timeout runtime 10 s/migrator 60 s, lock timeout runtime 5 s/migrator 30 s, idle in transaction 15 s. Hipótesis iniciales, medir antes de producción. Eventos de pool sin mensajes ni credenciales.
- Parsers por pool: NUMERIC, DATE, INT8 (y arrays) preservados como texto; binario de esos tipos se rechaza. Se constató que el parser predeterminado de NUMERIC[] convierte a float, por eso se adapta. TIMESTAMPTZ usa el parser normal; zona DB UTC. Presentación Argentina en futura UI. No usar JSON/JSONB para transportar importes numéricos sin cast explícito a text y validación de DTO: su parser estándar de JSON puede convertir números a Number.
- Se crea 000_foundation.sql (core, docs, fin); ops e historial por el runner. 001_core.sql queda reservado a identidad/empresa. Metadata versión/nombre/checksum/fecha. SHA-256 sobre UTF-8 canónico LF, sin BOM; versión consecutiva desde 000. Historial aplicado debe ser prefijo exacto del manifest, no se edita ni se elimina una migración aplicada.
- Un lock advisory exclusivo transaccional por base antes de metadata; todas las pendientes en una transacción compatible. SQL de confianza versionado, sin control transaccional explícito ni DDL no transaccional. Guardia textual conservadora que incluso rechaza BEGIN/END en funciones/comentarios/literales: antes de SQL procedimental se revisará el parser/política y ADR. No es un sandbox ni un parser SQL completo. No ejecutar SQL de usuarios.
- withTransaction: adquirir una conexión, BEGIN, ejecutar, COMMIT antes del resultado; rollback si falla el trabajo; descartar conexión de estado incierto y liberar siempre. READ COMMITTED por defecto, SERIALIZABLE explícito. Errores 40001/40P01 clasificados, sin retry automático. Si COMMIT no responde, COMMIT_OUTCOME_UNKNOWN: no asumir rollback. Si COMMIT devuelve ROLLBACK, tampoco éxito. La recuperación idempotente de intenciones financieras se construirá antes de los flujos de dinero.
- /health verifica proceso; /ready comprueba identidad runtime de PG17 e historial exacto. Falla cerrado ante ausencia, drift del historial o error. No comprueba todas las invariantes ni detecta modificaciones manuales de tablas si el historial no cambió. En esta etapa un manifest antiguo no acepta schema adelantado; antes de releases definir compatibilidad expand/migrate/contract y readiness de rollback de código, no downgrade automático de datos.

## Seguridad y operación

Esta etapa es local, no productiva. .env de desarrollo incluye claves separadas para Compose/CLI/tests/runtime para facilitar ejecución local; en producción el proceso API recibirá exclusivamente credenciales runtime, administradas por secret manager/entorno, no el .env de Compose. TLS privado, roles de backup/diagnóstico, RPO/RTO, restore y retención se completan antes de piloto. Zona DB UTC. La API no ejecuta cambios de esquema al iniciar.

## Pruebas y evidencias

Pruebas PG reales: inicial/incremental, segunda ejecución, checksum alterado, historia adelantada, runners concurrentes, rollback de lote, privilegios, scalar/array exactos, rollback de escrituras, transacción abortada, rechazo diferido en COMMIT, respuesta simuladamente perdida tras COMMIT, concurrencia 100–80–80 y deadlock inducido. Los tests de fallos artificiales de conexión/protocolo complementan, no sustituyen, PG real. Datos de test sin semántica comercial; no cumplen por sí solos T-01 a T-12 del producto.
