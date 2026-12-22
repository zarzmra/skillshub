# SkillsHub MVP: especificación técnica

## Alcance cerrado

El MVP contiene exactamente tres piezas: CLI open-source, registry público basado en GitHub y hosted control plane. El control plane incluye las capacidades de MCP Shield que desbloquean producción: owner + reviewer, secretos cifrados, rollback, auditoría y límites.

## Contrato de manifiesto

Manifiesto v2 (`skillshub.json`), el que genera `publish` y el único instalable:

```json
{
  "manifestVersion": 2,
  "name": "skill-name",
  "version": "1.0.0",
  "description": "Short description",
  "license": "MIT",
  "repository": "https://github.com/vendor/repo",
  "entry": "SKILL.md",
  "dependencies": ["base-skill"],
  "files": [
    { "path": "SKILL.md", "integrity": "sha256-...", "size": 1234 },
    { "path": "scripts/run.txt", "integrity": "sha256-...", "size": 56 }
  ],
  "forkedFrom": { "name": "original-skill", "version": "1.0.0", "integrity": "sha256-..." },
  "integrity": "sha256-...",
  "signature": "base64url-ed25519",
  "publicKey": "-----BEGIN PUBLIC KEY-----..."
}
```

- `files[]` lista cada archivo del bundle con su SHA-256 y tamaño. `integrity` es el SHA-256 del JSON canónico de `files[]` ordenado por ruta con la colación `en` fija (y por unidades de código si hay empate), sin depender del idioma del sistema.
- La firma Ed25519 cubre el manifiesto sin `signature` ni `publicKey` (incluidos `files`, `entry`, `forkedFrom` e `integrity`).
- `publish` sube `{ manifest, files: [{ path, contentBase64 }] }`; el servidor re-verifica firma, rutas seguras, hash y tamaño de cada archivo y la integridad del bundle antes de aceptar. Límites: 1000 archivos, 32 niveles de directorios, 1 MiB por archivo, 5 MiB por bundle, sin symlinks. También hay tipos y tamaños máximos para los campos del manifiesto (`400 invalid_manifest_field`), y `publicKey` debe ser una clave Ed25519 en SPKI PEM (`400 invalid_public_key`).
- El servidor conserva solo los campos cubiertos por la firma, más `signature` y `publicKey`; descarta los demás. Un nombre pertenece al workspace que lo publicó primero: otra clave recibe `404 skill_not_found` sin mutación.
- Skills y bundles se almacenan por nombre + versión: publicar una versión nueva nunca sustituye la anterior y una versión existente no puede sobrescribirse (`409 version_immutable`). `GET /v1/registry/skills/:slug?version=X` y `.../content?version=X` resuelven esa versión exacta; sin `version` o con `version=latest`, la política latest es la última versión aprobada o, si no hay ninguna, la última publicada. El contenido devuelto incluye nombre, versión e integridad, y la CLI exige que coincidan con el manifiesto.
- `GET /v1/registry/skills/:slug/content` devuelve el bundle solo si esa versión está `approved`. `install` y `fork` verifican firma e integridad antes de escribir nada, escriben en un directorio temporal y renombran al final; no sobrescriben un destino no vacío sin `--force`. Con `--force`, el destino anterior se mueve a un respaldo temporal y solo se elimina tras confirmar el éxito (incluida la activación); si algo falla, se restaura intacto.
- Nombre y versión: un solo formato en CLI y servidor. Nombre en minúsculas de 1 a 64 caracteres (`a-z`, `0-9`, `.`, `_`, `-`; sin `/`, sin `..`, sin empezar ni terminar en separador, sin nombres reservados de Windows como `con` o `nul`), para que nunca rompa las rutas del registry. Versión SemVer 2.0.0 estricta de hasta 128 caracteres; `latest` es solo el selector de resolución al leer y se rechaza como versión publicable (`400 invalid_skill_version`), igual que un nombre inválido (`400 invalid_skill_name`). Los manifiestos inválidos se rechazan antes de guardarse.
- Publicación: `POST /v1/registry/skills` exige `Authorization: Bearer <api-key>` válida y responde `401 invalid_api_key` sin token o con token inválido, y `403 workspace_inactive` si la clave es válida pero su workspace no está activo. La CLI lee la clave de `SKILLSHUB_API_KEY`, no la incluye en manifiesto, bundle ni logs, y solo la envía por `https` o a la propia máquina (`insecure_registry_url`). Rechaza archivos de credenciales con `credential_file_not_allowed`. Pero no existe todavía forma de obtener una clave: crear workspaces y acuñar API keys responden `501 authentication_not_available` (abajo), así que la publicación autenticada queda bloqueada en la práctica hasta implementar identidad real y creación autorizada de workspaces. Exigir el token no resuelve la autenticación. Las lecturas del registry son públicas.
- Aprobación: no existe todavía identidad autenticada de maintainer, así que `POST /v1/skills/:slug/approval` responde `501 authentication_not_available` y no cambia el estado, sin importar qué `ownerId`/`reviewerId` vengan en el body. Habilitar aprobaciones reales requiere autenticación (OAuth/sesión) y autorización comprobable de maintainer distinto del owner; hasta entonces las skills publicadas permanecen `pending` y no son instalables.
- Mutaciones bloqueadas por falta de identidad: `POST /v1/workspaces`, `POST /v1/workspaces/:id/api-keys`, `POST /v1/activation`, `POST /v1/forks`, `POST /v1/invites`, `POST /v1/workspaces/:id/rollback`, `POST /v1/billing/checkout` y `GET /v1/metrics` responden `501 authentication_not_available` sin crear estado. Ningún identificador del body (`ownerId`, `reviewerId`, `workspaceId`) se acepta como autorización y ningún workspace se crea implícitamente. No hay contraseña global, clave maestra ni credenciales por defecto para sortearlo. La CLI conserva la instalación/fork local verificada cuando el registro alojado responde `501` y avisa que no quedó registrado; cualquier otro error de activación sí revierte la instalación.
- Badge: `GET /w/:id/badge` valida el formato del id, exige que el workspace exista sin crearlo y responde `404` en caso contrario; el id nunca se refleja sin escapar en el HTML.
- CORS explícito y de solo lectura: únicamente `GET /healthz` y las lecturas `GET /v1/registry/skills*` llevan `access-control-allow-origin: *` (y su preflight `OPTIONS` solo permite `GET`). Las mutaciones no llevan cabeceras CORS; CORS no sustituye autenticación.
- `fork` copia los archivos, registra `forkedFrom` y quita `signature`/`publicKey`: la firma original no cubre el manifiesto derivado.
- Compatibilidad: los manifiestos legacy v1 (sin `manifestVersion`/`files`) siguen verificándose con su payload de firma original y pueden registrarse, pero no son instalables: no hay contenido verificable que descargar. La migración es republicar con la CLI actual (genera v2) y aprobar la nueva versión cuando exista aprobación autenticada. Las skills semilla están en ese caso.
- La versión es inmutable: publicar de nuevo exige incrementar la versión.

