# API de autenticación 03B (local)

Base: http://127.0.0.1:3000/api/v1/auth (o API_PORT local).
Usar exclusivamente un usuario ficticio. No copiar contraseñas/tokens al historial o logs.
Post: Content-Type: application/json. Body estrictamente los campos indicados.
Sin cookies, CORS ni Origin en 03B. No habilitado para producción.

| Método y ruta | Entrada | Éxito |
| --- | --- | --- |
| POST /login | {email,password} | 200 tokens y user, o 409 SESSION_ACTIVE + challengeToken y expiresAt |
| POST /replace-session | {challengeToken} | 200 tokens y user |
| POST /refresh | {refreshToken} | 200 nuevos tokens y user |
| GET /me | Authorization: Bearer accessToken | 200 {user} |
| POST /logout | Authorization: Bearer accessToken; JSON {} | 204 |

La respuesta 200 de login, replace y refresh contiene accessToken, refreshToken, tokenType=Bearer, sessionExpiresAt ISO y user (id, name, email, role, isOwner, permissions[]). No contiene hash ni contraseña. Access token tiene exp máximo 15 min; sessionExpiresAt es el vencimiento absoluto de la familia, no del JWT.

409: error {code:SESSION_ACTIVE,requestId}, challengeToken, expiresAt ISO. Se envía challenge solo tras confirmar al usuario. Cancelar no requiere llamada HTTP; expira en dos minutos. No registrar challenge. Un segundo login no cierra sesión.

Errores: 400 INVALID_INPUT, 401 INVALID_CREDENTIALS/INVALID_SESSION/INVALID_CHALLENGE, 403 FORBIDDEN/ORIGIN_NOT_ALLOWED, 409 SESSION_ACTIVE, 413 PAYLOAD_TOO_LARGE, 415 UNSUPPORTED_MEDIA_TYPE, 429 RATE_LIMITED (Retry-After), 503 SERVICE_UNAVAILABLE, 500 INTERNAL_ERROR. Cuerpo común {error:{code,requestId}} salvo challenge. Respuestas no-cache (Cache-Control: no-store).

Refresh rota; consumir un valor ya rotado revoca la familia activa. La UI debe coordinar una única operación concurrente y no reutilizar refresh tras timeout ambiguo. Nunca persistir tokens en localStorage. El adaptador del navegador, CSRF y TLS se incorporarán antes de abrir acceso externo.

Para recorrer el flujo sin manipular secretos manualmente, usar npm run auth:smoke desde segunda terminal con API local y usuario ficticio ya inicializado. La prueba genera registros de auditoría y reemplaza/revoca las sesiones de dicho usuario. No correr en producción.
