# Roadmap

Prioridades reales, sin fechas de lanzamiento inventadas. El orden importa más que el calendario: primero confianza verificable, después identidad, después escala.

## Disponible hoy

- CLI `install`/`fork`/`publish` con firma Ed25519 e integridad SHA-256.
- Registry de lectura con versiones inmutables y selector `latest`.
- Demo estática pública, documentación de confianza y estado.

## En desarrollo / siguiente paso

- Decidir proveedor OIDC y dominio (recomendación condicionada en [ADR 0001](adr/0001-identity-provider.md)).
- Implementar identidad y sesiones según [architecture/identity-and-access.md](architecture/identity-and-access.md) y el [plan de fases](implementation/identity-phase-plan.md).
- Conectar PostgreSQL con el [modelo de datos](architecture/data-model.md) especificado.
- Habilitar creación autorizada de workspaces, API keys y aprobación de skills por maintainer autenticado.

## Especificado

- Contratos HTTP de autenticación y workspaces ([api-contracts.md](architecture/api-contracts.md)).
- Idempotencia de creación de workspaces, cifrado y rotación de claves, aislamiento entre workspaces.

## Pendiente de validar

- Republicar skills semilla con bundle firmado y aprobación real.
- Compatibilidad de distribución con más agentes, según demanda de la comunidad.
- Capa alojada (sync, equipos, analíticas) solo si el núcleo abierto demuestra uso; sin precios ni checkout hasta entonces.

## Fuera del alcance actual

- Ejecutar skills, certificar seguridad de skills de terceros, y cualquier funcionalidad que exija simular identidad o pagos.

Las propuestas se discuten en issues; este roadmap se actualiza cuando una prioridad cambia de estado, no por calendario.