## CLI

| Comando | Comportamiento de aceptación |
|---|---|
| `npx skillshub install <skill>` | Obtiene el manifiesto firmado, verifica firma/integridad e instala en `.skillshub/skills/<name>`. El registro de activación responde `501` hasta que exista identidad: la instalación local se conserva y la CLI avisa que no quedó registrada. |
| `skillshub publish` | Requiere `SKILLSHUB_API_KEY` válida; crea o reutiliza una clave Ed25519 local, genera integridad SHA-256, firma y envía manifiesto + bundle al registry sin exponer la API key. El estado inicial es `pending`. |
| `skillshub fork <skill>` | Copia los archivos verificados, conserva la procedencia y quita la firma original. El registro alojado del fork responde `501` hasta que exista identidad y la CLI lo avisa. |
| `skillshub badge <workspace>` | Imprime el enlace público de invitación/badge del workspace. |

No se incluyen editor web, marketplace de pagos para terceros, ejecución arbitraria de código ni facturación por llamada.

## API del control plane

Base URL: `https://api.skillshub.dev`.

| Método | Ruta | Autorización | Resultado |
|---|---|---|---|
| `GET` | `/healthz` | pública | health check |
| `GET` | `/v1/registry/skills` | pública | skills ordenadas por score, sin `files` (está en cada manifiesto) |
| `GET` | `/v1/registry/skills/:slug?version=X` | pública | manifiesto de esa versión (sin `version` o `version=latest`: latest aprobada, si no la última publicada) |
| `POST` | `/v1/registry/skills` | API key | publica versión firmada + bundle en `pending` |
| `GET` | `/v1/registry/skills/:slug/content?version=X` | pública | bundle exacto de esa versión, solo si está aprobada |
| `POST` | `/v1/workspaces` | — (sin identidad aún) | `501 authentication_not_available`; no crea nada |
| `POST` | `/v1/workspaces/:id/api-keys` | — (sin identidad aún) | `501 authentication_not_available`; no acuña claves, ni para workspaces ajenos |
| `POST` | `/v1/activation` | — (sin identidad aún) | `501 authentication_not_available`; no registra nada |
| `POST` | `/v1/skills/:slug/approval` | — (sin identidad aún) | `501 authentication_not_available`; no cambia el estado hasta que exista autenticación de maintainer |
| `POST` | `/v1/workspaces/:id/rollback` | — (sin identidad aún) | `501 authentication_not_available`; no revierte nada |
| `POST` | `/v1/invites` | — (sin identidad aún) | `501 authentication_not_available`; no registra ni desbloquea beneficios |
| `POST` | `/v1/forks` | — (sin identidad aún) | `501 authentication_not_available`; el fork local de la CLI sí funciona |
| `POST` | `/v1/billing/checkout` | — (sin identidad ni pagos) | `501 authentication_not_available`; no genera checkout ni simula pagos |
| `GET` | `/w/:id/badge` | pública si el workspace existe | badge escapado; `404` si no existe, sin crear el workspace ni reflejar el id |
| `GET` | `/v1/metrics` | — (sin identidad aún) | `501 authentication_not_available` |

