# Flujo Git

- main: base inicial y, a futuro, versiones liberadas. La documentación inicial no identifica una versión productiva.
- develop: integración del próximo release.
- feature/<tema>: funcionalidad o etapa técnica revisable; partir de develop.
- fix/<tema>: corrección de desarrollo; hotfix/<tema>: incidente de producción, desde main y luego reconciliado con develop.
- release/<version>: estabilización, evidencia y aprobación antes de main.
- Tags anotados solo para releases o hitos bien identificados. No etiquetar la base como V1.0.

Flujo de una feature: actualizar develop (git pull --ff-only), crear rama, modificar, validar, ver git status y git diff, commit, push -u, PR hacia develop. Con CI verde y aprobación, merge por PR sin squash si interesa conservar commits; también se admite merge local --no-ff cuando no se configuraron PR. NO usar ambos para el mismo cambio. Nunca hacer push --force en ramas compartidas.

Configurar GitHub (si el plan del repositorio lo permite): reglas de protección de main y develop, PR obligatorio al integrar, check Verify Node 22 y Verify Node 24 (desde entrega 02 incluye PostgreSQL real), sin force push ni borrado. Antes de disponer de los checks, subir la primera feature y dejar que CI se ejecute. Si el plan no permite la protección, respetar manualmente el mismo flujo.

Convenciones de mensajes: feat:, fix:, refactor:, test:, docs:, chore:, ci:; describir cambio verificable. No publicar .env, datos reales, adjuntos comerciales, binarios ni node_modules. Un único package-lock.json raíz.

Cada entrega incluirá CAMBIOS_NN.txt con fuentes, alcance, archivos, decisiones, instrucciones, pruebas y limitaciones. El usuario valida y autoriza la siguiente etapa.
