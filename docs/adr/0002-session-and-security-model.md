# ADR-0002: Sesiones, cookies y seguridad

## Decisiones
- **Sesión opaca en servidor** (token aleatorio, hash en PostgreSQL) en vez de JWT en cookie: revocación inmediata y sin claims obsoletos. Desventaja: lectura DB por petición (aceptable; cache corta opcional).
- **Cookie** `__Host-…; HttpOnly; Secure; SameSite=Lax; Path=/`; absoluta 7 días, inactividad 24 h, rotación tras login.
- **CSRF**: token por sesión en header + Origin/Sec-Fetch-Site en mutaciones con cookie. Bearer API keys exentas de CSRF.
- **Autenticación ≠ autorización**: OIDC prueba quién eres; `workspace_members` decide qué puedes. Ningún id del body autoriza.
- **Aislamiento**: toda consulta de workspace filtra por membresía; ajeno = 404.
- **PostgreSQL**: conexión por `DATABASE_URL` de entorno con TLS según proveedor, pool acotado, migraciones versionadas aditivas; el servidor en memoria actual se sustituye por repositorios, no se mezcla estado.
- **Secretos**: solo entorno/gestor; redacción en logs; API keys hasheadas con prefijo, una sola presentación.

## Alternativas descartadas
JWT stateless (revocación débil), sesiones en memoria (no escala ni sobrevive reinicio), contraseña propia (superficie de riesgo innecesaria), clave maestra/global (prohibida).

## Riesgos
Robo de cookie (mitiga HttpOnly/Secure/rotación), CSRF (token+Origin), fijación de sesión (rotar), enumeración de workspaces (404 uniforme), logs con secretos (redacción probada).
