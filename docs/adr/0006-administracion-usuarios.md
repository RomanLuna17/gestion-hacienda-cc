# ADR 0006 — Administración de usuarios e invitación local

- Fecha: 2026-12-28.
- Estado: implementado en 03C1; pendiente de revisión e integración.
- Referencia V1.2 pp. 34–35, 51, 63–64 y 118.

## Decisión

Separar administración/invitación local de cambio de contraseña, recuperación, entrega por correo y transferencia explícita del titular. ADMIN (titular/delegado) y EMPLEADO, sin lector, sin cupos y reactivación inmediata sin 48 h. Un admin delegado mantiene los permisos del rol salvo owner.transfer, y puede administrar a otros no titulares. Prohibir la autoadministración genérica de cuenta: perfil propio, cambio de credenciales y transferencia son casos específicos. Titular protegido en dominio, aplicación/adaptador y base de datos.

### Dominio, aplicación y persistencia

Domain especifica rol, conjunto positivo de permisos asignables sin duplicados, protección de titular/autoedición y transición de reactivación. Application crea UserAdminService y puertos UserAdminRepository, PasswordHasher, TokenMaterial. La persistencia implementa operaciones atómicas; no depende de Express. HTTP valida DTO, Bearer, permiso users.manage y readiness; el adaptador vuelve a verificar sesión/administrador después de tomar locks. GET users paginado (limit 1–100, offset, hasMore); sin límite comercial. Se devuelve únicamente la identidad administrativa necesaria y permisos explícitos positivos del empleado; los ADMIN derivan permisos de rol. No devolver hash o materiales de sesión. No cambiar email en edición genérica: futura operación verificada.

Mutaciones sobre usuarios existentes requieren expectedRevision. Si hay conflicto 409 no se escribe; editar mismos valores es no-op. Edición real (incluso nombre), baja, reactivación y revocación administrativa incrementan revisión, invalidan sesiones bajo el lock compartido de 03B y auditan. Ordenar IDs de actor/objetivo en forma canónica antes de adquirir los mismos locks de auth evita deadlock entre dos administradores y revalida al actor tras espera. Revocación explícita incrementa revisión aunque no exista sesión activa para invalidar logins que verificaron la revisión anterior. El usuario puede iniciar una sesión nueva si sigue activo. Las peticiones comerciales sensibles futuras deben revalidar sesión/permisos dentro de su transacción.

Baja admite INVITED y ACTIVE, revoca invitaciones abiertas y sesiones. Si DISABLED y tiene password_hash, reactivar devuelve ACTIVE de inmediato, conserva hash y exige nuevo login. Si DISABLED sin contraseña, vuelve a INVITED sin restaurar el código anterior; reenviar crea uno nuevo. No eliminar usuarios ni historial.

### Invitaciones

003_user_admin.sql crea core.invitations con hash SHA-256 de token aleatorio de 256 bits (base64url canónico), vigencia 24 h, invited_by, used_at/revoked_at mutuamente excluyentes y un índice único de invitación abierta por usuario. Una expirada queda abierta a nivel histórico hasta reenvío o baja; no se acepta después de expires_at. Invitar registra usuario INVITED sin contraseña, grants, token hash y auditoría juntos. Email normalizado y único con ON CONFLICT, no duplicar identidad. Reenviar solo INVITED, invalida anterior, crea nuevo token, actualiza revisión, audita. Activar consulta preliminar y calcula Argon2id fuera de transacción; bajo lock revalida token, expiración, status INVITED y ausencia de contraseña. Consume y activa atómicamente; un único ganador ante concurrencia. No emitir JWT al activar: el usuario debe hacer login.

Contrato local: entrega LOCAL_MANUAL, solo respuesta de admin autorizado, sin email o SMS. No afirmar verificación de casilla de correo; falta canal remoto y manejo confiable de entrega/outbox. Token, hash, contraseñas y nombres/email no se registran en audit_events; auditoría guarda rol, estado, revisión, permisos, cambios y IDs, actor y requestId. Si el resultado de confirmación es incierto no repetir a ciegas: consultar usuario/revisión, reenviar solo mediante acción explícita. Evitar logs del cuerpo.

### Privilegios de PostgreSQL

003 agrega solo grants de INSERT de usuarios invitable; UPDATE de nombre, rol, estado, hash, revisión y updated_at; INSERT/DELETE de asignaciones; SELECT/INSERT/UPDATE limitado en invitaciones y before_data de auditoría. No editar email o is_owner, borrar usuarios, cambiar catálogo, borrar tokens, cambiar expiración/hash del token ni leer/modificar auditoría. RLS de core.users permite leer filas al rol runtime para autenticar, INSERT únicamente INVITED no titular sin clave, UPDATE únicamente no titular. Migrator es propietario de tabla, conserva bootstrap. PostgreSQL mantiene CHECK y FK de titular único activo. Incluso UPDATE directo de hash/nombre del titular por runtime afecta cero filas. Futuro cambio de clave/transferencia del titular requiere operación SQL acotada y caso de uso de reautenticación; NO relajar RLS de forma genérica. Runtime es un rol de aplicación de confianza limitada, no sustituye autorización API ni revisión de privilegios.

### Transporte y límites

Mantener loopback, modo no producción, Bearer local, rechazo de Origin, DTO estricto y body 8 KiB. 60 operaciones usuarios/minuto por actor; 10 activaciones/minuto/IP; presupuesto de hasta 4 verificaciones/hashes concurrentes compartido con login. No suficientes para exposición pública. HTTP errores estables, INVITATION inválida/vencida/consumida/revocada devuelve mismo 401. No indicar existencia de cuenta en endpoint público.

### Pruebas y límites

Unitarias, API/PG real, preservación de historia 000→003, sesiones vigentes en upgrade, carreras de email/activación/edición, revocación, permisos, auditoría y rollback. Test de 15 empleados más titular y uno adicional comprueba ausencia de cupo, NO es benchmark de carga. Smoke crea empleado ficticio que queda DISABLED por trazabilidad, sin imprimir secretos; si falla revisar último paso.

Pendiente 03C2+: entrega correo, recuperación, cambio de clave, transferencia titular explícita, verificación email, procedimiento de retención/purga e invalidación de tokens de cuenta. Más adelante UI/cookies/CSRF/TLS/limites distribuidos y revisión de seguridad. No apto para producción.
