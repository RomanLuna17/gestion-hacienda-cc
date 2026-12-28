# ADR 0004 — Identidad base y bootstrap de instalación

- Estado: implementado en 03A, pendiente de revisión e integración.
- Referencia: especificación definitiva V1.2, pp. 34–38, 41–51, 57, 63, 67.
- Fecha: 2026-12-27.

## Contexto

Una instalación corresponde a una empresa, no a un SaaS multi-tenant. El titular es ADMIN activo e indelegable por operaciones comunes; los demás usuarios son ADMIN o EMPLEADO. No se implementa LECTOR ni un límite comercial de usuarios. Las futuras operaciones privilegiadas requieren identidad, autorización y auditoría.

## Decisión

- Domain: validaciones de nombre, CUIT (módulo 11, no verificación registral), email ASCII normalizado en minúsculas, contraseña no normalizada, catálogo y política de permisos con denegación por defecto.
- Application: bootstrapInstallation recibe puertos BootstrapRepository y PasswordHasher e identificador inyectado; no conoce PostgreSQL ni Argon2. Su operación de escritura es indivisible.
- Security: adaptador Argon2id nativo, v19, 64 MiB, tres pasadas, paralelismo uno, sal aleatoria y digest de 32 bytes. Verificación acepta el perfil PHC actual; futuras migraciones de hashes requieren ampliar perfiles de forma explícita. Longitud de contraseña 12–128 puntos de código, sin controles C0/DEL ni solo espacios. Medir coste y limitar intentos antes de publicar login.
- Persistence: migración 001_core.sql independiente de 000_foundation.sql; core.empresa singleton, core.users, core.permissions, core.user_permissions y ops.audit_events. Roles y estados están acotados; email único; titular activo ADMIN; unicidad parcial y FK compuesta diferida protegen titular vinculado a empresa. No exponemos todavía operación de transferencia. La DB aplica forma básica de CUIT/email/hash; la validación completa pertenece al dominio/adaptador.
- CLI: el operador trabaja en TTY, con credenciales migrator locales, sin argumentos ni almacenamiento de contraseña en claro. Comprueba destino de URLs, rol e historia exacta. Toma el mismo advisory lock de migraciones para consultar/crear; no lo conserva durante la entrada ni el hash. Revalida el estado en la escritura, inserta titular, empresa y auditoría juntos, confirma o revierte todo.
- Runtime: lectura selectiva de identidad sin password_hash, sin escritura de identidad ni acceso a auditoría en esta etapa. Los permisos adicionales se habilitarán únicamente cuando existan casos de uso autorizados. Un migrator es un operador privilegiado, no una barrera de seguridad frente al administrador de DB.
- Observabilidad: evento installation.bootstrap guarda solo IDs, rol y estado. La salida CLI no contiene contraseña, hash ni URLs. Una confirmación incierta se investiga consultando persistencia antes de repetir; no se reintenta automáticamente.
- Conservación: siguiente migración se agrega, nunca se edita una ya aplicada. No borrar volúmenes para ejecutar bootstrap. La prueba destructiva comprueba hacienda_test, loopback, roles y PG17 antes de modificar schemas.

## Alternativas

Crear un usuario por defecto con contraseña conocida, inicializar al arrancar HTTP, exponer un endpoint sin autenticación o usar el rol runtime para DDL/bootstrap: descartadas. También se descarta pasar contraseña por argv para evitar exposición en historial y procesos.

## Consecuencias y límites

La aplicación todavía no autentica ni autoriza requests de negocio. El catálogo de permisos es inicial y se especializará en cada slice; las asignaciones solo tendrán efecto al implementar el servicio autorizado. La protección de titular enlazado no reemplaza el futuro caso de uso de transferencia explícita. No se implementan invitaciones, reactivación tras 48 horas, recuperación, sesiones, auditoría de administración, permisos por objeto, rate limiting ni políticas de acceso en endpoints. Readiness sigue significando esquema correcto. No publicar en internet.

Pruebas de dominio, aplicación y adaptador criptográfico; pruebas PG reales de concurrencia, rollback, esquema/privilegios, catálogo, upgrade 000→001 y rechazo de instalaciones parciales.
