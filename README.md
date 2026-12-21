# SkillsHub MVP

[![CI](https://img.shields.io/github/actions/workflow/status/zarzmra/skillshub-mvp/ci.yml?branch=main)](https://github.com/zarzmra/skillshub-mvp/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE) [![Version](https://img.shields.io/badge/version-0.1.0-black.svg)](CHANGELOG.md)

**Demo:** https://zarzmra.github.io/skillshub-mvp/demo/

MVP de 12 días para un registro open-source de skills/MCP con hosted control plane.

Originally created by @zarzmra. Contributors: [CONTRIBUTORS.md](CONTRIBUTORS.md).

## Piezas

- `packages/cli`: `npx skillshub install <skill>`, `publish` y `fork`.
- `packages/control-plane`: API mínima del registry público; workspaces, API keys, aprobación, rollback y billing están bloqueados con `501` hasta que exista identidad real.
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
SKILLSHUB_API_KEY=<tu-api-key> npm run dev:cli -- publish ./my-skill --name my-skill
```

Publicar exige una API key válida (`401 invalid_api_key` sin ella o con una inválida); la CLI la lee de `SKILLSHUB_API_KEY` y no la guarda en el manifiesto, el bundle ni la salida. Pero ojo: este MVP todavía no tiene sistema de identidad, así que **no hay forma de obtener una clave por HTTP**: crear workspaces (`POST /v1/workspaces`), acuñar API keys (`POST /v1/workspaces/:id/api-keys`), aprobar skills, registrar activaciones/forks/invitaciones, hacer rollback, abrir checkout y ver métricas responden `501 authentication_not_available` y no crean estado. Enviar `ownerId`/`reviewerId`/`workspaceId` en el body no prueba nada y ningún workspace se crea implícitamente. En la práctica, la publicación autenticada queda bloqueada hasta implementar identidad real y creación autorizada de workspaces; exigir el token no significa que la autenticación esté resuelta. Lo que sí es público y funcional: las lecturas del registry y el health check. No expongas este control plane como producción hasta que exista identidad real.

El servidor MVP usa memoria para desarrollo. La migración a Postgres, OAuth/Stripe y KMS está especificada en `docs/technical-spec.md` y `db/schema.sql`.

## Ejemplos de la CLI

Con el servidor local en marcha, publica una skill real (todos sus archivos). Queda en estado `pending`: este MVP todavía no tiene identidad autenticada de maintainer, así que la aprobación está deshabilitada a propósito (`POST /v1/skills/:name/approval` responde `501 authentication_not_available` y no cambia el estado; enviar `ownerId`/`reviewerId` en el body no prueba nada). Hasta que exista autenticación real, una skill recién publicada no puede aprobarse ni instalarse desde este registry. `install`/`fork` funcionan contra skills ya aprobadas con bundle v2 (p. ej. `skillshub install my-skill@1.0.0` para una versión exacta):

```bash
SKILLSHUB_API_KEY=<tu-api-key> npm run dev:cli -- publish ./my-skill --name my-skill
npm run dev:cli -- install my-skill --dir ./skills
npm run dev:cli -- fork my-skill --out ./my-skill-fork
```

Comportamiento real de la CLI (manifiesto v2):

- `publish` requiere `SKILLSHUB_API_KEY` válida y empaqueta todos los archivos del directorio (salvo `.git`, `node_modules`, `.skillshub` y el propio `skillshub.json`), calcula SHA-256 por archivo y del bundle completo, firma el manifiesto con una clave Ed25519 local guardada con permisos `0600` y sube manifiesto + contenido. Imprime el estado real que devuelve el servidor: `pending` no es aprobación.
- `install` solo instala skills aprobadas con manifiesto v2 firmado: descarga el bundle de la versión exacta del manifiesto (`nombre@versión` o la política latest del registry: última aprobada, si no la última publicada), verifica firma, integridad de cada archivo y del bundle, rechaza rutas inseguras (`../`, absolutas) y no sobrescribe un directorio no vacío sin `--force`. Con `--force`, la instalación anterior se guarda en un respaldo temporal y solo se borra tras confirmar el éxito; si la activación falla por un error real, se restaura intacta. Como el registro de activación responde `501` hasta que exista identidad, la instalación local verificada se conserva y la CLI avisa que la activación no quedó registrada.
- `fork` copia los archivos reales verificados, conserva la procedencia en `forkedFrom` y elimina la firma original (no cubre el manifiesto derivado); el fork queda sin firmar hasta que lo publiques. El registro alojado del fork también responde `501` por ahora y la CLI lo avisa sin deshacer la copia local.
- Nombre y versión se validan igual en la CLI y en el servidor: nombre en minúsculas de 1 a 64 caracteres (`a-z`, `0-9`, `.`, `_`, `-`, sin `/` ni `..`) y versión SemVer estricta. `latest` es solo un selector al leer (`nombre@latest`), nunca una versión publicable.
- Las skills semilla y los manifiestos legacy v1 no traen bundle firmado, así que `install`/`fork` los rechazan con `unverifiable_skill_content` en vez de fingir una instalación. Para hacerlas instalables hay que republicarlas con la CLI actual y aprobarlas una vez que exista aprobación autenticada.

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
