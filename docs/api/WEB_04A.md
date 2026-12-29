# Transporte web 04A — API existente adaptada al navegador

Base: http://127.0.0.1:5173 (Vite proxy a API en 3000), /api/v1/auth. Solo desarrollo. Activar WEB_SESSION_MODE=local en terminal API; disabled por defecto. Todas las peticiones web: X-Hacienda-Web: 1; mutaciones JSON y Origin http://127.0.0.1:5173 (navegador automático), Sec-Fetch-Site same-origin si presente. Sin CORS.

| Acción | Cuerpo | Resultado |
| --- | --- | --- |
| POST /login | email, password | 200 accessToken, tokenType, sessionExpiresAt, user; cookies; 409 SESSION_ACTIVE con challenge |
| POST /replace-session | challengeToken | 200 sesión web y cookies |
| POST /refresh | objeto vacío | 200 accessToken nuevo, cookie refresh rotada; nunca enviar refreshToken JSON |
| GET /me | Bearer y cookie de vínculo | 200 user |
| POST /logout | objeto vacío + Bearer y vínculo | 204, revocación y limpieza de cookies |

Refresh y vínculo HttpOnly y SameSite Strict; Secure pendiente de HTTPS productivo, expresamente prohibida exposición de esta configuración local. Expiración basada en sesión absoluta. En modo Bearer nativo sin Origin, marker, Sec-Fetch-Site ni cookies de Hacienda, sigue válido JSON de 03B. Endpoints usuarios/seguridad conservan autorización, aunque sus pantallas aún no se incorporaron.

Errores conservan código estable y requestId; 403 ORIGIN_NOT_ALLOWED si transporte no cumple, 401 INVALID_SESSION si cookie/token/vínculo inválido; 429 si límite. Resultado incierto no se reintenta automáticamente. session.ts no persiste tokens; coordina refresh entre pestañas.

No se modifica DB ni es necesario repetir bootstrap. Probar con usuario ficticio existente. No usar claves reales.
