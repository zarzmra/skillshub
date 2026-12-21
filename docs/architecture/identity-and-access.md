# Identidad y acceso — arquitectura objetivo

Estado: especificación Fase 0. No implementado. Base auditada: `main` `9e596f18ad2a320d13dbda01f08a9728e1aa9548`.

## Auditoría del estado actual (evidencia)

- `packages/control-plane/src/server.ts` (304 líneas): servidor `node:http` sin framework; `createControlPlaneServer()` registra un único `router(req,res)` con comparaciones de método/ruta; entrypoint escucha `PORT` (8787). No hay middleware de sesión, cookies ni CSRF.
- Estado en memoria: `skills`/`bundles` en `Map` por `nombre\0versión`, `workspaces` en `Map` solo sembrado por código (`seedWorkspaces`/`seedSkills`); el entrypoint no siembra nada. Reiniciar borra todo.
- API keys: `requireApiKey()` toma `Authorization: Bearer`, calcula SHA-256 y compara en tiempo constante contra `apiKeyHashes` en memoria. No hay prefijo, expiración, revocación, `last_used_at` ni vínculo a usuario; como ninguna clave puede acuñarse por HTTP, publish queda bloqueado en la práctica.
- Publicación: valida nombre/SemVer, firma Ed25519 del manifiesto v2, rutas seguras, hash/tamaño por archivo e integridad del bundle; versión inmutable (`409`); queda `pending`.
- `501 authentication_not_available` sin crear estado: `POST /v1/workspaces`, `POST /v1/workspaces/:id/api-keys`, `POST /v1/activation`, `POST /v1/forks`, `POST /v1/invites`, `POST /v1/workspaces/:id/rollback`, `POST /v1/billing/checkout`, `GET /v1/metrics`, `POST /v1/skills/:slug/approval`. Identificadores del body se ignoran.
- Lecturas públicas con CORS `*`: `GET /healthz`, `GET /v1/registry/skills*`. Badge `GET /w/:id/badge` sin reflejar HTML.
- `db/schema.sql`: 10 tablas, pero ningún código lo usa; no hay driver PostgreSQL en `package.json` (solo `commander`, `tsx`, `typescript`, `@types/node`). `docker-compose.yml` exige `DATABASE_URL`/`ENCRYPTION_KEY`/`STRIPE_SECRET_KEY` que el servidor nunca lee: incompatibilidad documento/infra vs código.
- CLI (`packages/cli/src/index.ts`): `SKILLSHUB_API_KEY` por entorno para publish; ante `501` conserva install/fork local y avisa.
- Pruebas: `tests/mvp.test.mjs` + `tests/cli.test.mjs` (21) protegen publish firmado, inmutabilidad, `@latest`, bloqueo 501, badge, integridad, traversal y rollback local. Ninguna prueba de identidad: no existe.
- Infraestructura verificada: Dockerfile node:22-alpine, CI GitHub Actions (lint/build/test). No se verificó PostgreSQL conectado, proveedor OIDC, dominio de producción ni secretos: son decisiones pendientes, no hechos.

## Flujo objetivo

Usuario → OIDC (Authorization Code + PKCE) → callback → sesión servidor → workspace → membresía `owner` → API key → publicación autenticada.

```mermaid
sequenceDiagram
  participant B as Navegador
  participant S as Control plane
  participant IdP as Proveedor OIDC
  participant DB as PostgreSQL
  B->>S: GET /auth/login?return_to=/...
  S->>DB: guarda state, nonce, code_verifier (hash, TTL 10m)
  S-->>B: 302 al IdP (PKCE S256, state, nonce)
  B->>IdP: autentica
  IdP-->>B: 302 /auth/callback?code&state
  B->>S: GET /auth/callback
  S->>IdP: token exchange (code + code_verifier)
  S->>S: valida firma JWKS, iss, aud, exp, nonce
  S->>DB: upsert external_identity (issuer,subject), crea sesión
  S-->>B: Set-Cookie sesión opaca + CSRF; 302 return_to
```

