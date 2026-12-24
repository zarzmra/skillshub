# Changelog

Formato Keep a Changelog.

## [Unreleased]
### Added
- Protocolo de confianza v1 para el futuro registry estático: raíz e índice firmados con Ed25519, versión monótona, caducidad, claves de autor fijadas, `yanked`/`revoked`, esquema cerrado del manifiesto y bundles direccionados por contenido ([trust-protocol.md](docs/architecture/trust-protocol.md)). Se usa con `skillshub trust`; `install` no cambia. No hay clave raíz de producción ni índice publicado.
- Demo estática pública, landing Gratis vs Pro/Cloud, launch kit y guía de analítica sin claves.
### Security
- El registry guarda y sirve solo los campos que cubre la firma; antes devolvía cualquier campo extra del manifiesto como si el autor lo hubiera firmado. En los manifiestos legacy v1, `description` y `license` no están firmados y ya no se guardan.
- Un nombre pertenece al workspace que lo publicó primero; la clave de otro workspace recibe `404` y no cambia nada.
- `publish` rechaza archivos de credenciales (`.env`, claves privadas, `.npmrc`, ...) con `credential_file_not_allowed`.
- La CLI no envía `SKILLSHUB_API_KEY` por `http://` salvo a la propia máquina (`insecure_registry_url`).
- Sin `HOME` (caso normal en Windows), la clave de firma se guardaba en `./.skillshub` del directorio actual; ahora usa el directorio del usuario. Si existe un `publisher.json` dentro de un proyecto, muévelo a `~/.skillshub/` y no lo subas a Git.
- `install` exige `status: approved` explícito y una versión SemVer. Se rechazan rutas con `:`, caracteres de control, segmentos terminados en punto o espacio y nombres de dispositivo de Windows.
- Se rechazan rutas dentro de `.git` en CLI y servidor: un bundle podía dejar una configuración que ejecuta comandos al usar git. `publish` ya no sube el archivo `.git` de los worktrees y submódulos.
- El registry comprueba tipos y tamaños de todos los campos, acepta solo claves públicas Ed25519 en SPKI PEM y guarda el contenido reconstruido a partir de los bytes verificados. Antes se podía guardar y servir texto no firmado dentro de `publicKey` o de `files`.
- Una API key válida de un workspace inactivo podía publicar. Ahora recibe `403 workspace_inactive` y no cambia nada. Un workspace sembrado sin `active: true` está inactivo.
- Una respuesta que no se podía serializar detenía el control plane.
- El registry aceptaba y servía texto añadido detrás de la firma, y versiones de varios MB. La firma debe ser exactamente la de 64 bytes, y las versiones tienen un máximo de 128 caracteres.
- La CLI limita el tamaño y el tiempo de cada respuesta. Una respuesta sin fin detenía `install --force` con la instalación anterior escondida en un respaldo.
- Una `SKILLSHUB_API_KEY` con un salto de línea aparecía en el mensaje de error.
- `install` guarda en `skillshub.json` solo los campos verificados, y la CLI no imprime caracteres de control que lleguen del registry.
- Con `HOME` vacío o relativo, la clave de firma también acababa en el proyecto.
- `publish` reconoce más archivos de credenciales (`.git-credentials`, `.aws/`, `.kube/`, `prod.env`, `*.jks`, `*.tfstate`, ...).
### Changed
- El estado del control plane pasa a `SkillRepository` y `WorkspaceRepository`, con implementación en memoria y una suite de contrato (`tests/contracts/repositories.mjs`). Las respuestas HTTP no cambian. No hay base de datos conectada.
- `GET /v1/registry/skills` ya no incluye `files`; está en el manifiesto de cada skill.
- Máximo de 1000 archivos por bundle y 32 niveles de directorios. Se rechazan rutas que chocan en sistemas que no distinguen mayúsculas y nombres reservados de Windows.
### Fixed
- `fork --out . --force` reemplazaba el directorio actual entero; ahora se rechaza.
- Interrumpir `install --force` dejaba la instalación anterior en un respaldo oculto; ahora se restaura. Si no se puede restaurar, el error dice dónde está.
- Sin `--force`, `install` podía borrar archivos creados mientras escribía.
- Dos primeras publicaciones a la vez podían fallar al crear la clave de firma.
- Un cuerpo JSON `null` o con tipos inesperados responde `400` en vez de `500`.
- El orden canónico de archivos ya no depende del idioma del sistema; con otro idioma, un bundle válido podía fallar la verificación. En inglés el resultado no cambia; en español solo cambia si hay nombres de archivo con `ñ`.
- Un carácter como `ó` partido entre dos fragmentos de red invalidaba la firma de un manifiesto correcto.
- Las URL mal formadas responden `400`/`404` en vez de `500`.

## [0.1.0] - 2026-12-20
### Added
- CLI para install, publish, fork y badge.
- Control plane MVP en memoria con registry, workspaces, API keys, activación, aprobación, rollback, invitaciones, billing mock y métricas.
- Contrato Postgres, seeds y documentación Open Core.
- CI en GitHub Actions con lint, build y test reales en Node 20.
- Plantillas de issue y pull request, documentación, tipos TypeScript y licencia MIT.
### Fixed
- Verificación de firma Ed25519 e integridad, versión inmutable, owner y reviewer distintos, JSON inválido con 400 y protección contra path traversal en install.
