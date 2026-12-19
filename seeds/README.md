# Seed registry

El MVP incluye tres entradas iniciales basadas en los repositorios de referencia:

- `agentic-awesome-skills` — https://github.com/sickn33/agentic-awesome-skills
- `knolo-core` — https://github.com/HiveForensics-AI/knolo-core
- `hexstrike-ai` — https://github.com/0x4m4/hexstrike-ai

El importador de producción debe poblar las 50 skills semilla restantes desde GitHub, comprobando licencia, README, dependencias y actividad antes de marcarlas como `approved`. No se deben rellenar nombres ficticios ni marcar una skill como aprobada sin firma y revisión.

`skills.json` contiene 20 rutas `SKILL.md` reales obtenidas el 19 de diciembre de 2026 desde `sickn33/agentic-awesome-skills` y `HiveForensics-AI/knolo-core`. Cada entrada conserva el commit fuente, una versión basada en Git, dependencias declaradas como lista vacía cuando la ruta no declara dependencias y estado `pending`; `license_checked` es `false` hasta completar revisión humana. `hexstrike-ai` permanece como entrada MCP seed del control plane y no se transforma artificialmente en 20 skills.
