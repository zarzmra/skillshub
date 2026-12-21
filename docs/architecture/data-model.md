# Modelo de datos — identidad y acceso

Estado: propuesta. `db/schema.sql` no se modifica en Fase 0.

## Esquema actual y huecos

Existen `users` (con `oauth_provider`/`oauth_subject` sin unicidad), `workspaces` (`owner_id` directo), `workspace_members`, `skills`, `skill_versions`, `workspace_skills`, `encrypted_secrets`, `api_keys` (prefijo+hash, sin expiración ni creador), `approvals`, `viral_events`. Faltan: identidades externas normalizadas, sesiones, intentos OIDC, expiración de API keys, auditoría de identidad. Incompatibilidades: el código no usa ninguna tabla; `skills.slug` único impide el modelo nombre+versión del código solo si se mapea mal (versiones van en `skill_versions`, correcto); `workspaces.owner_id` duplica la membresía owner (fuente de verdad única: `workspace_members`).

## Modelo propuesto (migraciones aditivas)

```mermaid
erDiagram
  users ||--o{ external_identities : tiene
  users ||--o{ sessions : tiene
  users ||--o{ workspace_members : pertenece
  workspaces ||--o{ workspace_members : tiene
  workspaces ||--o{ api_keys : posee
  users ||--o{ api_keys : crea
```

- `users`: conservar; añadir `status text check (active|disabled) default active`, `updated_at`. `email` deja de ser identidad: mantener único solo si el proveedor lo verifica; si no, quitar unicidad en migración posterior con datos revisados.
- `external_identities(id uuid pk, user_id fk users, issuer text, subject text, email_at_link text, created_at, last_login_at, unique(issuer,subject), index(user_id))`. Sustituye a futuro `users.oauth_*` (deprecar, no borrar en la misma migración).
- `sessions(id uuid pk, user_id fk, token_hash text unique, csrf_hash text, created_at, last_seen_at, expires_at, revoked_at, user_agent_hash text, index(user_id), index(expires_at))`.
- `oidc_attempts(id uuid pk, state_hash text unique, nonce_hash text, code_verifier_encrypted bytea, return_to text, expires_at, consumed_at)` — o almacén efímero equivalente; nunca en cookie sin firmar.
- `workspaces`: conservar; `owner_id` se mantiene solo como compatibilidad y se deja de escribir cuando `workspace_members` sea la fuente; slug único ya existe.
- `workspace_members`: conservar PK compuesta y roles `owner|reviewer|member`; añadir índice `(user_id)`. Invariante: todo workspace tiene ≥1 owner (trigger o chequeo transaccional al quitar/degradar).
- `api_keys`: añadir `created_by fk users`, `expires_at timestamptz`, `scopes text[] default {publish}`, índice `(workspace_id, revoked_at)`, prefijo único parcial entre activas. Hash SHA-256 hex único ya existe.
- `audit_events(id, actor_user_id, workspace_id, event_type, payload jsonb sin secretos, created_at)` para login, workspace creado, key acuñada/revocada.

## Reglas

- Eliminación: desactivar usuario revoca sesiones y bloquea login; no borrar en cascada workspaces con otros miembros; API keys creadas por usuario desactivado se revocan si era único owner.
- Cardinalidades: usuario 1—N identidades/sesiones/membresías; workspace 1—N miembros/keys.
- Migraciones: aditivas, transaccionales, con rollback documentado; backfill de `oauth_*` a `external_identities` solo si existen filas reales (hoy no hay DB conectada verificada).
- Concurrencia: unicidad de slug y de `(issuer,subject)` resuelven carreras; creación de workspace + owner en una transacción.

## Criterios de aceptación

Insertar dos identidades con mismo `(issuer,subject)` falla; sesión revocada no autentica; quitar el último owner falla; API key expirada/revocada no publica; reintento idempotente no duplica workspace.
