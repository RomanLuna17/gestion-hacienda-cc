# ADR 0005 — Autenticación, sesión única y rotación de tokens

- Estado: implementado en 03B, pendiente de revisión y merge.
- Fecha: 2026-12-28.
- Referencias: especificación V1.2 pp. 35 (flujos), 49–51 (modelo), contrato API, seguridad y p. 87 (reemplazo confirmado).

## Decisión

Se mantiene dominio puro y se incorpora un slice de aplicación independiente de HTTP, PostgreSQL y criptografía. AuthRepository define operaciones atómicas; AccessTokenCodec, TokenMaterial y PasswordHasher son puertos. PostgreSQL concreta persistencia; security concreta Argon2id, JOSE y material aleatorio; Express compone las rutas y middleware.

En login se normaliza email y se verifica Argon2id fuera de la transacción para no retener locks/conexiones durante hashing. Usuario inexistente, invitado o deshabilitado usa hash dummy aleatorio de la misma política; no informa existencia ni estado. Contraseña no se registra. Se verifica nuevamente el estado, revisión y hash dentro de la escritura. No se emite JWT/refresh hasta que la transacción haya confirmado.

002_auth_sessions.sql conserva intactas 000 y 001. Un índice parcial garantiza como máximo una fila ACTIVE por usuario. La sesión vence en siete días absolutos (decisión inicial; la rotación no extiende plazo). Revocada o vencida no autoriza aunque JWT sea criptográficamente válido. La lectura de sesión verifica status del usuario y revisión; los permisos se materializan desde DB, no desde claims. last_seen_at se actualiza al rotar, no representa presencia en tiempo real. Una fila vencida puede conservar status ACTIVE hasta el siguiente login; considerarla inactiva por expires_at en consultas de operación.

JWT firmado HS256 con JOSE, iss/aud/sub/sid/iat/exp, máximo 15 min acotado por el vencimiento de sesión; algoritmo, firma, emisor, audiencia, tipo y claims se verifican. No incluye roles, correo, contraseña ni datos de negocio. JWT_SECRET de 32 bytes hex debe generarse fuera del repositorio, conservarse y no imprimirse. No existe clave por defecto. Una clave cambiada invalida access tokens anteriores; la revocación de refresh y procedimientos de rotación ante compromiso se diseñarán en operación.

Refresh y challenge: 32 bytes aleatorios, base64url canónico; DB conserva SHA-256 del valor, no el valor. No son contraseñas humanas, por eso no se usa Argon2id para estos secretos de alta entropía. Refresh pertenece a una familia (sid). Rotación conserva histórico, marca rotated_at y crea un único token actual. Reutilizar un token rotado de la familia todavía vigente provoca revocación y auditoría en la misma transacción. La respuesta genérica de rechazo se construye DESPUÉS de confirmar esta revocación. El cliente no debe refrescar en paralelo ni reintentar a ciegas después de pérdida de respuesta; debe coordinar single-flight (incluso pestañas) y pedir nuevo login si hay incertidumbre. Reuso de una familia ya revocada no afecta sesiones posteriores.

Segundo login válido: genera un challenge de 2 min ligado al sid anterior y a revisión del usuario. No se revoca al mostrar aviso. Cancelar significa no enviar el challenge. Al confirmar, se consume una vez, se revoca anterior, se crea nueva familia y se audita todo en la misma transacción. No puede confirmar si cambió la sesión, estado o revisión. Frente a respuesta incierta, no repetir automáticamente.

El lock de usuario se adquiere mediante pg_advisory_xact_lock(hashtextextended(userId::text,731994)) antes de escribir. No usa lock de migraciones. Los futuros casos de baja, cambio de clave, recuperación, cambios que invalidan identidad y revocación administrativa deben adquirir el mismo lock, incrementar revisión cuando corresponda y revocar sesiones en la misma transacción. Las mutaciones autorizadas sensibles también deben revalidar la sesión/permisos dentro de su transacción; el middleware previo no sustituye esa comprobación frente a carreras.

Runtime obtiene SELECT de password_hash exclusivamente para verificación, INSERT/UPDATE acotados en sesiones, tokens y challenges, e INSERT de auditoría. No se habilita escritura de core.users, empresa, permisos o lectura/borrado de auditoría. Auditoría: login, logout, reemplazo, revocación y reuso, sin tokens, hashes, email, password ni headers. La aplicación confía en su rol runtime como operador de datos limitado, no como aislador ante una aplicación comprometida.

## Transporte y límites

API 03B solo loopback y NODE_ENV distinto de production. Bearer y refresh en JSON exclusivamente para verificar contrato con clientes no navegador. Rechaza Origin, no CORS ni cookies, body JSON máximo 8 KiB, DTO estricto. Toda ruta auth falla con 503 si la historia no coincide. Errores estables con requestId, no devuelven detalles de SQL ni stack.

Limitador de memoria acotada por proceso: 5 intentos login por minuto/cuenta normalizada, 20 por IP, hasta 4 verificaciones concurrentes, 120 operaciones refresh/reemplazo por IP/minuto. Sin confiar en X-Forwarded-For. Cuenta intentos válidos e inválidos, reinicia con proceso; no es un control distribuido ni una defensa suficiente para exposición pública. Antes de producción: HTTPS, origen explícito, cookies HttpOnly Secure SameSite, CSRF, proxy confiable, rate limit compartido/infraestructura, métricas, retención y purga de tokens/challenges, gestión de secretos/rotación, revisión de consumo, MFA según alcance y pruebas de navegador.

## Alternativas descartadas

JWT largo independiente de DB; acciones confiando en rol del token; refresh sin rotación; guardar tokens crudos; revocar al primer intento de login; iniciar migraciones automáticamente; usar migrator en API.

## Límites de 03B

No se implementan invitaciones, recuperación, cambio de contraseña, baja/reactivación, transferencia de titular ni gestión de permisos. Revocación por revisión/estado verificada bajo condiciones existentes; operaciones administrativas explícitas pertenecen a 03C+. No hay frontend ni autorización sobre recursos comerciales aún. Middleware requirePermission ofrece base RBAC, no autorización por objeto. No desplegar en internet.
