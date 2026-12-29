# Gestión Hacienda — Cuentas Corrientes

Nuevo producto para una única consignataria, según especificación definitiva V1.2 (25/12/2026). Edición conectada prioritaria.

**Estado: primer acceso web local (entrega 04A). No apta para producción.**

## Requisitos

- Node.js 24 recomendado, o Node 22 desde 22.13; npm >= 10; Git.
- Docker Desktop en Windows (contenedores Linux) y Docker Compose v2.
- Ejecutar comandos en PowerShell desde raíz. La V16 y su DB quedan intactas.

## Arranque local

Si ya tenés el `.env` de 03A, **conservarlo**. No modificar las credenciales de PostgreSQL ni borrar el volumen. Si es una instalación local nueva, copiar `.env.example` a `.env` antes de generar un secreto.

Generar una clave local aleatoria de 32 bytes si falta JWT_SECRET (no imprimirla ni versionarla):

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
if (-not (Select-String -Path .env -Pattern '^JWT_SECRET=[0-9a-fA-F]{64}$' -Quiet)) {
    $secret = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
    $lines = Get-Content .env -Encoding UTF8 | Where-Object { $_ -notmatch '^JWT_SECRET=' }
    [System.IO.File]::WriteAllLines((Join-Path (Get-Location).Path ".env"), [string[]](@($lines) + "JWT_SECRET=$secret"), [System.Text.UTF8Encoding]::new($false))
    Remove-Variable secret, lines
}
npm ci
docker compose up -d --wait postgres
npm run db:migrate
npm run db:migrate
npm run verify
npm run dev:api
```

Solo credenciales de ejemplo de desarrollo, locales y públicas; no reutilizar en una instalación real. No copiar claves o URLs de V16. No versionar .env o respaldos. El secreto no tiene valor por defecto; conservarlo entre arranques. La API de esta etapa se limita a loopback y no admite NODE_ENV=production.

En otra terminal:

```powershell
Invoke-RestMethod http://127.0.0.1:3000/health
Invoke-RestMethod http://127.0.0.1:3000/ready
```

Esperado: health 200 status=ok; ready 200 status=ready. Si la base no responde o su historial difiere, ready devuelve 503 status=unavailable; también se rechazan las rutas auth con 503. La migración desde 03C2B aplica 006_owner_transfer.sql y la segunda muestra applied=[] y alreadyApplied=7. No se ejecutan migraciones automáticamente al arrancar la API.

## Inicializar empresa y titular (una sola vez)

Con las migraciones aplicadas y el entorno local configurado:

```powershell
npm run db:bootstrap
```

El operador ingresa razón social, CUIT, nombre y email del titular y contraseña en una terminal interactiva. Usar datos ficticios en desarrollo. La contraseña se enmascara, se confirma y solo se guarda su hash Argon2id. No usar argumentos, variables de entorno ni archivos para pasarla. Se crean empresa, titular activo y auditoría en una transacción. Una segunda ejecución devuelve ALREADY_INITIALIZED y no vuelve a pedir datos. Si la instalación está inconsistente, detenerse e investigar; no borrar datos ni reintentar a ciegas. La CLI utiliza el rol migrator, reservado al operador de instalación y no a la API.

La readiness HTTP valida el esquema; no significa que exista un titular. Si ya inicializaste en 03A, no repetir bootstrap. Si venís de 03B, conservar .env y JWT_SECRET.

## Probar autenticación

Con API levantada y cuenta FICTICIA ya creada, abrir otra terminal:

```powershell
npm run auth:smoke
```

Ingresar PRUEBA cuando se solicite confirmación, el email y la contraseña de prueba. Usa los endpoints HTTP de loopback, no imprime tokens y confirma la sustitución si ya existía otra sesión. Verifica 7 pasos: login, me, aviso de sesión activa, reemplazo, refresh, reuso y logout. Deja registros de auditoría de desarrollo. Esperar 60 segundos entre repeticiones para no activar el límite.

Contrato: [API de autenticación 03B](docs/api/AUTH_03B.md). No es todavía un contrato de navegador: no se admiten Origin, cookies ni CORS. En la etapa web se construirá el adaptador de cookies/CSRF y TLS. No guardar tokens en localStorage ni archivos.

## Probar administración de usuarios

Con API local levantada y titular FICTICIO ya creado, abrir otra terminal:

```powershell
npm run users:smoke
```

Ingresar PRUEBA, correo y contraseña del titular de desarrollo. Este recorrido crea un empleado ficticio con email aleatorio, reenvía invitación, activa, prueba permiso y revocación, baja/reactivación inmediata y deja el empleado deshabilitado y titular desconectado. No imprime contraseñas ni tokens. Quedan la cuenta de prueba y su auditoría; si falla, revisar último paso correcto, no borrar datos ni reintentar a ciegas. Esperar 60 s entre repeticiones. No ejecutar sobre datos de una consignataria real.

Contrato: [Administración 03C1](docs/api/USERS_03C1.md). Invitación exclusivamente local manual con token de un uso, no verifica una casilla de correo. Sin cupos ni espera 48 h. Revisiones optimistas obligatorias; cambios revocan sesión; protección del titular también mediante RLS. Falta correo, recuperación y cambios de clave en la siguiente etapa.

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
    auth/              # Rutas, middleware, rate limit
    users/             # Administración de usuarios
    cli/               # Bootstrap y smoke interactivos
    app.ts             # Composición Express
    server.ts          # Pool runtime, configuración, inicio y cierre
  tests/
packages/domain/         # Identidad y políticas puras
packages/application/    # Puertos y casos de uso de identidad/auth/usuarios
packages/security/       # Argon2id, JWT y tokens opacos
packages/persistence-pg/
  src/                 # Pool, roles/config, tx, migraciones, readiness
  migrations/postgres/ # 000, 001, 002, 003_user_admin.sql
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
| npm run auth:smoke | Verificar circuito de autenticación con cuenta ficticia |
| npm run users:smoke | Verificar administración con titular ficticio; deja un empleado deshabilitado |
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

Existen identidad base, bootstrap, autenticación local y administración de usuarios con invitación/activación local. Faltan invitaciones por correo, recuperación, cambios de contraseña, transferencia de titular, además de UI, clientes y finanzas. MFA, retención de sesiones, límites distribuidos y cookie/CSRF/TLS se incorporarán antes de habilitar un despliegue. Los schemas iniciales no son un modelo comercial y las fixtures no se migran a desarrollo. Money/Decimal, UoW específica de repositorios, idempotencia, locks globales de negocio, TLS, backups y procedimientos de liberación se incorporarán en sus respectivas entregas. El puerto de PostgreSQL se publica solo en loopback. No desplegar esta etapa en internet.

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

- [ADR 0005: autenticación y sesiones](docs/adr/0005-autenticacion-sesiones.md)
- [Entrega 03B](docs/entregas/CAMBIOS_03B.txt)

- [ADR 0006: administración e invitación local](docs/adr/0006-administracion-usuarios.md)
- [Entrega 03C1](docs/entregas/CAMBIOS_03C1.txt)

### Seguridad de cuentas (03C2A)

Cambio de contraseña propia: `PATCH /api/v1/auth/password`, revocación de todas las sesiones de la cuenta y auditoría atómica. Prueba local interactiva: `npm run password:smoke`. Ver [contrato API](docs/api/ACCOUNTS_03C2A.md) y [ADR 0007](docs/adr/0007-cambio-contrasena.md). Recuperación/email se incorporó en 03C2B.

### Recuperación de cuentas y correo (03C2B)

Ver [contrato API](docs/api/RECOVERY_03C2B.md) y [ADR 0008](docs/adr/0008-recuperacion-correo.md). Correo deshabilitado por defecto. En desarrollo local, `docker compose --profile mail up -d mailpit` y `MAIL_MODE=mailpit`, UI en http://127.0.0.1:8026. Prueba interactiva `npm run recovery:smoke`. No enviar correos reales ni usar datos de desarrollo en producción.

### Transferencia explícita de titular (03C3A)

Titular solicita a otro ADMIN activo; el destinatario acepta con su propia contraseña. Vinculación a sesión original y revisiones, caducidad de 15 minutos, ambas sesiones revocadas y auditoría en una transacción. Ver [contrato API](docs/api/OWNERSHIP_03C3A.md) y [ADR 0009](docs/adr/0009-transferencia-titular.md). Ejecutar `npm run owner:smoke` únicamente contra el servicio de test `hacienda_test`; no modifica el titular de desarrollo.

## Base web 04A — solo desarrollo local

Con el PostgreSQL de desarrollo migrado e identidad ficticia inicializada, detener API anterior. En PowerShell, habilitar WEB_SESSION_MODE=local en terminal API y ejecutar npm run dev:api. En otra terminal desde raíz, npm run dev:web. Abrir http://127.0.0.1:5173, no localhost; API en 3000 y proxy local Vite. No publicar ni usar en LAN/producción. Ver [ADR 0010](docs/adr/0010-alcance-recuperacion-offline.md), [ADR 0011](docs/adr/0011-base-web-transporte.md), [contrato web](docs/api/WEB_04A.md) y [entrega](docs/entregas/CAMBIOS_04A.txt).

El smoke npm run web:smoke solo usa hacienda_test. No es prueba visual: verificar login, recarga, pestaña y logout en navegador. Sin nuevas migraciones.
