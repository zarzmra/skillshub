# Estado del proyecto

Última revisión contra `main`. Tres categorías, sin mezclar: **disponible** (funciona hoy y hay pruebas), **especificado** (diseñado y documentado, no implementado) y **planeado** (intención sin diseño cerrado).

## Disponible

- CLI con `install`, `fork`, `publish` y `badge` (`npm run dev:cli -- --help`).
- Manifiesto v2 firmado con Ed25519, SHA-256 por archivo y de bundle, verificación antes de instalar.
- Registry de lectura local (control plane en memoria, sin despliegue público): health check, listado y manifiesto/contenido por versión exacta o selector `latest`.
- Versiones inmutables; republicar una versión existente se rechaza.
- Publicación protegida por API key (`401` sin token válido); la CLI lee `SKILLSHUB_API_KEY` y no la guarda en manifiesto, bundle ni salida.
- Aislamiento por nombre: la API key de un workspace no puede publicar versiones de una skill de otro (`404`).
- Almacenamiento del registry detrás de dos interfaces con una suite de contrato; la única implementación es en memoria y se pierde al detener el proceso.
- Verificador del protocolo de confianza v1 (`skillshub trust`): comprueba un índice estático local y sus bundles, sin instalar nada. Aún sin raíz de producción, índice publicado ni conexión con `install`: [architecture/trust-protocol.md](architecture/trust-protocol.md).
- Demo estática pública y capturas verificadas en escritorio y móvil ([landing.md](landing.md)).
- CI en GitHub Actions (Linux) con lint, build y pruebas en Node 20, 22 y 24, y los vectores del protocolo de confianza con una segunda implementación. No se prueba en Windows ni macOS.

## Especificado, no implementado

- Identidad OIDC (Authorization Code + PKCE), sesiones, CSRF y membresías: [architecture/identity-and-access.md](architecture/identity-and-access.md), [ADR 0001](adr/0001-identity-provider.md), [ADR 0002](adr/0002-session-and-security-model.md).
- Modelo de datos PostgreSQL completo: [architecture/data-model.md](architecture/data-model.md). El esquema `db/schema.sql` existe; ningún código lo usa todavía y no hay driver conectado.
- Contratos HTTP de autenticación, workspaces y API keys: [architecture/api-contracts.md](architecture/api-contracts.md).
- Plan secuencial de implementación: [implementation/identity-phase-plan.md](implementation/identity-phase-plan.md).

Consecuencia práctica: crear workspaces, acuñar API keys, aprobar skills, registrar activaciones/forks/invitaciones, rollback, checkout y métricas responden `501 authentication_not_available` y no crean estado. Las skills publicadas quedan `pending` y no pueden aprobarse ni instalarse desde este registry hasta que exista identidad real. `install`/`fork` funcionan contra skills ya aprobadas con bundle v2.

## Planeado

- Elegir proveedor OIDC y dominio, y conectar PostgreSQL (decisiones pendientes documentadas en los ADR).
- Republicar las skills semilla con bundle firmado una vez exista aprobación autenticada.
- Evaluar sync, equipos y analíticas como capa alojada, solo después de validar el núcleo abierto. Sin fechas comprometidas: ver [ROADMAP.md](ROADMAP.md).

## Fuera del alcance actual

- Ejecutar skills o ser un agente.
- Pagos y checkout (no activos; cualquier precio mencionado en documentos de monetización es una hipótesis de especificación, no una oferta).
- Certificar que una skill es segura.
