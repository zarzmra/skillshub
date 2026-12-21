# SkillsHub MVP

[![CI](https://img.shields.io/github/actions/workflow/status/zarzmra/skillshub-mvp/ci.yml?branch=main)](https://github.com/zarzmra/skillshub-mvp/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE) [![Version](https://img.shields.io/badge/version-0.1.0-black.svg)](CHANGELOG.md)

**Demo:** https://zarzmra.github.io/skillshub-mvp/demo/

MVP de 12 días para un registro open-source de skills/MCP con hosted control plane.

## Piezas

- `packages/cli`: `npx skillshub install <skill>`, `publish` y `fork`.
- `packages/control-plane`: API mínima para registry, workspaces, owners/reviewers, API keys, versiones, rollback y billing.
- `registry/`: manifiestos públicos firmados.
- `db/schema.sql`: contrato Postgres para producción.
- `docs/technical-spec.md`: especificación exacta y criterios de aceptación.

## Ejecutar

```bash
npm ci
npm run lint
npm test
npm run build
npm run dev:control-plane
# en otra terminal
npm run dev:cli -- install agentic-awesome-skills
```

El servidor MVP usa memoria para desarrollo. La migración a Postgres, OAuth/Stripe y KMS está especificada en `docs/technical-spec.md` y `db/schema.sql`.

## Ejemplos de la CLI

Con el servidor local en marcha, guarda el manifiesto de una skill en `./skills`, genera un manifiesto derivado en `./my-skill` y envía ese directorio a publicación con otro nombre en el registro local.

```bash
npm run dev:cli -- install agentic-awesome-skills --workspace demo --dir ./skills
npm run dev:cli -- fork agentic-awesome-skills --out ./my-skill
npm run dev:cli -- publish ./my-skill --name my-skill
```

Limitaciones actuales del MVP:

- `install` solo escribe el manifiesto (`skillshub.json`) y, si el manifiesto declara `entry`, un `README.md` generado con el nombre y la descripción del manifiesto; no descarga el contenido del `entry` ni el resto de archivos de la skill.
- `fork` solo escribe el manifiesto derivado (`skillshub.json`) en el directorio destino; no copia el contenido de la skill original.
- `publish` no completa la publicación: la skill queda en estado `pending` hasta que un maintainer la apruebe, aunque la CLI imprima `Published ...`.

Para consultar todos los comandos y opciones disponibles, añade `--help` al comando.

## Despliegue de un paso

El `docker-compose.yml` exige explícitamente `DATABASE_URL`, `ENCRYPTION_KEY` y `STRIPE_SECRET_KEY`; no arranca como si el control plane en memoria fuera producción. Ejecuta `cp .env.example .env`, rellena los secretos con una base Postgres dedicada y ejecuta `docker compose up --build -d`.

## Sponsors / Support

Apoya el proyecto desde GitHub Sponsors: [@zarzmra](https://github.com/sponsors/zarzmra) o desde la [lista de deseos de Amazon](https://www.amazon.com.mx/hz/wishlist/ls/2IR9SKRCKU7UO). Modelo Open Core en [`docs/monetization.md`](docs/monetization.md).

```mermaid
flowchart LR
  Usuario --> CLI --> ControlPlane[Control plane] --> Registry
  ControlPlane --> DB[(Postgres)]
```

## Gratis vs Pro/Cloud

Gratis $0: CLI local y registry público. Pro/Cloud sugerido: Founding $99/mes, Business $499/mes, con sync, equipos, analíticas y marketplace premium. Checkout no activo; apoyo en [GitHub Sponsors](https://github.com/sponsors/zarzmra). Detalle en [`docs/landing.md`](docs/landing.md), lanzamiento en [`docs/launch-kit.md`](docs/launch-kit.md), analítica en [`docs/analytics.md`](docs/analytics.md).
