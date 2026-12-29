# ADR 0010 — Alcance de recuperación offline (cierre de diseño 03C3B)

Estado: decisión propuesta para revisión del titular, aplicada al alcance de 04A.
Referencias: Especificación definitiva V1.2 pp. 7–10, 35, 39–40, 72 y 83.

La especificación prioriza la edición web conectada con una empresa por instalación y PostgreSQL. La recuperación por administrador local/código autorizado aparece en el contexto de la alternativa Electron + SQLite, aún no implementada. No agregar contraseña maestra, usuario oculto, reset que omita correo verificado, endpoint de soporte ni CLI que se apropie de la titularidad.

03C3B queda como decisión de alcance, no funcionalidad implementada. Sin falso módulo ni migración. Siguiente incremento: 04A (base web). El procedimiento operativo conectado si se pierde acceso al correo del titular queda por definir y aprobar antes de pilotaje.

## Condiciones de recuperación en una futura edición offline

- Operador identificado y autorizado, custodia/revocación de mecanismo de recuperación de un uso, sin secretos maestros en código, licencias o instaladores. Sin prueba válida de autoridad, no recuperar automáticamente.
- Diseñar amenaza física: acceso al archivo/SO no equivale a autorización; permisos, cifrado, backups y procedimiento documentado.
- Empleado no puede recuperar titular ni elevar rol; preservar UUID, titularidad e historial.
- Hash nuevo, consumo de prueba, incremento de revisión, revocación y auditoría atómica bajo SQLite. Probar expiración, replay, concurrencia, rollback y restores.
- Sin servicio remoto universal ni fallback automático PostgreSQL a SQLite. No declarar implementación hasta disponer de adaptador SQLite y pruebas de contrato.

Reabrir ADR si cambia alcance comercial o se requiere un protocolo de emergencia aprobado.
