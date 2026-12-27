# ADR 0002 — Base técnica del monorepo

Estado: implementado en feature/base-tecnica, pendiente de aceptación local.
Fecha: 2026-12-25
Referencia: V1.2 pp. 39, 41–48, 63, 67, 74 y 79.

## Contexto

La V16 tiene package.json y lockfiles separados y configuración específica Electron y API. El nuevo producto necesita un arranque único reproducible y una base verificable antes de extraer casos de uso.

## Decisión

- npm workspaces, un lockfile en raíz, instalaciones desde raíz. El paquete @hacienda/api es el único workspace inicial.
- Node 24 recomendado y Node 22.13+ compatible como objetivo; ESM + TypeScript 5.9 strict, resolución NodeNext y build sin tests.
- Express, Helmet y Zod de la línea actual compatible con el stack; no copiar versiones con vulnerabilidades detectadas. Zod 4 en lugar de 3 de V16: verificar adaptación de esquemas al extraer.
- Vitest y Vite declarados en el package.json raíz (evitar el conflicto de resolución visto en CI de V16); Supertest en API. ESLint, Prettier y GitHub Actions con Node 22/24.
- Separar createApp (composición e inyección del logger) y server (entorno, socket y cierre). Contexto por petición, error estable con requestId y logs sin datos de petición. Configuración validada sin imprimir valores.
- GET /health significa liveness exclusiva del proceso. Readiness real será parte de persistencia, no se simula. Sin CORS, autenticación, API pública de negocio ni exposición de datos.

## Alternativas

Importar directamente toda la V16: rechazado. Crear todas las apps y paquetes antes de tener funcionalidad: rechazado por p. 41. Incorporar DB y autenticación en un solo commit de bootstrap: aplazado para separar pruebas y facilitar revisión.

## Consecuencias y pruebas

El primer artefacto es un backend mínimo; no hay UI ni permisos ni acceso a datos. No constituye una entrega productiva. No abrir puerto a internet. Los tests de configuración y HTTP verifican los elementos presentes; PG, permisos, CSRF, límites de cuerpo, rate limit de auth, OpenAPI, capas de dominio y arquitectura se añaden junto a los flujos reales. CI configurado, ejecución remota pendiente hasta push.
