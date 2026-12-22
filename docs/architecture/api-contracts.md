# Contratos HTTP — identidad y acceso

Estado: especificación, sin implementar. Errores JSON `{error, detail?}` como hoy. Mutaciones con cookie exigen `X-CSRF-Token`; sin sesión `401 authentication_required`; workspace ajeno o inexistente `404 workspace_not_found` (no filtrar); rol insuficiente `403 insufficient_role`.

## Rutas

### `GET /auth/login?return_to=/ruta`
Pública. Valida `return_to` local (sin `//` ni esquema). Crea intento OIDC y responde `302` al IdP con PKCE S256, state y nonce. Errores: `400 invalid_return_to`, `503 identity_provider_unavailable`. Si no está disponible la clave de cifrado de intentos, falla cerrado con `503 identity_configuration_unavailable`; no crea un intento incompleto.

### `GET /auth/callback?code&state`
Pública con intento válido. Intercambia código, valida ID token (firma/iss/aud/exp/nonce), upsert identidad (`issuer,subject`), crea sesión, `Set-Cookie` y `302` a `return_to`. Errores: `400 invalid_state|invalid_nonce|invalid_code`, `401 identity_rejected`, `503`. El intento se consume atómicamente una sola vez antes de intercambiar el código; un reintento con mismo code/state devuelve `400` sin segunda sesión. Si no puede descifrarse el verifier por falta de clave/versión, se invalida el intento y se requiere iniciar login de nuevo.

### `POST /auth/logout`
Sesión + CSRF. Revoca la sesión actual, limpia cookie. `204`. Idempotente: sin sesión también `204`.

### `GET /v1/session`
Sesión. `200 {user:{id,email,name}, workspaces:[{id,slug,name,role}]}`. Sin sesión `401`.

### `POST /v1/workspaces`
Sesión + CSRF. Body `{slug,name}`; header `Idempotency-Key` obligatorio (16–128 caracteres ASCII visibles, sin espacios de control; rechazar ausente/malformado con `400 idempotency_key_required|invalid_idempotency_key`). Crea workspace + membresía owner atómicamente. `201 {workspace}`; slug tomado `409 slug_taken`; body inválido `400`. La clave se limita a usuario autenticado y operación `POST /v1/workspaces`; no se comparte entre usuarios u operaciones.

- Mismo usuario + operación + clave + mismo cuerpo canónico: devolver exactamente el status y JSON originales, sin repetir efectos.
- Misma combinación de usuario + operación + clave con cuerpo distinto: `409 idempotency_key_reused`.
- Solicitud simultánea aún en curso con esa clave: esperar la transacción o responder `409 idempotency_request_in_progress` con `Retry-After`; nunca crear un segundo workspace.
- Registros completados expiran a las 24 horas. No reutilizar una clave mientras su registro esté vigente.

### `GET /v1/workspaces`
Sesión. `200 {items:[...]}` solo membresías propias.

### `POST /v1/workspaces/:id/api-keys`
Sesión + CSRF + rol `owner` del workspace indicado. Body `{label, expires_at?}`. `201 {apiKey:{id,prefix,label,expires_at}, token}` — token visible solo aquí. Ajeno `404`, no owner `403`. La key se crea ligada exactamente al workspace de la ruta; nunca aceptar `workspace_id` del body como autoridad.

### `GET /v1/workspaces/:id/api-keys`
Sesión + membresía del workspace de la ruta. `200 {items:[{id,prefix,label,created_at,last_used_at,expires_at,revoked_at}]}` sin hash ni token. Una key de otro workspace jamás aparece.

### `DELETE /v1/workspaces/:id/api-keys/:keyId`
Sesión + CSRF + rol `owner`. La operación debe filtrar simultáneamente por `workspace_id` de ruta y `key_id`; no basta con buscar solo por key id. Revoca. `204`; ya revocada `204` (idempotente); ajena o key perteneciente a otro workspace `404`.

### `POST /v1/registry/skills` (publicación existente)
Bearer API key válida y no expirada/revocada, con scope `publish`. La autenticación de la key resuelve un único `workspace_id`; la operación de publicación usa ese workspace del contexto autenticado y nunca acepta un workspace alterno del payload para cambiar el tenant. Si el endpoint recibe un workspace/owner explícito por compatibilidad, debe coincidir exactamente con el workspace de la key; de lo contrario `404` uniforme. Toda lectura/escritura de recursos relacionados filtra por ese workspace. Key de workspace A no puede crear, leer, reemplazar, aprobar ni modificar recursos de workspace B. Scope ausente/revocado/expirado → `401 invalid_api_key`; scope insuficiente → `403 insufficient_scope`.

### Existente, sin cambio de contrato
Las demás rutas `501` solo se habilitan cuando su autorización exista. Approval exigirá maintainer autenticado distinto del owner y membresía comprobada en el mismo workspace.

## Matriz mínima de aislamiento y autorización

| Caso | Resultado esperado |
|---|---|
| Sin sesión en ruta protegida | 401 |
| Usuario autenticado sin membresía | 404 |
| Miembro sin rol requerido | 403 |
| Owner del workspace A opera sobre key/recurso B | 404, sin mutación |
| API key A publica dentro de A con scope publish | permitido |
| API key A intenta seleccionar o modificar B | 404, sin mutación |
| Key expirada o revocada | 401 |
| Key válida de un workspace inactivo | `403 workspace_inactive`, sin mutación |
| Scope insuficiente | 403 |

## Criterios de aceptación por ruta

Cada ruta se prueba: sin autenticación, autenticado sin membresía, miembro sin rol, owner, reintento y recurso ajeno, con los códigos anteriores y sin efectos en DB en los rechazos. La suite debe incluir dos workspaces y dos API keys distintas, intentar operaciones cruzadas en ambos sentidos, verificar que no se filtran datos y confirmar que la DB no cambia tras los rechazos.
