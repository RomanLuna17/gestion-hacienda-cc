# ADR 0009 — Transferencia bilateral de titular (03C3A)

Estado: implementado para desarrollo local; aceptación Windows/CI pendiente. Referencias V1.2 pp. 34–35; ADR 0004, 0005, 0006, 0007 y 0008.

## Decisión

- Solo el titular ACTIVE ADMIN con sesión vigente y contraseña actual puede solicitar a otro ADMIN ACTIVE existente. El destinatario no necesita nuevo rol ni una invitación: ya es administrador. No se exige correo verificado en la edición local; ambas partes deben controlar sus propias credenciales.
- Solicitud de 15 minutos, identificador UUID no secreto, visible por API únicamente a los participantes. Vinculada a las revisiones de ambos y sesión del titular solicitante. El titular conserva todas sus facultades hasta confirmar. Una nueva solicitud válida cancela la anterior. Cualquiera de los dos puede cancelar sin contraseña adicional, con su sesión vigente. La caducidad/invalidez no implica aceptación ni limpieza física.
- El destinatario acepta con sesión propia y reautenticación. Comprueba el estado de titular, empresa, ambos usuarios y sesión original, revisión, contraseña fotografiada, estado y vigencia de la solicitud. No acepta por conocer un identificador. La sesión del destinatario puede ser posterior a la solicitud si conserva revisión.
- Argon2 se verifica fuera de la transacción. Ambos usuarios se bloquean en orden UUID común con administración, password, recuperación y auth. Solo funciones SQL SECURITY DEFINER específicas de 006 pueden modificar el indicador de titular, la empresa y las solicitudes desde runtime. No se abren grants directos. La vista de elegibilidad se limita en el repositorio por sesión/participantes; runtime sigue siendo un servicio de confianza, no aislamiento por usuario frente a quien robe ese rol.
- En una transacción: quitar titular anterior, promover destinatario, cambiar referencia y revisión de empresa, consumir solicitud, incrementar revisiones de ambas cuentas, revocar sesiones y auditar. La restricción única parcial y FK diferida siguen operativas. Un fracaso revierte todo; no se responde éxito antes de confirmación. El anterior continúa ADMIN ACTIVE, no se elimina. Nuevos logins aplican permisos vigentes; los refresh/challenges/códigos ligados a revisión anterior quedan inutilizables. Terceros no se revocan.
- No hay reintento automático ante resultado de confirmación incierto. Consultar sesión/identidades por nuevos logins antes de repetir.
- El titular no puede designar arbitrariamente a empleado, usuario invitado o inactivo; ADMIN delegado no puede apropiarse del rol. El flujo no reemplaza recuperación de contraseña ni permite recuperar una cuenta sin autorización.

## Próximos hitos

03C3B diseñará la recuperación local autorizada, considerando la edición offline separada y custodia/procedimiento operativo: no agregar un bypass a PostgreSQL o al login. La UI de 04 deberá mostrar identidad de ambas partes, vencimiento, confirmación explícita y nuevo login; aún no existe. MFA, SMTP productivo, límites distribuidos, cookies/CSRF y TLS quedan pendientes. No afirmar que esta entrega es apta para producción.
