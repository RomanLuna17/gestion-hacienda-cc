# Contrato API — transferencia de titular

Base local: `/api/v1/auth/owner-transfer`. Bearer de sesión activa en todas las rutas. JSON estricto en POST; no Origin. Sin códigos por correo ni permisos confiados al cliente. Contraseña actual se recibe solo en request/accept, no se persiste ni se registra. Comparte límites IP/usuario y concurrencia de Argon2 con password.

| Método y ruta | Cuerpo | Éxito |
| --- | --- | --- |
| GET /pending | — | 200 { transfers: [...] } |
| POST /request | { targetUserId, currentPassword } | 201 { id } |
| POST /accept | { transferId, currentPassword } | 204 |
| POST /cancel | { transferId } | 204 |

Cada elemento de transfers tiene id, sourceUserId, sourceName, targetUserId, targetName, expiresAt (UTC ISO). Solo solicitudes vigentes del propietario de esa sesión, como emisor o destinatario. No devuelve hashes, sesión original ni revisiones. UUID no es un secreto ni autoriza el consumo.

401 INVALID_SESSION / INVALID_CREDENTIALS; 403 FORBIDDEN para rol/titular no autorizado; 409 TRANSFER_NOT_AVAILABLE para conflicto, destinatario no elegible, solicitud inexistente/ajena/cancelada/expirada/obsoleta; 400 INVALID_INPUT para JSON/UUID inválido; 429 RATE_LIMITED. Fallos inesperados 500 o indisponibilidad 503 según middleware común. No repetir escrituras a ciegas si hubo fallo de transporte.

Tras 204 de aceptación, ambos usuarios deben volver a iniciar sesión. El anterior conserva ADMIN, el nuevo obtiene owner.transfer. El titular puede cancelar o designar otro ADMIN; el receptor puede rechazar con /cancel. El smoke utiliza solamente hacienda_test, no la instalación de desarrollo.
