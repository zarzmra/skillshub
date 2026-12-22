# Modelo de datos — identidad y acceso

Estado: propuesta. `db/schema.sql` no se modifica en Fase 0.

## Esquema actual y huecos

Existen `users` (con `oauth_provider`/`oauth_subject` sin unicidad), `workspaces` (`owner_id` directo), `workspace_members`, `skills`, `skill_versions`, `workspace_skills`, `encrypted_secrets`, `api_keys` (prefijo+hash, sin expiración ni creador), `approvals`, `viral_events`. Faltan: identidades externas normalizadas, sesiones, intentos OIDC, expiración de API keys, auditoría de identidad e idempotencia HTTP. Incompatibilidades: el código no usa ninguna tabla; `skills.slug` único impide el modelo nombre+versión del código solo si se mapea mal (versiones van en `skill_versions`, correcto); `workspaces.owner_id` duplica la membresía owner.

## Modelo propuesto (migraciones aditivas)

```mermaid
erDiagram
  users ||--o{ external_identities : tiene
  users ||--o{ sessions : tiene
  users ||--o{ workspace_members : pertenece
  workspaces ||--o{ workspace_members : tiene
  workspaces ||--o{ api_keys : posee
  users ||--o{ api_keys : crea
  users ||--o{ idempotency_records : solicita
  workspaces ||--o{ idempotency_records : resultado
```

- `users`: conservar; añadir `status text check (active|disabled) default active`, `updated_at`. `email` deja de ser identidad: mantener único solo si el proveedor lo verifica; si no, quitar unicidad en migración posterior con datos revisados.
- `external_identities(id uuid pk, user_id fk users, issuer text, subject text, email_at_link text, created_at, last_login_at, unique(issuer,subject), index(user_id))`. Sustituye a futuro `users.oauth_*` (deprecar, no borrar en la misma migración).
- `sessions(id uuid pk, user_id fk, token_hash text unique, csrf_hash text, created_at, last_seen_at, expires_at, revoked_at, user_agent_hash text, index(user_id), index(expires_at))`.
- `oidc_attempts(id uuid pk, state_hash text unique, nonce_hash text, code_verifier_ciphertext bytea, code_verifier_nonce bytea, code_verifier_tag bytea, encryption_key_id text, return_to text, expires_at, consumed_at)`. El cifrado y rotación de claves se rige por `identity-and-access.md`; no se admite clave por defecto.
- `workspaces`: conservar `owner_id` durante transición; no declararlo descartado ni dejar de escribirlo hasta completar backfill y verificación descritos abajo. Después, `workspace_members` será la única fuente de verdad de ownership; la columna se elimina en una migración posterior, nunca en la misma migración del backfill.
- `workspace_members`: conservar PK compuesta y roles `owner|reviewer|member`; añadir índice (`user_id`). Invariante: todo workspace activo tiene al menos un owner; validarlo transaccionalmente al crear, quitar o degradar membresías, bloqueando la fila de workspace para evitar carreras.
- `api_keys`: ya tiene `label` y `last_used_at`; añadir `created_by fk users`, `expires_at timestamptz`, `scopes text[] default '{publish}'`; índice (`workspace_id, revoked_at`), prefijo único parcial entre activas. Hash SHA-256 hex único ya existe. La clave queda ligada a un único workspace.
- `audit_events(id, actor_user_id, workspace_id, event_type, payload jsonb sin secretos, created_at)` para login, workspace creado, key acuñada/revocada y cambios de membresía.
- `idempotency_records(id uuid pk, user_id fk users, operation text, idempotency_key text, request_hash text, status text check (in_progress|completed), response_status integer, response_body jsonb, resource_id uuid, created_at timestamptz, updated_at timestamptz, expires_at timestamptz, unique(user_id, operation, idempotency_key))`. Índices por `expires_at` y `resource_id`; no guardar headers sensibles ni tokens. La fila se reserva y completa dentro de la misma transacción que crea workspace + owner; si la implementación requiere transacciones separadas, deberá especificar lease, recuperación de operaciones abandonadas y protección equivalente contra doble creación antes de habilitar el endpoint.

## Registry: correcciones necesarias antes de conectar

Propuesta, no aplicada. El esquema actual no representa lo que el registry ya garantiza en memoria; la evidencia está en el [plan de fases](../implementation/identity-phase-plan.md).

