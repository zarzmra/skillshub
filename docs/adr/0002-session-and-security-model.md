# ADR-0002: Sesiones, cookies y seguridad

Estado: aceptado como especificación de Fase 0; implementación pendiente.

## Decisiones
- **Sesión opaca en servidor** (token aleatorio, hash en PostgreSQL) en vez de JWT en cookie: revocación inmediata y sin claims obsoletos. Desventaja: lectura DB por petición (aceptable; cache corta opcional).
- **Cookie** `__Host-skillshub_session; HttpOnly; Secure; SameSite=Lax; Path=/`; absoluta 7 días, inactividad 24 h, rotación tras login. El prefijo `__Host-` exige HTTPS, `Path=/` y ausencia de atributo `Domain`.
- **CSRF**: token aleatorio por sesión, guardar su hash, enviarlo en header + validar Origin/Sec-Fetch-Site en mutaciones con cookie. Comparar en tiempo constante. Bearer API keys exentas de CSRF, no de autorización.
- **Autenticación ≠ autorización**: OIDC prueba quién eres; `workspace_members` decide qué puedes. Ningún id del body autoriza.
- **Aislamiento**: toda consulta de workspace filtra por membresía; ajeno = 404.
- **PostgreSQL**: conexión por `DATABASE_URL` de entorno con TLS según proveedor, pool acotado, migraciones versionadas aditivas; el servidor en memoria actual se sustituye por repositorios, no se mezcla estado.
- **Secretos**: solo entorno/gestor; redacción en logs; API keys hasheadas con prefijo, una sola presentación. Nunca registrar cookies, Authorization, códigos OAuth, tokens, verifier ni claves.

## Cifrado de intentos OIDC y rotación

El `code_verifier` debe cifrarse en reposo con AES-256-GCM. La clave activa es de 32 bytes aleatorios y se obtiene exclusivamente de un gestor de secretos o variable protegida; no se genera silenciosamente al arrancar, no se hardcodea, no se deriva de `DATABASE_URL` y no existe default. La configuración contiene un identificador de clave activa y un keyring explícito `key_id → key`; cada fila de `oidc_attempts` almacena `encryption_key_id`, nonce/IV único, ciphertext y tag. No reutilizar nonce con la misma clave.

Para rotar: desplegar primero la nueva clave manteniendo temporalmente la anterior disponible para descifrado; cambiar `active_key_id` para nuevos intentos; esperar a que expiren (máximo 10 minutos) o eliminar de forma segura todos los intentos asociados a la clave anterior; después retirar esa clave. Si falta la clave activa, el login falla cerrado con error de configuración 503 antes de guardar intento. Si falta una clave histórica, el callback invalida ese intento y exige iniciar login de nuevo. No hay fallback a texto plano, memoria ni clave fija.

## Alternativas descartadas

JWT stateless (revocación débil), sesiones en memoria (no escala ni sobrevive reinicio), contraseña propia (superficie de riesgo innecesaria), clave maestra/global hardcodeada (prohibida).

## Riesgos y mitigaciones

- Robo de cookie: HttpOnly/Secure, rotación y revocación.
- CSRF: token + Origin/Sec-Fetch-Site.
- Fijación de sesión: emitir token nuevo tras autenticación y cambio de privilegios.
- Enumeración de workspaces: 404 uniforme.
- Logs con secretos: redacción probada por tests.
- Pérdida de clave de cifrado: intentos OIDC pendientes se invalidan; no afecta sesiones ya establecidas ni datos no cifrados con esa clave.
