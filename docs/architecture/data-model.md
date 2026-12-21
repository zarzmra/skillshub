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
- `api_keys`: añadir `created_by fk users`, `expires_at timestamptz`, `scopes text[] default '{publish}'`, `last_used_at`, `label`; índice (`workspace_id, revoked_at`), prefijo único parcial entre activas. Hash SHA-256 hex único ya existe. La clave queda ligada a un único workspace.
- `audit_events(id, actor_user_id, workspace_id, event_type, payload jsonb sin secretos, created_at)` para login, workspace creado, key acuñada/revocada y cambios de membresía.
- `idempotency_records(id uuid pk, user_id fk users, operation text, idempotency_key text, request_hash text, status text check (in_progress|completed), response_status integer, response_body jsonb, resource_id uuid, created_at timestamptz, updated_at timestamptz, expires_at timestamptz, unique(user_id, operation, idempotency_key))`. Índices por `expires_at` y `resource_id`; no guardar headers sensibles ni tokens. La fila se reserva y completa dentro de la misma transacción que crea workspace + owner; si la implementación requiere transacciones separadas, deberá especificar lease, recuperación de operaciones abandonadas y protección equivalente contra doble creación antes de habilitar el endpoint.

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
