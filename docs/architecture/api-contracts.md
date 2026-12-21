# Contratos HTTP — identidad y acceso

Estado: especificación, sin implementar. Errores JSON `{error, detail?}` como hoy. Mutaciones con cookie exigen `X-CSRF-Token`; sin sesión `401 authentication_required`; workspace ajeno o inexistente `404 workspace_not_found` (no filtrar); rol insuficiente `403 insufficient_role`.

## Rutas

### `GET /auth/login?return_to=/ruta`
Pública. Valida `return_to` local (sin `//` ni esquema). Crea intento OIDC y responde `302` al IdP con PKCE S256, state y nonce. Errores: `400 invalid_return_to`, `503 identity_provider_unavailable`.

### `GET /auth/callback?code&state`
Pública con intento válido. Intercambia código, valida ID token (firma/iss/aud/exp/nonce), upsert identidad `(issuer,subject)`, crea sesión, `Set-Cookie` y `302` a `return_to`. Errores: `400 invalid_state|invalid_nonce|invalid_code`, `401 identity_rejected`, `503`. Reintento con mismo code/state: `400` (uso único), sin segunda sesión.

### `POST /auth/logout`
Sesión + CSRF. Revoca la sesión actual, limpia cookie. `204`. Idempotente: sin sesión también `204`.

### `GET /v1/session`
Sesión. `200 {user:{id,email,name}, workspaces:[{id,slug,name,role}]}`. Sin sesión `401`.

### `POST /v1/workspaces`
Sesión + CSRF. Body `{slug,name}`; header opcional `Idempotency-Key`. Crea workspace + membresía owner atómicamente. `201 {workspace}`; slug tomado `409 slug_taken`; inválido `400`; reintento con misma clave devuelve el mismo `201`/recurso.

### `GET /v1/workspaces`
Sesión. `200 {items:[...]}` solo membresías propias.

### `POST /v1/workspaces/:id/api-keys`
Sesión + CSRF + rol `owner`. Body `{label, expires_at?}`. `201 {apiKey:{id,prefix,label,expires_at}, token}` — token visible solo aquí. Ajeno `404`, no owner `403`.

### `GET /v1/workspaces/:id/api-keys`
Sesión + membresía. `200 {items:[{id,prefix,label,created_at,last_used_at,expires_at,revoked_at}]}` sin hash ni token.

### `DELETE /v1/workspaces/:id/api-keys/:keyId`
Sesión + CSRF + owner. Revoca. `204`; ya revocada `204` (idempotente); ajena `404`.

### Existente, sin cambio de contrato
`POST /v1/registry/skills` sigue exigiendo Bearer válido (`401 invalid_api_key`); con identidad, la key resuelve workspace y alcance `publish`. Lecturas públicas y `501` restantes se habilitan solo cuando su autorización exista; approval exigirá maintainer autenticado distinto del owner.

## Criterios de aceptación por ruta

Cada ruta se prueba: sin autenticación, autenticado sin membresía, miembro sin rol, owner, reintento y recurso ajeno, con los códigos anteriores y sin efectos en DB en los rechazos.