## Estado actual frente a producción

Funcional hoy: lecturas públicas del registry, verificación de firma/integridad, `install`/`fork` locales de skills aprobadas con bundle v2, y publicación firmada en `pending` solo para quien ya posea una API key válida.

Bloqueado por falta de identidad (`501 authentication_not_available`, sin crear estado): crear workspaces, acuñar API keys, aprobar/rechazar, registrar activaciones/forks/invitaciones, rollback, checkout y métricas. Como no hay forma de obtener una clave, la publicación autenticada también queda bloqueada en la práctica.

Simulado: nada se presenta como funcional sin serlo; el checkout anterior era una simulación y ahora responde `501` en vez de generar una URL de pago falsa.

Requisitos pendientes para producción: identidad autenticada (OIDC/sesión), creación autorizada de workspaces y acuñación de claves solo para el dueño, autorización de maintainer distinto del owner para aprobar, persistencia real en Postgres, proveedor de pagos conectado y KMS para secretos. Hasta entonces este control plane no es producción.

Una skill no podrá ejecutar en producción si no se cumplen todas estas condiciones (ninguna está habilitada todavía por falta de identidad):

1. El workspace tiene un `owner`.
2. El workspace tiene un `reviewer` distinto del owner.
3. La versión tiene firma e integridad válidas.
4. Existe una aprobación de owner y reviewer.
5. Los secretos del workspace están presentes y descifrables.
6. El workspace tiene plan activo o está dentro de la prueba de 14 días.

La ausencia de cualquiera de las condiciones produce `409 production_locked`.

## Seguridad

Implementado hoy: publicación protegida por API key (solo se guarda su SHA-256 y la comparación es en tiempo constante), mutaciones sin identidad bloqueadas con `501`, badge sin reflexión de HTML, validación de nombre/SemVer, CORS de solo lectura para el registry público y re-verificación de firma e integridad al publicar.

Pendiente para producción:

- OAuth mediante proveedor compatible con OIDC.
- API keys acuñadas solo tras autenticación y autorización de dueño, almacenadas como SHA-256 con prefijo visible; nunca se guarda el token completo.
- Secretos cifrados con envelope encryption: DEK por workspace, KEK en KMS, `nonce` y `key_version` persistidos.
- Redacción obligatoria de tokens, cookies, Authorization headers y claves privadas en logs.
- Rate limit inicial: 120 requests/minuto por API key y 600 requests/minuto por workspace.
- Rollback solo a una versión aprobada y firmada.
- Auditoría de publish, approval, install, fork, invite, sync, rollback y billing.

## Planes

- **Founding Maintainer:** $99/mes, un workspace, 15 seats, sync privado, firma verificada, rollback y 3 conectores premium durante 14 días.
- **Founding Business:** $499/mes, un workspace, 50 seats, SSO posterior al MVP, auditoría de 90 días, 100 skills privadas y soporte prioritario.
- **Free:** registry público y skills open-source; sin producción verificada, sin sync privado y sin rollback alojado.

El contador de uso sirve para rate limiting y abuso. No se factura cada llamada.

## Activación y KPI

Un workspace está activo si tiene una API key válida, al menos una skill instalada y un sync dentro de los últimos siete días. Un cliente de pago es un workspace con suscripción activa y al menos una activación. Un seat es un usuario miembro dentro del workspace; no equivale a un cliente.

K-factor de lanzamiento:

