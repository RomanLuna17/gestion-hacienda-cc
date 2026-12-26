# Gestión Hacienda — Cuentas Corrientes

Nuevo producto para una única consignataria, según especificación definitiva V1.2 (25/12/2026). Edición conectada prioritaria. **Estado: base técnica de desarrollo; no apta para producción.**

## Requisitos

- Node.js 24 recomendado, o 22 desde 22.13; npm >= 10; Git.
- Windows PowerShell (o terminal equivalente).
- Ejecutar comandos desde la raíz del repositorio. No se requiere Docker en la entrega 01.

```powershell
npm ci
npm run verify
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm run dev:api
```

En una segunda terminal:

```powershell
Invoke-RestMethod http://127.0.0.1:3000/health
```

Respuesta: `{"status":"ok"}`. Health solo verifica el proceso HTTP. `/ready` todavía no existe; se implementará con persistencia. No hay usuarios, clientes, base de datos ni operaciones comerciales.

```powershell
npm run build
npm run start:api
```

Detener el servidor de desarrollo antes de arrancar el compilado para evitar conflicto de puerto. Si el puerto está ocupado, editar el .env local y utilizar el nuevo puerto. El host predeterminado es loopback.

## Estructura actual

```text
apps/api/
  src/
    core/
      config.ts
      http.ts
    app.ts
    server.ts
  tests/
  package.json
  tsconfig.json
  tsconfig.build.json
docs/
  adr/
  plan/
  entregas/
.github/workflows/ci.yml
package.json
package-lock.json
tsconfig.base.json
eslint.config.mjs
vitest.config.ts
```

El monorepo acepta futuros paquetes en packages/*, pero no crea paquetes/carpetas vacíos por anticipación. NodeNext y strict habilitados. La API es un workspace; los futuros módulos entrarán por funcionalidad y tendrán sus propios contratos.

## Comandos

| Comando | Finalidad |
| --- | --- |
| npm ci | Instalar exclusivamente lo resuelto en el lockfile |
| npm run dev:api | Servidor TypeScript con recarga |
| npm run typecheck | Revisar TS incluido tests |
| npm run lint | Revisar reglas de código |
| npm run format / format:check | Formatear / verificar formato |
| npm test | Ejecutar tests Vitest (incluye HTTP con Supertest) |
| npm run test:watch | Tests en modo observación |
| npm run build | Emitir API a apps/api/dist |
| npm run verify | Formato, lint, typecheck, tests y build |

CI revisa formato, lint, tipos, tests, build y vulnerabilidades altas/críticas reportadas por npm audit.

No ejecutar npm install dentro de apps/api para generar otro lockfile. No subir .env ni node_modules.

## Documentación

- [Decisión de producto y arquitectura](docs/adr/0001-producto-y-arquitectura.md)
- [ADR base técnica](docs/adr/0002-base-tecnica.md)
- [Inventario V16](docs/plan/INVENTARIO-V16.md)
- [Plan de desarrollo](docs/plan/ROADMAP.md)
- [Flujo Git](docs/plan/FLUJO-GIT.md)
- [Entrega 01](docs/entregas/CAMBIOS_01.txt)