```mermaid
flowchart LR
  Req[Petición] --> Auth{¿Sesión o API key válida?}
  Auth -- no --> E401[401]
  Auth -- sí --> Member{¿Membresía en workspace?}
  Member -- no --> E404[404 sin filtrar existencia]
  Member -- sí --> Role{¿Rol suficiente?}
  Role -- no --> E403[403]
  Role -- sí --> Op[Operación + auditoría]
```

## Reglas normativas

1. OIDC Authorization Code Flow con PKCE S256 obligatorio; `state` y `nonce` aleatorios ≥128 bits, uso único, TTL 10 min, guardados hasheados.
2. Validar ID token: firma contra JWKS del issuer (cache con rotación), `iss` exacto configurado, `aud` = client_id, `exp`/`iat` con skew ≤60 s, `nonce` igual al emitido. Nunca confiar en claims de rol del cliente.
3. Identidad interna = par (`issuer`,`subject`) único; el correo es atributo mutable, jamás clave de vinculación. Vincular otra identidad exige sesión activa + reautenticación.
4. Sesión: token opaco ≥256 bits, solo su SHA-256 en DB; cookie `__Host-skillshub_session`, `HttpOnly; Secure; SameSite=Lax; Path=/`; expiración absoluta 7 días, inactividad 24 h; revocación inmediata en logout y al desactivar usuario; rotar tras login y cambio de privilegios.
5. CSRF: toda mutación con cookie exige header `X-CSRF-Token` (token por sesión, comparación constante) y chequeo `Origin`/`Sec-Fetch-Site`; API keys Bearer están exentas de CSRF pero no de autorización.
6. Workspace: creación atómica en una transacción (workspace + membresía `owner` del usuario autenticado); slug único; `Idempotency-Key` opcional para reintentos seguros.
7. Autorización siempre derivada de sesión/API key + `workspace_members` en PostgreSQL. `userId`/`ownerId`/`reviewerId`/`workspaceId` del body nunca autorizan; el workspace de la ruta solo selecciona, la membresía decide.
8. API keys: formato `sk_live_<prefix8>_<secreto≥32 bytes base64url>`; se guarda prefijo visible + SHA-256 del token completo; se muestra una sola vez; expiración opcional, revocación inmediata, `last_used_at` actualizado con throttle; alcance fijo inicial `publish` del workspace.
9. Logs: redactar `Authorization`, cookies, tokens, códigos OIDC y claves; nunca registrar el token completo ni el `code`.
10. Límites de confianza: navegador no confiable; IdP confiable solo para identidad; PostgreSQL es la fuente de autorización; la CLI solo posee la API key del usuario.

## Componentes y responsabilidades

| Componente | Responsabilidad |
|---|---|
| `auth/oidc` | discovery, PKCE, callback, validación de tokens |
| `auth/session` | crear/validar/revocar sesiones, cookie, CSRF |
| `auth/authorize` | membresía y rol por workspace |
| `workspaces` | creación atómica, listado propio |
| `api-keys` | acuñar/listar metadatos/revocar |
| `publish` | exige API key válida + workspace activo (contrato actual intacto) |

## Decisiones pendientes (datos que faltan)

Proveedor OIDC concreto y dominio de producción (ver ADR-0001), proveedor PostgreSQL y cadena de conexión por entorno, política de registro abierto vs invitación, roles más allá de owner/reviewer/member. Sin esos datos no se implementa.

## Criterios de aceptación verificables

Callback con state/nonce inválidos → 400 sin sesión; sesión expirada/revocada → 401; workspace ajeno → 404; rol insuficiente → 403; API key revocada/expirada → 401 en publish; reintento de creación con misma `Idempotency-Key` → mismo workspace; dos usuarios no pueden reclamar el mismo slug (uno 201, otro 409).