- `skill_versions`: añadir `status skill_status not null default 'pending'`, `score numeric(5,2) not null default 0`, `published_by_workspace_id fk workspaces` y `sequence bigint generated always as identity` (el selector `latest` depende del orden de publicación y `created_at` puede empatar). El estado que decide si una versión se instala es este. `skills.status` y `skills.score` se dejan de leer y se eliminan en una migración posterior; el estado nunca se copia a versiones existentes, porque eso aprobaría versiones no revisadas.
- `skill_versions.manifest`: cambiar de `jsonb` a `signed_payload bytea`, los bytes exactos que cubre la firma. Si hace falta consultar campos, una columna `jsonb` aparte y derivada, nunca la fuente de lo que se sirve.
- `skill_versions.content bytea null`: el JSON exacto de `files` (ruta y base64), nulo en manifiestos v1. En la misma fila que la versión: se guarda en la misma operación, conserva el orden, queda cubierto por el mismo trigger y no necesita un índice por ruta. Una tabla de archivos aparte permitiría añadir filas a una versión ya publicada.
- `skills`: añadir `workspace_id fk workspaces on delete restrict` (dueño del nombre) y permitir `repository_url` nulo. El dueño se asigna con `insert ... on conflict (slug) do nothing`; después, `update skills set workspace_id = $1 where slug = $2 and workspace_id is null` cubre un nombre inicial sin dueño, y se relee con la fila bloqueada, todo en la misma transacción. Así dos workspaces no pueden quedarse con el mismo nombre.
- `workspaces`: usar `slug` como identificador externo de los workspaces actuales (sus ids no son UUID), añadir `active boolean not null default false` (sin él, sus API keys no publican; se comprueba al autenticar y otra vez, con la fila bloqueada, en la transacción que publica) y permitir `owner_id` nulo hasta la fase 5. Un workspace sin owner no puede tener API keys acuñadas por HTTP.
- Inmutabilidad en la base: en `skill_versions` un trigger rechaza `DELETE` y todo `UPDATE` que cambie cualquier columna que no sea `status` o `score`; en `skills`, todo `UPDATE` de `slug` y todo cambio de `workspace_id` que no sea de nulo a un valor. Se escriben como lista de lo permitido, para que una columna nueva quede protegida. `skill_versions.skill_id` pasa de `on delete cascade` a `on delete restrict`. Un trigger de fila no ve `TRUNCATE`: el rol de la aplicación no es dueño de las tablas ni tiene ese permiso.
- `approvals`: reemplazar `skill_id` y `version` por `skill_version_id fk skill_versions on delete restrict`. Con los dos, una aprobación podría apuntar a una skill distinta de la de su versión.
- Conservación: `approvals`, `audit_events` y `viral_events` usan `on delete restrict`; un workspace con historial se desactiva, no se borra.
- Las tres skills iniciales no tienen firma y `signature`, `public_key` y `sha256` son obligatorios: no se migran. Se publican de nuevo, firmadas.

Límites que la base necesita y el servidor ya aplica: versiones de hasta 128 caracteres (los índices de PostgreSQL no admiten entradas de más de unos 2700 bytes) y ningún carácter NUL en los textos.

## Transición segura de ownership

La documentación actual no demuestra si existe una base desplegada ni si contiene workspaces. Por tanto, no se asume que `owner_id` esté vacío ni que pueda eliminarse.

1. Inspeccionar primero el esquema y datos reales en cada entorno: workspaces sin `owner_id`, memberships sin fila, owners duplicados, usuarios inexistentes, múltiples owners y discrepancias entre `owner_id` y rol `owner`. Generar reporte de solo lectura y respaldar la base.
2. Añadir restricciones/índices compatibles sin borrar ni cambiar el significado de columnas existentes. No imponer todavía unicidad de owner si los datos actuales no la cumplen.
3. Backfill idempotente: cuando `owner_id` sea válido y no exista membership equivalente, insertar `workspace_members(role='owner')`; cuando exista membership owner distinto, registrar conflicto para resolución manual. No sobrescribir automáticamente un owner distinto ni elegir por fecha.
4. Para workspace sin `owner_id` pero con exactamente un miembro owner válido, documentar la discrepancia y reconciliarla mediante operación revisada; con cero o varios owners, bloquear migración de ownership de ese workspace hasta resolución explícita.
5. Validar invariantes después del backfill: cada workspace tiene ≥1 owner válido, cada owner referencia usuario existente, membresías únicas, y ninguna fila contradictoria sin resolver. Comparar conteos y exportar reporte antes/después.
6. Desplegar lectura de autorización basada en `workspace_members`; durante ventana de compatibilidad, toda escritura de ownership actualiza ambas representaciones en una sola transacción y comprueba igualdad. Mantener `owner_id` como dato legado, no como autorización.
7. Solo tras confirmar que todos los entornos están migrados, métricas estables y ningún código lee/escribe `owner_id`, proponer una migración separada para eliminarlo. Requiere backup probado y plan de rollback; no forma parte de Fase 0 ni se ejecuta automáticamente.

## Reglas

- Desactivar usuario revoca sesiones y bloquea login; no borrar en cascada workspaces con otros miembros. Revocar API keys del usuario solo si una política explícita determina que deben revocarse; no inferir que todas las keys del workspace pertenecen a su creador.
- Cardinalidades: usuario 1—N identidades/sesiones/membresías/solicitudes idempotentes; workspace 1—N miembros/keys.
- Migraciones: aditivas, transaccionales, con rollback documentado; backfill de `oauth_*` a `external_identities` solo si existen filas reales. No ejecutar migraciones sin inventario y backup verificado.
- Concurrencia: unicidad de slug y de (`issuer`,`subject`) resuelven carreras; creación de workspace + owner + idempotency record se realiza atómicamente.
- Expiración idempotente: limpiar registros `completed` expirados mediante tarea periódica; nunca borrar `in_progress` sin comprobar lease/estado de transacción. La clave no es global: el mismo valor puede usarse por otro usuario u operación sin colisión.

## Criterios de aceptación

Insertar dos identidades con mismo (`issuer`,`subject`) falla; sesión revocada no autentica; quitar/degradar el último owner falla incluso bajo concurrencia; API key expirada/revocada no publica; misma idempotency key y mismo request devuelve la respuesta original sin duplicar; misma clave con request distinto devuelve 409; dos operaciones concurrentes con la misma clave producen un solo workspace; backfill repetido no duplica memberships y conflictos quedan reportados sin sobrescritura.
