# Plan de implementación — fase identidad

Precondición: proveedor OIDC y PostgreSQL decididos (ADR-0001), dominio y redirect URIs registrados, secretos solo en entorno.

## Secuencia
1. **Persistencia**: driver PostgreSQL (dependencia nueva a aprobar, p. ej. `pg`), pool, migraciones aditivas (`external_identities`, `sessions`, `oidc_attempts`, columnas en `api_keys`/`users`), repositorios; registry en memoria se migra o se declara efímero explícitamente.
2. **OIDC**: `packages/control-plane/src/auth/oidc.ts` (discovery, PKCE, callback, JWKS), rutas `/auth/login|callback|logout`, `GET /v1/session`.
3. **Sesión/CSRF**: `auth/session.ts`, middleware en el router actual sin reescribir rutas públicas.
4. **Workspaces/keys**: habilitar `POST/GET /v1/workspaces`, `POST/GET/DELETE …/api-keys` según contratos; retirar sus `501`.
5. **Publish**: resolver API key en DB (prefijo+hash, expiración/revocación, alcance); resto del contrato intacto.
6. **Docs**: actualizar spec/README solo con lo verificado en vivo.

Archivos nuevos: `auth/*`, `db/migrations/*`, `repositories/*`, `tests/identity.test.mjs`. Modificados: `server.ts`, `package.json`/lock, `.env.example` (nombres sin valores), docs. No tocar CLI salvo que cambie un contrato (no debería).

## Pruebas obligatorias
No autenticado 401; autenticado OK; callback inválido; state/nonce incorrectos; sesión expirada/revocada; workspace ajeno 404; sin membresía; rol insuficiente 403; API key inválida/revocada/expirada 401; reintento de workspace idempotente; dos usuarios mismo slug (201/409); aislamiento entre workspaces; publish con key real acuñada por owner; logs sin secretos.

## Aceptación y rollback
Aceptación: suite completa verde + flujo manual en staging con proveedor real. Rollback: feature flag `IDENTITY_ENABLED=false` vuelve a `501` sin borrar datos; migraciones aditivas no se revierten destructivamente.
Riesgos: lock-in IdP, reloj/JWKS, cookies entre dominios, coste DB. Ninguna fase se declara producción por estar documentada.
