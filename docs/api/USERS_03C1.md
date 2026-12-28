# API local de usuarios 03C1

Base /api/v1, solo loopback. Endpoints /users requieren Bearer de ADMIN y sesión vigente, permiso users.manage, comprobado nuevamente en transacción. Content-Type application/json para POST/PATCH; no Origin, no CORS, no cookies. Los datos de esta etapa son ficticios.

| Método y ruta | Cuerpo / consulta | Resultado |
| --- | --- | --- |
| GET /users | ?limit=50&offset=0, limit 1–100 | 200 {users,limit,offset,hasMore} |
| POST /users/invite | {name,email,role,permissions} | 201 {user,activationToken,expiresAt,delivery:"LOCAL_MANUAL"} |
| PATCH /users/:id | {expectedRevision,name,role,permissions} | 200 {user} |
| POST /users/:id/resend | {expectedRevision} | 200 {user,activationToken,expiresAt,delivery:"LOCAL_MANUAL"} |
| POST /users/:id/disable | {expectedRevision} | 200 {user} |
| POST /users/:id/enable | {expectedRevision} | 200 {user} |
| POST /users/:id/revoke-sessions | {expectedRevision} | 200 {user} |
| POST /auth/activate | {activationToken,password}, sin Bearer | 204, luego login habitual |

user contiene id, name, email, role, isOwner, status, revision, permissions, hasActiveSession. permissions del listado son grants positivos explícitos; para ADMIN lista vacía (permisos se derivan del rol y titularidad). El /auth/me sigue devolviendo permisos efectivos. role ADMIN o EMPLEADO. Para ADMIN enviar permissions: []; para EMPLEADO enviar códigos asignables únicos del catálogo de domain, por ejemplo ["clients.read","payments.confirm"]. No admitir roles adicionales ni isOwner en entrada. PATCH es reemplazo conjunto de nombre/rol/grants, no modifica email. expectedRevision es la revisión que el cliente leyó, necesaria también para acciones independientes.

Si se modifica el usuario, se incrementa revision. En caso de 409 REVISION_CONFLICT recargar la lista y revisar antes de reintentar. Edición idéntica no cambia revisión. ADMIN puede modificar otros usuarios no titulares. No se permite modificar titular ni la propia cuenta desde estas rutas. Baja permite INVITED y ACTIVE, reactivación es inmediata, sin restaurar invitaciones ni sesiones anteriores.

El token de invitación es secreto de 24 h. En 03C1 solo entrega manual local; no verificar email ni mostrar código en logs. Reenviar invalida anterior; activar consume una vez y define contraseña (12–128 caracteres). Si se desactiva invitado sin clave, enable devuelve INVITED y necesita resend. No se elimina historial. Tras activar iniciar sesión con correo y contraseña. El endpoint público responde 401 INVALID_INVITATION tanto si el token es inexistente, expirado, revocado o consumido. No enviar token por query.

Errores comunes: 400 INVALID_INPUT; 401 INVALID_SESSION/INVALID_INVITATION; 403 FORBIDDEN/PROTECTED_ACCOUNT/SELF_MANAGEMENT_FORBIDDEN/ORIGIN_NOT_ALLOWED; 404 USER_NOT_FOUND; 409 EMAIL_IN_USE/REVISION_CONFLICT/INVALID_USER_STATE; 429 RATE_LIMITED; 503 SERVICE_UNAVAILABLE. Cuerpo {error:{code,requestId}}. Adicionalmente se mantienen 413, 415 y 500 de 03B. No se incluye información sensible.

Para probar el circuito:
1. iniciar API local (npm run dev:api).
2. en otra terminal npm run users:smoke.
3. escribir PRUEBA, email y contraseña del titular ficticio.
4. leer USERS_SMOKE_OK. La prueba queda registrada y deja un empleado ficticio deshabilitado. Si se aborta revisar cuenta creada, no borrar ni compartir token. No ejecutar contra datos reales.
