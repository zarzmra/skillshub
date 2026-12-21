> **Documento histórico, no publicar.** Contiene afirmaciones de una etapa anterior que ya no describen el producto (aprobación owner/reviewer, checkout, fechas). Los materiales vigentes y honestos están en [OUTREACH.md](OUTREACH.md) y el estado real en [PROJECT_STATUS.md](PROJECT_STATUS.md).

# Launch copy — 1 de enero de 2027

## X: post del fundador

SkillsHub convierte skills y servidores MCP de repositorios GitHub en infraestructura verificable para equipos: instala, firma, revisa, sincroniza y revierte desde un solo control plane.

`npx skillshub install agentic-awesome-skills`

Cada workspace tiene owner + reviewer. Producción queda bloqueada hasta que ambos aprueban. Publica una skill, invita a un maintainer, haz fork en un clic y comparte el badge del workspace.

Open source CLI. Hosted auth, equipos, secretos cifrados, rollback y billing.

Founding Maintainer: $99/mes. Founding Business: $499/mes.

Repo: https://github.com/zarzmra/skillshub-mvp

## Guion de video nativo de 55 segundos

- 00–05: “Instalo una skill desde GitHub con un comando.” Mostrar `npx skillshub install agentic-awesome-skills`.
- 05–12: “El registry verifica versión, procedencia y firma.” Mostrar el manifiesto y el commit fuente.
- 12–20: “Creo un workspace y genero una API key.” Mostrar la key una sola vez.
- 20–29: “Invito a un maintainer.” Mostrar el badge público y el enlace de invitación.
- 29–37: “Sin owner y reviewer distintos, producción permanece bloqueada.” Mostrar respuesta `409 production_locked`.
- 37–46: “Después de aprobar, sincronizo una versión y puedo hacer fork en un clic.” Mostrar approval, sync y fork.
- 46–55: “Open source para instalar; $99 o $499 para gobernar producción.” Mostrar planes y URL del repo.

## r/mcp

Feedback request: estamos probando un registry de skills/MCP con CLI open-source y un control plane alojado. El problema que queremos resolver es operar skills en equipo sin perder procedencia, revisión, secretos ni rollback. ¿Qué condición exigirían antes de permitir una skill en producción? Repo y demo: https://github.com/zarzmra/skillshub-mvp

## r/ClaudeAI

Estoy probando un flujo reproducible para instalar y gobernar skills usadas por agentes: CLI, firma de manifiestos, owner + reviewer y rollback. No busco vender una skill; busco saber qué rompe primero en el uso diario con Claude. ¿Qué parte del flujo les parece imprescindible y cuál sobra? https://github.com/zarzmra/skillshub-mvp

## Show HN

Show HN: SkillsHub — open-source CLI and hosted control plane for verified agent skills

SkillsHub lets a team install a skill from GitHub, preserve its source commit, require owner + reviewer approval, encrypt workspace secrets, sync a pinned version and roll back. The CLI is open-source. The hosted tier adds teams, API keys, private sync, approvals and billing. Feedback on the smallest production gate is welcome.

## DM para maintainers

Hola, [nombre]. Vi que mantienes [repo/skill]. Estamos probando SkillsHub, un registry/control plane para instalar skills desde GitHub con firma, procedencia, owner + reviewer y rollback. ¿Te gustaría importar [skill] como beta maintainer? No te pedimos cambiar el repositorio: solo probarías el manifest, el badge público y el fork en un clic. Repo: https://github.com/zarzmra/skillshub-mvp

## Secuencia de DM

1. Día -3: invitación individual con el repo concreto.
2. Día -2: pedir una skill candidata y su licencia.
3. Día -1: enviar video de 55 segundos y URL de beta.
4. Día 0, 08:00: avisar del lanzamiento.
5. Día 0, 10:00: pedir feedback sobre aprobación, rollback y fork.
