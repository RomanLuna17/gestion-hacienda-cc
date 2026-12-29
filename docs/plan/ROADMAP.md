# Hoja de ruta incremental

Referencia: V1.2 pp. 41–48, 62, 74, 76–83, 134–141.
El orden de ramas es una propuesta de implementación; cada entrega requiere aprobación del propietario antes de pasar a la siguiente. Las ramas se crean desde develop actualizado.

| Entrega | Rama sugerida | Resultado verificable |
| --- | --- | --- |
| 00 | main (bootstrap) | Repositorio privado, documentos de alcance, fuentes identificadas y flujo Git. No es producción. |
| 01 | feature/base-tecnica | Workspace npm reproducible; API Express mínima compilable, config, health, errores, lint, pruebas y CI. |
| 02 | feature/persistencia-postgres | PostgreSQL 17 de desarrollo y pruebas aisladas, pool, migraciones con lock/checksum, roles y transacciones; pruebas reales. Sin importar esquema V16. |
| 03A | feature/core-identidad | Empresa única, titular, usuarios, catálogo de permisos, auditoría inicial y bootstrap CLI atómico. |
| 03B | feature/autenticacion | Login, JWT, refresh rotativo, sesión única con challenge, revocación y pruebas HTTP/PG. API local. |
| 03C1 | feature/administracion-usuarios | Listado, roles/permisos, invitación/activación local, reenvío, baja/reactivación inmediata, revocación y auditoría. |
| 03C2A | feature/seguridad-cuentas | Cambio de contraseña propia con reautenticación, revocación de credenciales y auditoría atómicas, titular protegido. |
| 03C2B | feature/recuperacion-cuentas | Verificación de correo, recuperación de un uso, invitaciones correo y Mailpit local. |
| 03C3A | feature/transferencia-titular | Transferencia bilateral explícita entre administradores activos, reautenticación, revocación atómica y auditoría. |
| 03C3B | decisión ADR 0010 | Recuperación local/offline diferida a Electron + SQLite; protocolo de emergencia de edición conectada por aprobar antes de piloto. Sin bypass. |
| 04A | feature/base-web | React/Vite, login y reemplazo, transporte web local, vista de sesión, logout y pruebas. |
| 04B | feature/web-cuentas | Activación, recuperación, cambio de contraseña, administración de usuarios y navegación de Core. |
| 05 | feature/core-clientes | Primer slice de negocio reutilizable de V16: terceros, CRUD, búsqueda, archivado, detalle y pruebas de permisos. Contrato independiente de negocios. |
| 06 | feature/core-bancos | Cuentas bancarias e instrucciones, autorización y auditoría. |
| 07 | feature/money-decimal | Contrato monetario exacto, monedas, escala, rangos y políticas explícitas. Pruebas M-01 a M-05 y M-07; los casos de negocio necesitan políticas aprobadas. Antes de cualquier documento con cálculos monetarios. |
| 08–09 | feature/negocios y feature/documentos | Expediente/participantes, archivos privados, LSP 183/180 y genéricos, revisión y snapshots. Dividir por hitos comprobables. |
| 10–12 | feature/obligaciones, feature/movimientos, feature/instrumentos | Cuotas, efectos, imputaciones, UoW/idempotencia/locks, pendientes, pagos directos, reversos y cheques. Implementar Money y pruebas transaccionales antes de pantallas financieras. |
| 13–14 | feature/agenda-mora, feature/reportes | Agenda, acuerdos, mora, cortes, estadísticas y exportaciones; conciliación independiente. |
| 15+ | feature/operacion, release/1.0.0 | Worker SMTP, backup/restore, monitor privado, despliegue, carga 15+1, UAT, pilotaje. Gate G1–G6 requerido y sin diferencias inexplicadas. |

El plan puede subdividirse por API/UI/pruebas cuando sea más revisable; no crear ramas por cada archivo, ni cambios de muchos módulos sin necesidad. No es un cronograma ni cotización.

## Relevamiento pendiente (fase 0 del PDF)

La edición web conectada se toma como prioridad del diseño, no como contrato comercial firmado. Obtener 2–3 negocios reales anonimizados y validar reglas de mandantes, repartos, recepción, vínculos, redondeo, fechas, mora, instrumentos, permisos y parámetros operativos conforme p. 83. Esto no impide construir el entorno o Core; sí impide decidir reglas económicas no aprobadas y liberar finanzas.

## Reutilización profesional

Cada módulo dispondrá de contratos/puertos públicos y pruebas, sin imports hacia lógica comercial de otros módulos. Un commit identifica una etapa y permite revisar/extractar cambios, no es por sí solo una biblioteca reutilizable. Cuando un módulo esté probado y sus dependencias sean claras, evaluar extraer paquete independiente o plantilla privada.
