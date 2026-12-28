# API de cuentas — 03C2A

## PATCH /api/v1/auth/password

Header: Authorization: Bearer (access token vigente). Content-Type: application/json. Local, sin Origin.

Body estricto (ejemplo ficticio):

```json
{
  "currentPassword": "Clave anterior de ejemplo!",
  "newPassword": "Clave nueva de ejemplo!"
}
```

No acepta userId, email, rol, permisos ni revision desde el cliente.

| HTTP | Resultado |
| --- | --- |
| 204 | Transacción confirmada; no hay body. Borrar credenciales locales e ingresar de nuevo. |
| 400 | INVALID_INPUT (estructura) o INVALID_PASSWORD_INPUT (política/igual a actual). |
| 401 | INVALID_SESSION (incluye carrera por revocación) o INVALID_CREDENTIALS (clave actual incorrecta). |
| 403 | ORIGIN_NOT_ALLOWED. |
| 415 | UNSUPPORTED_MEDIA_TYPE. |
| 429 | RATE_LIMITED; respetar Retry-After. |
| 503 | SERVICE_UNAVAILABLE; si hubo escritura incierta no repetir automáticamente. Comprobar credenciales con login. |

No existe una ruta administrativa para establecer la clave de otro usuario. El usuario DISABLED/INVITED no puede acceder.

La sesión del usuario, incluidos refresh y challenges pendientes, se invalida inmediatamente después de la confirmación. El resto de las cuentas conserva sus sesiones. No hay notificación por correo todavía.
