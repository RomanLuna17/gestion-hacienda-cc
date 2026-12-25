# Inventario inicial — V16

Fuentes entregadas por el propietario del proyecto:

- Gestion_Hacienda_Cuentas_Corrientes_Definitiva_V1.2.pdf, 141 páginas, SHA-256: f954897ef30877ad6ad0ad4635c450cf0c9b394f48fc3ce78510d833fe327d88.
- Presupuestos_Consignatarias_app.zip, SHA-256: afc996a6b0a6060aa45c00785e4988b909ec20e47fca1aafece8f03c142d5d70.

Se inspeccionó el árbol y código representativo. No se ejecutó ni certificó el sistema V16 completo. El ZIP no aporta historial .git; el hash identifica la fuente exacta recibida, no un commit. No incluir el ZIP, PDF, bases reales ni secretos en el nuevo repo.

| Ruta en V16 | Extracción propuesta / condición |
| --- | --- |
| apps/api/src/app.ts | Reusar idea de composición, Helmet, requestId y health. No trasladar rutas de catálogo/presupuestos ni autenticar con el contrato antiguo. |
| apps/api/src/core/db.ts | Adaptar pool y patrón tx; reforzar rollback, errores inciertos, conexión exclusiva y puertos. Probar PG real antes de considerar terminada la UoW. |
| apps/api/scripts/migrate.ts | Aprovechar idea de SHA-256 y advisory lock. Renombrar e implementar esquema nuevo y gobierno de migraciones (p. 62). |
| apps/api/migrations/001_core.sql | Contiene empresas, empresa_id y roles admin/operador/lector. No trasladar. Diseñar esquema dedicado. |
| apps/api/src/modules/auth/crypto.ts | Usa scrypt e incluye empresa en JWT. Reaprovechar conceptos de tokens aleatorios, hash y verificación; implementar Argon2id, sesión y permisos según pp. 34–35. |
| apps/api/src/modules/auth/routes.ts, password.ts, mail.ts | Revisar recuperación, revocación y SMTP; adaptar a invitación, challenge explícito y cookies/CSRF. |
| apps/api/src/modules/usuarios/routes.ts | Revisar: no adoptar cupos ni roles incompatibles. |
| apps/api/src/modules/catalogo/repository.ts / routes.ts | CRUD de clientes útil como referencia, pero mezcla presupuestos, empresa_id, ID numérico/UUID y lógica comercial. Extraer clientes con contratos propios y nueva persistencia. |
| src/features/clientes/ClientesPage.tsx, DetalleCliente.tsx, SelectorCliente.tsx | UX de alta, búsqueda, filtro y archivado. Desacoplar referencias a Presupuesto y ../presupuestos/contrato. Roles comprador/vendedor corresponden al negocio, no clasificación permanente del tercero. |
| src/features/presupuestos/contrato.ts | Contiene Contacto/Cliente junto a contrato comercial. Solo recuperar ideas de campos y validaciones; nuevos DTO propios. |
| src/features/auth/LoginGate.tsx, RecuperarPassword.tsx, UsuariosPage.tsx | Adaptar experiencia a web conectada y a reglas vigentes; no copiar canal Electron sin revisión. |
| src/shared/fields.tsx, Paginacion.tsx, useConsulta.ts | Candidatos para UI común; evaluar accesibilidad y desacoplar acceso Electron. |
| src/shared/numeros.ts | Convierte cadenas a Number. NO utilizar para dinero, cantidades financieras ni tasas. MoneyInput y Decimal serán nuevos. |
| src/features/mora/calcular.ts / src/features/operacion/calcular.ts / presupuestos/saldos.ts | No reutilizar fórmulas como autoridad financiera. Revisar UX; reconstruir con Money/Decimal y reglas de V1.2. |
| src/features/configuracion, src/documents | Seleccionar identidad visual, contactos y generación de PDF; retirar configuraciones y cálculos de presupuestos. |
| electron/database/factory.ts, sqlite.ts, contrato.ts | Referencia de Factory y adaptador, esquema anterior incompatible. Dejar edición local fuera de primera implementación. |
| electron/api-remota.cjs, preload.cjs | Referencia para futuro Electron remoto. El renderer no recibe secretos persistentes. |
| .github/workflows/api-ci.yml y apps/api/tests | Aprovechar CI con PostgreSQL 17 y patrones de pruebas; actualizar dependencia Vite/Vitest y crear nuevos fixtures/expectativas. |

Método de extracción: identificar imports, contrato público, probar comportamiento que se mantiene, mover/adaptar sin dependencias comerciales, probar nueva semántica, commit por módulo y anotar origen. No copiar automáticamente código que parezca funcionar.
