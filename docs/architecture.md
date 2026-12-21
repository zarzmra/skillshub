# Arquitectura general

SkillsHub es un monorepo pequeño con dos piezas y una demo estática. Esta página es el mapa; el detalle vive en la especificación técnica y en los documentos de arquitectura enlazados.

```mermaid
flowchart LR
  Autor --> CLI[CLI packages/cli]
  CLI -->|publish firmado| CP[Control plane packages/control-plane]
  Usuario --> CLI
  CLI -->|install / fork verificados| CP
  CP --> Registry[(Registry en memoria)]
  CP -.->|especificado, no conectado| PG[(PostgreSQL)]
  Demo[Demo estática demo/] -.->|sin backend| Visitante
```

## Componentes

- **`packages/cli`** — TypeScript. Empaqueta skills (SHA-256 por archivo y de bundle), firma el manifiesto v2 con Ed25519, instala y hace fork verificando firma e integridad antes de escribir.
- **`packages/control-plane`** — servidor `node:http` sin framework. Registry público de lectura, publicación protegida por API key y mutaciones que requieren identidad respondiendo `501 authentication_not_available` hasta que exista autenticación real. Estado en memoria.
- **`db/schema.sql`** — contrato PostgreSQL especificado; ningún código lo ejecuta todavía.
- **`demo/`** — página estática publicada en GitHub Pages; no hay backend alojado detrás.
- **`tests/`** — pruebas de servidor y CLI que protegen integridad, versiones inmutables, selector `latest` y el bloqueo de mutaciones anónimas.

## Decisiones y detalle

- [Especificación técnica](technical-spec.md): comportamiento exacto y criterios de aceptación.
- [Identidad y acceso](architecture/identity-and-access.md): OIDC, sesiones, CSRF, autorización por workspace (especificado).
- [Modelo de datos](architecture/data-model.md) y [contratos HTTP](architecture/api-contracts.md).
- [ADR 0001: proveedor de identidad](adr/0001-identity-provider.md) · [ADR 0002: sesiones y seguridad](adr/0002-session-and-security-model.md).
- [Plan de implementación de identidad](implementation/identity-phase-plan.md).
- [Modelo de confianza](TRUST_MODEL.md) y [estado del proyecto](PROJECT_STATUS.md): qué funciona hoy y qué no.
