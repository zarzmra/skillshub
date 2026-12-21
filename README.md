# SkillsHub

[![CI](https://img.shields.io/github/actions/workflow/status/zarzmra/skillshub-mvp/ci.yml?branch=main)](https://github.com/zarzmra/skillshub-mvp/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE)

**Discover skills. Verify trust. Install anywhere.**

SkillsHub es un registro y catálogo abierto de skills para agentes de programación y otros agentes de IA. No es un agente: es la infraestructura para descubrir, registrar, verificar y distribuir skills con identidad, procedencia, versiones e integridad comprobables.

Demo estática: https://zarzmra.github.io/skillshub-mvp/demo/

Originally created by @zarzmra. Contributors: [CONTRIBUTORS.md](CONTRIBUTORS.md).

## El problema

Instalar una skill hoy suele significar confiar a ciegas en un repositorio: no siempre sabes qué versión exacta recibiste, si el contenido cambió después de publicarse o quién lo firmó. SkillsHub trata las skills como paquetes: manifiesto firmado, integridad por archivo, versiones inmutables y un estado de revisión explícito. El razonamiento completo está en [docs/WHY_SKILLSHUB.md](docs/WHY_SKILLSHUB.md) y el modelo de confianza, con sus límites, en [docs/TRUST_MODEL.md](docs/TRUST_MODEL.md).

## Cómo funciona

1. Un autor empaqueta su skill con la CLI: SHA-256 por archivo y del bundle, manifiesto v2 firmado con Ed25519.
2. El registry valida firma, integridad, nombre y versión SemVer, y guarda la versión como inmutable en estado `pending`.
3. `install` solo instala skills aprobadas con bundle firmado: descarga la versión exacta, verifica firma e integridad antes de escribir y rechaza rutas inseguras.
4. `fork` copia los archivos reales verificados, conserva la procedencia en `forkedFrom` y retira la firma original, que ya no cubre el manifiesto derivado.

## Estado real del proyecto

SkillsHub está en fase MVP (v0.1.0). Esto es lo que hay hoy, sin maquillaje:

| Capacidad | Estado |
|---|---|
| CLI `install` / `fork` con verificación de firma e integridad | Funciona contra skills aprobadas con bundle v2 |
| CLI `publish` con manifiesto firmado | Funciona; la skill queda `pending` |
| Registry de lectura local y health check | Funciona localmente (control plane en memoria, sin despliegue público) |
| Versiones inmutables y selector `@latest` documentado | Funciona |
| Identidad, sesiones, workspaces y API keys acuñables | **Especificado, no implementado** — los endpoints responden `501 authentication_not_available` |
| Aprobación de skills por maintainer | **Bloqueada** hasta que exista identidad real |
| Persistencia PostgreSQL | Esquema y especificación listos; **no conectada** |
| Pagos / checkout | **No activo** |

Detalle completo en [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md). La arquitectura de identidad (OIDC, sesiones, CSRF, membresías) está especificada en [docs/architecture/identity-and-access.md](docs/architecture/identity-and-access.md); es una especificación, no una funcionalidad disponible. No expongas el control plane como producción.

## Empezar

Requisitos: Node.js 20+.

```bash
git clone https://github.com/zarzmra/skillshub-mvp.git
cd skillshub-mvp
npm ci
npm run lint
npm test
npm run build
npm run dev:control-plane   # http://localhost:8787/healthz
```

En otra terminal, explora la CLI:

```bash
npm run dev:cli -- --help
curl http://localhost:8787/v1/registry/skills
```

Publicar exige una API key válida en `SKILLSHUB_API_KEY`, pero hoy no hay forma de obtenerla por HTTP: crear workspaces y acuñar claves responden `501` hasta implementar identidad. Las skills semilla y los manifiestos legacy v1 no traen bundle firmado, así que `install`/`fork` los rechazan en vez de fingir una instalación.

## Documentación

- [Por qué SkillsHub](docs/WHY_SKILLSHUB.md) · [Modelo de confianza](docs/TRUST_MODEL.md) · [Estado del proyecto](docs/PROJECT_STATUS.md) · [Roadmap](docs/ROADMAP.md)
- [Arquitectura general](docs/architecture.md) · [Especificación técnica](docs/technical-spec.md)
- Identidad y acceso: [arquitectura](docs/architecture/identity-and-access.md) · [modelo de datos](docs/architecture/data-model.md) · [contratos HTTP](docs/architecture/api-contracts.md) · [plan de implementación](docs/implementation/identity-phase-plan.md)
- [Demo y capturas](docs/landing.md) · [Materiales de difusión](docs/OUTREACH.md)

## For AI agents

- [AGENTS.md](AGENTS.md): entry point and rules for coding agents.
- [llms.txt](llms.txt): machine-readable index of the canonical documentation.
- [llms-full.txt](llms-full.txt): consolidated documentation in one file (generated; verify with `npm run docs:agents:check`).
- [skills/skillshub/SKILL.md](skills/skillshub/SKILL.md): official Agent Skill for discovering, verifying, installing and publishing skills.

## Contribuir

No hace falta programar para ayudar: reportar errores, mejorar documentación, añadir pruebas, revisar comportamiento y difundir el proyecto también cuentan. Empieza por [CONTRIBUTING.md](CONTRIBUTING.md). Todavía no hay issues `good first issue` preparados; abre un issue proponiendo el cambio.

## Apoyo voluntario

SkillsHub es open source (MIT) y seguirá siéndolo. Si quieres apoyar su desarrollo, puedes hacerlo de forma completamente opcional mediante la [lista de deseos de Amazon](https://www.amazon.com.mx/hz/wishlist/ls/2IR9SKRCKU7UO) o [GitHub Sponsors](https://github.com/sponsors/zarzmra). Es apoyo en especie o voluntario a los recursos del proyecto: no implica participación societaria, no concede derechos de propiedad y no garantiza recompensas ni beneficios especiales.

## Autoría

Originally created by @zarzmra. Los créditos de quienes han contribuido con cambios incorporados están en [CONTRIBUTORS.md](CONTRIBUTORS.md); reconocer una contribución no implica cofundación ni propiedad. Licencia [MIT](LICENSE).
