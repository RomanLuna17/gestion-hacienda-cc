# Gestión Hacienda — Cuentas Corrientes

Nuevo producto para una única consignataria, según especificación definitiva V1.2 (25/12/2026). Edición conectada prioritaria.

**Estado: identidad base e inicialización de instalación (entrega 03A). No apta para producción.**

## Requisitos

- Node.js 24 recomendado, o Node 22 desde 22.13; npm >= 10; Git.
- Docker Desktop en Windows (contenedores Linux) y Docker Compose v2.
- Ejecutar comandos en PowerShell desde raíz. La V16 y su DB quedan intactas.

## Arranque local

Si venís de entrega 01, guardá una copia de tu .env y completá las variables de la nueva plantilla. Si no cambiaste API_HOST/API_PORT/NODE_ENV, podés copiar:

```powershell
if (Test-Path .env) { Copy-Item .env .env.etapa01.bak }
Copy-Item .env.example .env
npm ci
docker compose up -d --wait postgres
npm run db:migrate
npm run db:migrate
npm run verify
npm run dev:api
```

Si habías configurado valores de API personalizados, copiá esos tres valores desde el backup al .env nuevo. No copies claves o URLs de V16. Las credenciales de ejemplo son exclusivamente locales y públicas; no sirven para una instalación real. No versionar .env o su backup.

En otra terminal:

```powershell
Invoke-RestMethod http://127.0.0.1:3000/health
Invoke-RestMethod http://127.0.0.1:3000/ready
```

Esperado: health 200 status=ok; ready 200 status=ready. Si la base no responde o su historial difiere, ready devuelve 503 status=unavailable; health sigue siendo del proceso HTTP. No existe aún /api/v1 de negocio.

La primera ejecución desde entrega 02 aplica 001_core.sql sin modificar 000_foundation.sql; la segunda muestra applied=[] y alreadyApplied=2. No se ejecutan migraciones automáticamente al arrancar la API.

## Inicializar empresa y titular (una sola vez)

Con las migraciones aplicadas y el entorno local configurado:

```powershell
npm run db:bootstrap
```

El operador ingresa razón social, CUIT, nombre y email del titular y contraseña en una terminal interactiva. Usar datos ficticios en desarrollo. La contraseña se enmascara, se confirma y solo se guarda su hash Argon2id. No usar argumentos, variables de entorno ni archivos para pasarla. Se crean empresa, titular activo y auditoría en una transacción. Una segunda ejecución devuelve ALREADY_INITIALIZED y no vuelve a pedir datos. Si la instalación está inconsistente, detenerse e investigar; no borrar datos ni reintentar a ciegas. La CLI utiliza el rol migrator, reservado al operador de instalación y no a la API.

La readiness HTTP valida el esquema, no significa que exista un titular ni que haya autenticación disponible. No hay login ni endpoints públicos de identidad todavía.

## Pruebas reales

```powershell
docker compose --profile test up -d --wait postgres-test
npm run test:integration
```

Servicio de test aislado: hacienda_test, 127.0.0.1:55433, almacenamiento temporal y credenciales propias. El runner de pruebas exige exactamente esa DB y host/puerto, confirma identidad real antes de borrar/recrear schemas. No apuntar a datos reales. El servicio de desarrollo es hacienda_dev en 127.0.0.1:55432, con volumen persistente.

```powershell
npm run verify:db
docker compose --profile test stop postgres-test
```

verify:db incluye verificación completa + integración real; requiere postgres-test listo. npm run verify solo ejecuta la suite rápida, sin PostgreSQL.

## Inspección / parada

```powershell
docker compose --profile test ps
docker compose exec postgres psql -U hacienda_runtime -d hacienda_dev -P pager=off -c "SELECT version, filename, applied_at FROM ops.schema_migrations ORDER BY version;"
docker compose stop postgres
```

Detener la API con Ctrl+C antes de detener la DB cuando termines. No ejecutar docker compose down -v contra datos que quieras conservar. El volumen de desarrollo persiste al detener/recrear contenedor; el servicio test usa almacenamiento temporal.

Los roles se crean al inicializar un volumen nuevo, no se reconfiguran cambiando .env de un volumen existente. Si cambias credenciales, coordiná ALTER ROLE/provisión y encodificá la contraseña en la URL. Si el arranque falla, primero revisar docker compose logs postgres; no borrar volúmenes para resolver un error.

## Estructura actual

```text
apps/api/
  src/
    core/              # Configuración HTTP, requestId, errores
    app.ts             # Composición Express
    server.ts          # Pool runtime, configuración, inicio y cierre
  tests/
packages/domain/         # Identidad y políticas puras
packages/application/    # Puertos y caso de uso bootstrap
packages/security/       # Adaptador Argon2id
packages/persistence-pg/
  src/                 # Pool, roles/config, tx, migraciones, readiness
  migrations/postgres/ # 000_foundation.sql, 001_core.sql
  tests/               # Unitarias y PG real
infrastructure/postgres/init/01-roles.sql
compose.yaml
docs/{adr,plan,entregas}/
.github/workflows/ci.yml
package.json / package-lock.json
```

Un lockfile raíz, workspaces npm. No instalar por separado dentro de los paquetes. La API importa @hacienda/persistence-pg por su entry point público. Se compila primero ese workspace; dev usa condición development para cargar fuente TS. Application depende del dominio, no de pg ni SQL; los adaptadores implementan sus puertos. El build respeta el orden dominio → aplicación → seguridad → persistencia → API.

## Comandos

| Comando | Propósito |
| --- | --- |
| npm ci | Instalación reproducible |
| npm run dev:api | API en desarrollo, recarga automática |
| npm run db:migrate | Aplicar migraciones pendientes como migrator |
| npm run db:bootstrap | Inicializar una sola vez empresa y titular con entrada interactiva |
| npm run lint / format:check | Calidad de código |
| npm run typecheck | Revisar tipos incluidos tests |
| npm test | Suite rápida, sin DB |
| npm run test:integration | PostgreSQL 17 real aislado |
| npm run verify | Formato, lint, tipos, suite rápida, build |
| npm run verify:db | verify + integración |
| npm run build / start:api | Compilar persistencia y API / ejecutar build |
| npm audit --audit-level=high | Auditoría de dependencias |

CI ejecuta verificación y PG real en Node 22/24; revisa vulnerabilidades altas/críticas.

## Límites vigentes

Existe el esquema de empresa, usuarios y permisos, y el bootstrap CLI. No hay login, invitaciones, sesiones, recuperación, administración de usuarios ni clientes o finanzas aún. Los schemas iniciales no son un modelo comercial y las fixtures no se migran a desarrollo. Money/Decimal, UoW específica de repositorios, idempotencia, locks globales de negocio, TLS, backups y procedimientos de liberación se incorporarán en sus respectivas entregas. El puerto de PostgreSQL se publica solo en loopback. No desplegar esta etapa en internet.

## Documentación

- [ADR 0001](docs/adr/0001-producto-y-arquitectura.md)
- [ADR 0002](docs/adr/0002-base-tecnica.md)
- [ADR 0003: PostgreSQL, migraciones y tx](docs/adr/0003-persistencia-postgres.md)
- [Inventario V16](docs/plan/INVENTARIO-V16.md)
- [Plan incremental](docs/plan/ROADMAP.md)
- [Flujo Git](docs/plan/FLUJO-GIT.md)
- [Entrega 02](docs/entregas/CAMBIOS_02.txt)

- [ADR 0004: identidad e inicialización](docs/adr/0004-core-identidad.md)
- [Entrega 03A](docs/entregas/CAMBIOS_03A.txt)
