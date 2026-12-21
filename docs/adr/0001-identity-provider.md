# ADR-0001: Proveedor de identidad OIDC

Estado: recomendación condicionada. No hay proveedor, dominio ni cuenta verificados en el repo; no se inventa una elección.

## Contexto
Hoy no existe identidad: mutaciones `501`, API keys inacuñables. Se necesita OIDC estándar sin atar el producto a un vendor.

## Alternativas
1. **GitHub OAuth/OIDC**: audiencia dev, fricción baja; subject estable; pero no es OIDC completo en todos los flujos y excluye a quien no usa GitHub.
2. **Google OIDC**: OIDC completo, discovery/JWKS estándar; dependencia de cuenta Google.
3. **Proveedor gestionado (Auth0/Clerk/WorkOS)**: rápido, coste y lock-in, contradice $0 inicial.
4. **Autoalojado (Keycloak/Zitadel)**: control total, operación y seguridad propias: demasiado para MVP.

## Decisión condicionada
Implementar contra OIDC genérico (discovery + JWKS, PKCE) configurable por `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (secreto solo en entorno), `OIDC_REDIRECT_URI`. Proveedor inicial recomendado: el que zarzmra ya tenga con dominio verificado; si ninguno, Google OIDC por estándar completo y coste cero, dejando GitHub como segundo proveedor posterior vía `external_identities`.

## Consecuencias
Ventajas: portable, identidad `(issuer,subject)` estable. Riesgos: configuración de redirect URIs por entorno, rotación JWKS, dependencia del proveedor. Pendiente: elegir proveedor, dominio y registrar la app (fuera de esta fase).
