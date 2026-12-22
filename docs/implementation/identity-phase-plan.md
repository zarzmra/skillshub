# Plan de implementación — fase identidad

Estado: fase 1 implementada, en memoria; el resto es plan. Las decisiones externas (OIDC, dominio, PostgreSQL) bloquean solo las fases que las indican. Secretos solo en entorno.

## Auditoría: qué impide empezar por la base de datos

`db/schema.sql` se aplicó en un PostgreSQL 16 local y desechable. Se aplica sin errores, pero no puede guardar lo que el registry hace hoy:

| # | Hallazgo comprobado | Consecuencia |
|---|---|---|
| 1 | `status` está en `skills`, no en `skill_versions` | Aprobar `1.0.0` deja aprobada también una `2.0.0` que nadie revisó. Contradice [TRUST_MODEL.md](../TRUST_MODEL.md); el código guarda el estado por versión |
| 2 | No hay tabla para el contenido de los bundles | `GET .../content` no tendría de dónde leer |
| 3 | `skills` no tiene `workspace_id` | No se puede cumplir el aislamiento entre workspaces al publicar |
| 4 | Se puede hacer `UPDATE` de una versión publicada | La inmutabilidad solo existe en el código |
| 5 | `approvals.version` es texto libre | Se puede aprobar una versión inexistente |
| 6 | Borrar un workspace borra sus `approvals` y `viral_events` | Se pierde la auditoría |
| 7 | `repository_url` es obligatorio; en el manifiesto v2 es opcional | Publicaciones válidas fallarían |
| 8 | `manifest` es `jsonb`, que reordena las claves y descarta el texto original | La firma v2 cubre los bytes exactos del JSON: un manifiesto válido leído de la base podría dejar de verificar |
| 9 | `workspaces.id` es `uuid` y `owner_id` es obligatorio | No se pueden guardar los workspaces actuales (ids de texto, sin usuario); los usuarios llegan en la fase 4 |

La migración propuesta está en [data-model.md](../architecture/data-model.md#registry-correcciones-necesarias-antes-de-conectar). Los puntos 1 a 3, 8 y 9 bloquean la fase 2.

## Dependencias

```mermaid
flowchart LR
  F1[1 Repositorios en memoria] --> F2[2 PostgreSQL]
  F2 --> F3[3 Sesión y CSRF]
  F3 --> F4[4 OIDC]
  F4 --> F5[5 Workspaces]
  F5 --> F6[6 API keys]
  F6 --> F7[7 Publicación]
  F7 --> F8[8 Aprobación]
  D1{{Decisión: base de datos}} --> F2
  D2{{Decisión: OIDC y dominio}} --> F4
  D3{{Decisión: quién aprueba}} --> F8
```

La cadena no se puede reordenar: sin identidad no hay owner; sin owner no hay workspace; sin workspace no se acuña una API key; sin key nadie publica; sin publicación no hay nada que aprobar.

## Decisiones que necesita el owner

1. **Base de datos** (fase 2): proveedor y si se acepta la dependencia `pg`. Las pruebas pueden usar un PostgreSQL local sin coste.
2. **Proveedor OIDC y dominio** (fase 4): ver [ADR 0001](../adr/0001-identity-provider.md). La cookie `__Host-` exige HTTPS en ese dominio.
3. **Quién aprueba** (fase 8): `api-contracts.md` pide un maintainer distinto del owner con membresía **en el mismo workspace**. Así, dos cuentas de una misma persona podrían aprobar su propia skill para todo el registry público. Recomendación: un rol de maintainer del registry, separado de los roles de workspace.

## Secuencia

Cada fase es un PR, mantiene la suite verde y deja en `501` lo que todavía no funciona.

| Fase | Alcance | Se termina cuando | Necesita |
|---|---|---|---|
| 1. Repositorios (hecha) | Los `Map` de `server.ts` pasan a las interfaces `SkillRepository` y `WorkspaceRepository` (`packages/control-plane/src/repositories/types.ts`) con implementación en memoria. Sin cambios de comportamiento | Las pruebas anteriores pasan sin modificarse; `tests/contracts/repositories.mjs` corre contra la interfaz | Nada |
| 2. PostgreSQL | **Siguiente paso.** Migraciones versionadas, corrección del esquema, repositorio PostgreSQL. Seleccionado por `DATABASE_URL`; sin ella, memoria | La misma suite de contrato pasa en memoria y en PostgreSQL; dos publicaciones simultáneas de la misma versión dan un `201` y un `409`; dos workspaces que publican a la vez un nombre nuevo dan un `201` y un `404`; un manifiesto leído de la base sigue verificando su firma; reiniciar conserva los datos | Decisión 1 |
| 3. Sesión y CSRF | `auth/session.ts`: token opaco, hash, expiración, inactividad, revocación, `Origin` y `X-CSRF-Token`. Sin rutas públicas nuevas: no hay forma de iniciar sesión | Pruebas de sesión expirada, revocada y rotada, y CSRF ausente o ajeno | Fase 2 |
| 4. OIDC | `auth/oidc.ts`, `/auth/login`, `/auth/callback`, `/auth/logout`, `GET /v1/session`, detrás de `IDENTITY_ENABLED=false` | Pruebas con un emisor OIDC local: state, nonce, `aud`, `iss`, firma, reutilización de `code` y rotación de JWKS | Decisión 2 para activarla; el código se prueba antes |
| 5. Workspaces | `POST/GET /v1/workspaces` con idempotencia en la misma transacción | Matriz 401/404/403 con dos workspaces; dos solicitudes simultáneas crean uno solo | Fase 4 |
| 6. API keys | Acuñar, listar y revocar | El token aparece una sola vez; no se puede listar ni revocar la key de otro workspace | Fase 5 |
| 7. Publicación | Resolver la key en la base (hash, expiración, revocación, `scopes`) y ligar el nombre al workspace | Una key expirada o revocada da `401`; la de un workspace inactivo, `403 workspace_inactive`, también si se desactiva mientras se publica; publicar en el nombre de otro workspace da `404` | Fase 6 |
| 8. Aprobación | `POST /v1/skills/:slug/approval` por versión, con auditoría | Nadie aprueba su propia skill; aprobar una versión no afecta a las demás | Fase 7 y decisión 3 |

En paralelo y sin decisiones externas: **fijar la clave pública por nombre** en la CLI (guardar la clave de la primera instalación y rechazar un cambio salvo confirmación explícita). Protege aunque el registry esté comprometido.

Archivos nuevos: `auth/*`, `db/migrations/*`, `repositories/postgres.ts`, `tests/identity.test.mjs`. Modificados: `server.ts`, `package.json`/lock, `.env.example` (nombres sin valores), docs. La CLI solo cambia si cambia un contrato o para fijar la clave.

## Pruebas obligatorias
No autenticado 401; autenticado OK; callback inválido; state/nonce incorrectos; sesión expirada/revocada; workspace ajeno 404; sin membresía; rol insuficiente 403; API key inválida/revocada/expirada 401; workspace inactivo 403; reintento de workspace idempotente; dos usuarios mismo slug (201/409); aislamiento entre workspaces; publish con key real acuñada por owner; logs sin secretos.

## Aceptación y rollback
Aceptación: suite completa verde + flujo manual en staging con proveedor real. Rollback: feature flag `IDENTITY_ENABLED=false` vuelve a `501` sin borrar datos; migraciones aditivas no se revierten destructivamente.
Riesgos: lock-in IdP, reloj/JWKS, cookies entre dominios, coste DB. Ninguna fase se declara producción por estar documentada.
