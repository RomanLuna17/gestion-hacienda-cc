# API de recuperación e invitación por correo — 03C2B

Prefijo `/api/v1`. Contrato de desarrollo local; JSON estricto y no Origin. No almacenar códigos en logs ni localStorage.

| Método y ruta | Auth | Body | Éxito |
| --- | --- | --- | --- |
| GET /auth/email-verification | Bearer | — | 200 {emailVerified, mailEnabled} |
| POST /auth/email-verification/request | Bearer | {currentPassword} | 202 {status:"accepted"} |
| POST /auth/email-verification | Bearer | {token} | 204 |
| POST /auth/forgot | Público | {email} | 202 {status:"accepted"} |
| POST /auth/reset | Público | {token,newPassword} | 204, volver a iniciar sesión |
| POST /users/invite | Admin | {email,name,role,permissions,delivery?} | 201 |
| POST /users/:id/resend | Admin | {expectedRevision,delivery?} | 200 |
| POST /auth/activate | Público | {activationToken,password} | 204 |

Invitar/reenvío: delivery omitido o LOCAL_MANUAL preserva contrato anterior; delivery EMAIL requiere Mailpit habilitado. La respuesta EMAIL incluye user, expiresAt, delivery:"EMAIL", mailStatus:"ACCEPTED" o "NOT_CONFIRMED". No incluye activationToken. Si NOT_CONFIRMED, escritura **ya confirmada**, solicitar reenvío EMAIL con la revisión vigente; no repetir invite. Reenvío manual de cuenta con invitación EMAIL histórica se rechaza (409).

Confirmar correo: el código se manda al email persistido, no a un email del body. Solo el usuario autenticado puede confirmar su propio código. Si ya está verificado, request es idempotente y no envía otro código. Si falla SMTP, error 503 MAIL_NOT_CONFIRMED; nuevo request reemplaza el anterior. Cuentas heredadas no verificadas hasta probar el buzón. Correo de activación EMAIL verifica al consumir invitación. Los códigos de recuperación y verificación duran 20 min y se revocan al solicitar uno nuevo del mismo propósito o cambiar revisión/estado.

Forgot: 202 uniforme no garantiza existencia, elegibilidad, token ni entrega; nunca contiene el código. Límite 3 solicitudes/15 min por dirección (respuesta igualmente 202, sin mail) y 20/min por IP (429). Solicitud aceptada puede no generar correo, incluso si envío no está confirmado. En reset, 204 implica COMMIT y revocación de credenciales previas, no confirmación SMTP del aviso.

Errores: 400 INVALID_INPUT/INVALID_PASSWORD_INPUT, 401 INVALID_SESSION/INVALID_CREDENTIALS/INVALID_ACCOUNT_TOKEN/INVALID_INVITATION, 403 ORIGIN_NOT_ALLOWED, 409 INVALID_USER_STATE/REVISION_CONFLICT, 415 UNSUPPORTED_MEDIA_TYPE, 429 RATE_LIMITED, 503 MAIL_DISABLED/MAIL_NOT_CONFIRMED/SERVICE_UNAVAILABLE. No reintentar una escritura con resultado incierto de forma automática.