`K = invitaciones enviadas por workspace × conversión de invitaciones`

Objetivo: cinco invitaciones y 21% de aceptación, `K = 5 × 0.21 = 1.05`.

La invitación desbloquea firma verificada, sync privado y conectores premium durante 14 días. El fork en un clic crea el ciclo de menos de 48 horas: instalar → compartir badge → invitar maintainer → fork → publicar versión.

## Ingresos de enero

Con 100,000 workspaces activos:

- 2% de conversión = 2,000 clientes pagos.
- 5% de conversión = 5,000 clientes pagos.
- Si todos pagan $99, MRR = $198,000–$495,000.
- Si todos pagan $499, MRR = $998,000–$2,495,000.
- Rango operativo solicitado de $200K–$2M: usar una mezcla de Founding $99 y Business $499, sin contar consumo por llamada.

## Criterios de aceptación del MVP

Cumplidos hoy:

- Instalar una skill aprobada con bundle v2 verificando firma e integridad, sin sobrescritura silenciosa.
- Publicar una skill firmada en `pending` con API key válida; sin token o con token inválido, `401`.
- Bloquear con `501` toda mutación que requiere identidad mientras no exista: workspaces, API keys, aprobación, activación, forks, invitaciones, rollback, checkout y métricas.
- Hacer fork local con archivos reales y procedencia, sin firma heredada.
- Badge público solo para workspaces existentes, sin reflejar HTML del id.

Pendientes hasta que exista identidad real (no se simulan):

- Aprobar con owner + reviewer autenticados y bloquear cualquier otro caso.
- Crear una API key que solo se muestra una vez, solo para el dueño autenticado.
- Guardar un secreto cifrado y nunca devolver el plaintext después de crearlo.
- Hacer rollback alojado a una versión anterior aprobada.
- Crear checkout de $99 o $499 con proveedor de pagos conectado.
- Medir activación y K-factor sin contar usuarios anónimos como workspaces activos.

## Inicializar PostgreSQL

El servidor de desarrollo guarda los datos en memoria. Aplicar [el esquema](../db/schema.sql) crea la estructura en PostgreSQL, pero no transfiere esos datos ni cambia el almacenamiento del servidor.

Usa una base de datos vacía y dedicada. Configura la conexión de `psql` con `PGHOST`, `PGPORT`, `PGDATABASE` y `PGUSER`. Si necesitas contraseña, usa el archivo de contraseñas de PostgreSQL o introdúcela cuando se solicite. No la incluyas en el comando.

Desde la raíz del repositorio, comprueba el destino y el esquema activo antes de continuar.

```sh
psql -X -c 'SELECT current_database(), current_user, current_schema();'
```

El rol debe poder crear objetos en el esquema y habilitar `pgcrypto`. Si el proveedor restringe las extensiones, pide que habiliten `pgcrypto` en esa base de datos antes de ejecutar el script.

```sh
psql -X -v ON_ERROR_STOP=1 --single-transaction -f db/schema.sql
```

El archivo ejecuta las operaciones en este orden. No hace falta copiar las sentencias por separado.

1. Habilita la extensión `pgcrypto`.
2. Crea los tipos `plan_code` y `skill_status`.
3. Crea `users`, `workspaces` y `workspace_members`, en ese orden.
4. Crea `skills`, `skill_versions` y `workspace_skills`.
5. Crea `encrypted_secrets`, `api_keys`, `approvals` y `viral_events`.
6. Crea los índices `workspace_skills_sync_idx` y `viral_events_type_created_idx`.

Si falla una sentencia, la transacción se revierte. Corrige el primer error antes de reintentar. Tras una ejecución correcta, no repitas el script sobre la misma base porque los tipos y las tablas ya existen.

Para verificar el resultado, compara las diez tablas, los dos tipos y los dos índices anteriores con la salida de estos comandos. PostgreSQL también crea índices para las claves primarias y las restricciones de unicidad.

```sh
psql -X -c '\dt' -c '\dT' -c '\di'
```

## Arquitectura de identidad (Fase 0, especificación)

La siguiente fase está especificada, no implementada: [identidad y acceso](architecture/identity-and-access.md), [modelo de datos](architecture/data-model.md), [contratos HTTP](architecture/api-contracts.md), [ADR-0001 proveedor OIDC](adr/0001-identity-provider.md), [ADR-0002 sesiones y seguridad](adr/0002-session-and-security-model.md) y [plan de implementación](implementation/identity-phase-plan.md). Hasta implementarla y verificarla, siguen vigentes los `501 authentication_not_available` descritos arriba.
