# ADR 0001 — Producto y arquitectura de la instalación

Estado: aceptado como diseño objetivo según V1.2; no certifica implementación.
Fecha: 2026-12-25
Referencias: V1.2 pp. 7–10, 34–35, 39–48, 59, 80, 134–141.

## Contexto

La aplicación administra cuentas corrientes de una consignataria, no presupuestos ni emisión fiscal. V16 aporta patrones y código seleccionable pero fue diseñado para otro dominio.

## Decisión

- Nuevo repositorio privado y monolito modular TypeScript + React/Vite + Node/Express, npm workspaces con un lockfile raíz.
- Primera edición: web conectada y PostgreSQL 17 privado, una instalación y una empresa. Sin multi-tenant, licencias por asiento, lector ni bloqueo de 48 horas. ADMIN y EMPLEADO, permisos individuales y protección del titular.
- Puertos y adaptadores, vertical slices y módulos con propiedad de escrituras. Separar dominio puro, aplicación, persistencia e interfaces. Composición explícita, repositorios específicos, Unit of Work para operaciones transaccionales.
- Adaptabilidad a SQLite/Electron si se contrata en el futuro; sin fallback automático ni DB por red.
- Dinero exacto: strings, Decimal, Money inmutable, NUMERIC(18,2) para ARS; nunca usar number para importes. Los parámetros y políticas deben aprobarse antes de programar sus reglas definitivas.
- Invariantes financieras e idempotencia probadas en PostgreSQL real; historial de confirmaciones y reversos, recepción explícita y controles independientes de conciliación.
- Sin emisión ARCA, presupuestos ni operaciones fiscales del producto anterior; adjuntos externos e historial.

## Alternativas

Reutilizar V16 completo (rechazado: acoplamiento comercial/multiempresa y reglas incompatibles), microservicios (rechazado: complejidad prematura), SQLite como primera edición (aplazado: no es la prioridad conectada).

## Consecuencias

Extraer por módulo y caso de uso; no crear paquetes vacíos. No mezclar los dos productos ni traer datos/secretos. Crear los ADR específicos cuando se decidan la transacción, esquema, sesión y políticas. Verificar límites de importación al incorporar capas reales. Los gates G1–G6 de p. 141 son obligatorios antes de liberar V1.0.

## Pruebas y estado

En esta entrega solo se registra la decisión. Pruebas específicas se incorporarán y documentarán por slice. Ninguna lógica de dinero ni permisos está validada todavía.
