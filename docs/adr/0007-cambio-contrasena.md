# ADR 0007 — Cambio de contraseña autenticado y titular protegido

Estado: aceptado para desarrollo local (03C2A). Referencia V1.2 pp. 35, 62 y pantalla de perfil; ADR 0006.

## Contexto

El titular no se puede modificar con las operaciones genéricas de administración. La política de RLS de 003 bloquea UPDATE del titular desde runtime. Sin embargo, tanto el titular como cualquier empleado activo deben poder cambiar **su propia** contraseña.

## Decisión

- El puerto AccountRepository pertenece a application/accounts. No depende de Express, pg, JWT ni Argon2 concretos.
- Reautenticación con contraseña actual, política de 12–128 puntos de código y nueva distinta de la actual. Nunca aceptar ID de objetivo en el body.
- Verificar y hashear mediante PasswordHasher fuera de la transacción. Revalidar sesión, expiración, revision y hash previo bajo el lock por usuario compartido con auth y users.
- En PostgreSQL, función SQL SECURITY DEFINER específica, propiedad del migrador, search_path=pg_catalog, nombres de relaciones calificados, sin EXECUTE de PUBLIC. No relajar RLS ni conceder UPDATE del titular.
- La operación SQL cambia solo password_hash, revision y updated_at; revoca sesiones activas e inserta auditoría en la misma transacción. Los refresh y challenges previos no autorizan más operaciones: están ligados a sesión/revisión.
- La función no valida la contraseña en texto plano: el caso de uso hace esa verificación. El runtime de DB es una identidad de servicio confiable, no una interfaz pública ni una defensa frente a compromiso de sus credenciales. No se concede acceso directo a usuarios finales.
- Revocar también la sesión que realizó el cambio: respuesta 204, reiniciar login. No emitir nuevos tokens desde esta operación.
- PATCH JSON estricto, sin Origin, rate limit 20/IP y 5/usuario por minuto, comparte límite Argon2 de cuatro operaciones simultáneas con login y activación. Límites en memoria: solo proceso local.
- Sin claves, hashes ni tokens en auditoría, respuestas de error o logs. No reintentar ciegamente si el commit queda incierto.

## Alternativas

1. Relajar RLS de propietario: rechazada; abriría más superficie de escritura.
2. Verificar Argon2 dentro del lock: rechazada; mantendría una conexión y lock durante una operación costosa.
3. Enviar una nueva sesión automáticamente: rechazada en esta fase; un login independiente simplifica revocación y contrato cliente.

## Límites y siguiente entrega

Esta entrega no implementa todavía email, recuperación, MFA, transferencia de titular ni frontend. La invitación manual y el bootstrap no prueban propiedad del buzón. 03C2B deberá resolver verificación, tokens de uso único, recuperación genérica, Mailer port y Mailpit sin convertir automáticamente direcciones no verificadas en un factor de recuperación. La recuperación local autorizada sin correo y la transferencia de titular necesitan flujos explícitos. Mantener el gate de no producción hasta completar HTTPS/cookies/CSRF, limitación distribuida si corresponde y pruebas de despliegue.
