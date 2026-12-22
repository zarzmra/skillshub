# Protocolo de confianza v1

Estado: el verificador está implementado (`packages/cli/src/trust/`, comando `skillshub trust`). **No existen** clave raíz de producción, índice publicado ni conexión con `install`. Este documento es la especificación.

## Idea

Quien sirve los archivos (GitHub, una CDN, un espejo) no es de confianza. La confianza baja por una cadena de firmas que empieza en el cliente:

```mermaid
flowchart TD
  A[Raíz anclada en el cliente] -->|firma| R[Raíces siguientes]
  A -->|autoriza la clave de| I[Índice]
  I -->|fija la clave y el SHA-256 de| B[Bundle]
  K[Clave del autor] -->|firma v2 existente| B
  S[(Estado local)] -->|última versión aceptada y claves fijadas| I
```

Un bundle se acepta solo si coinciden las dos cosas: el índice responde por su hash **y** el autor firmó su manifiesto. Un hash por sí solo no prueba quién es el autor.

## Documentos

Todos son JSON canónico: claves ordenadas por unidades UTF-16 (nunca por idioma), sin espacios, solo enteros seguros, Unicode bien formado. El cliente vuelve a serializar lo que lee y exige los mismos bytes, así que rechaza claves duplicadas, BOM y formatos alternativos. Los esquemas son cerrados: un campo desconocido es un error.

```text
roots/1.json, roots/2.json, ...        una raíz por versión, nunca se reemplaza
index.json                             el índice vigente
bundles/sha256/<2 hex>/<sha256>.json   el nombre es el hash del contenido
```

**Sobre** (raíz e índice): `{"signatures":[{"keyId","signature"}],"signed":{...}}`, con firmas ordenadas por `keyId`, sin repetir.

**Raíz**

| Campo | Significado |
|---|---|
| `type`, `formatVersion` | `skillshub-root`, `1` |
| `version` | Sube exactamente de uno en uno |
| `epoch` | Generación del índice; subirla descarta todos los índices anteriores |
| `expires` | Fecha UTC, `AAAA-MM-DDTHH:MM:SSZ` |
| `root`, `index` | `{threshold, keys:[{keyId, publicKey}]}` para cada función; una clave no puede estar en ambas |

**Índice**

| Campo | Significado |
|---|---|
| `type`, `formatVersion` | `skillshub-index`, `1` |
| `epoch`, `version` | La misma `epoch` que la raíz; `version` nunca baja dentro de ella |
| `issuedAt`, `expires` | Como máximo 90 días entre ambas |
| `skills[].name` | Con las reglas actuales de nombres, en orden |
| `skills[].keys[]` | Todas las claves que ha tenido el nombre: `keyId`, `publicKey` y `authorization` (`initial`, `rotation` con firma, o `recovery`) |
| `skills[].versions[]` | En orden de publicación: `version`, `digest`, `size`, `integrity`, `keyId`, `status`, `reason` |

**Bundle**: `{type:"skillshub-bundle", formatVersion:1, manifest, files}`. `manifest` es el texto exacto del manifiesto v2 firmado, porque su firma cubre el orden de las claves. `files` es lo que `publish` ya envía. No hace falta volver a firmar ningún manifiesto v2.

### Esquema del manifiesto v2

Es cerrado: cualquier otro campo, también dentro de `files[]`, `forkedFrom` o el contenido, hace que se rechace el bundle, aunque el hash, el índice y la firma sean válidos. La firma del autor no cubre campos desconocidos, así que aceptarlos sería mostrar como firmado algo que no lo está.

| Quién lo pone | Campos |
|---|---|
| Autor, obligatorios y firmados | `manifestVersion` (2), `name`, `version`, `entry`, `integrity`, `files[]` con `path`, `integrity` y `size` |
| Autor, opcionales y firmados | `description`, `license`, `repository`, `dependencies` (si falta, se firma como lista vacía), `forkedFrom` con `name`, `version` e `integrity` opcional |
| Prueba, no firmada | `signature` y `publicKey`, cada uno con una sola forma de escribirse |
| Registry, **prohibidos en un bundle** | `status`, `score`, `changelog` |

`encodeBundle` quita los campos del registry y rechaza los desconocidos. `install` y `fork` no cambian: siguen leyendo del registry y guardan solo los campos verificados.

### Claves e identificadores

`keyId` es el SHA-256 en hexadecimal del `SubjectPublicKeyInfo` DER. El cliente lo recalcula siempre. La huella de una raíz es el SHA-256 de los bytes de su archivo.

### Separación de dominio

| Firma | Mensaje firmado |
|---|---|
| Raíz | `skillshub/trust/v1/root\n` + JSON canónico de `signed` |
| Índice | `skillshub/trust/v1/index\n` + JSON canónico de `signed` |
| Relevo de autor | `skillshub/trust/v1/author-rotation\n` + JSON canónico |
| Bundle v2 | JSON del manifiesto, sin cambios: empieza siempre por `{` |

Ningún prefijo empieza por `{` ni es inicio de otro, así que una firma no sirve para dos fines. Además, una clave de autor no puede ser también clave de raíz o de índice.

## Qué hace el cliente

**`trust update`**

1. Carga el estado local. Si falta o está dañado, se detiene.
2. Recorre `roots/N+1.json` mientras existan. Cada raíz debe estar firmada por la anterior **y** por sí misma. Cada una se guarda en cuanto se acepta, aunque el índice falle después.
3. Rechaza si la última raíz ha caducado.
4. Verifica la firma del índice antes de interpretarlo.
5. Rechaza una `epoch` distinta de la de la raíz, una versión menor que la aceptada, un índice caducado o uno emitido más de 24 horas en el futuro.
6. Con la misma versión exige el mismo contenido. Con una mayor, exige que la historia solo crezca: no se quitan nombres, claves ni versiones, no cambia ningún hash y no se deshace una revocación.
7. Compara con las versiones que este usuario ya verificó, también al cambiar de `epoch` ([Cambio de epoch](#cambio-de-epoch)).
8. Guarda el índice de forma atómica.

**`trust verify`** repite la firma y la caducidad del índice aceptado, elige la versión, comprueba tamaño y SHA-256 del archivo y después aplica la verificación v2 que ya usa `install` (firma Ed25519, integridad, rutas y hash de cada archivo). Por último fija la clave del autor. No escribe archivos de la skill ni ejecuta nada de ella.

| Estado | `latest` | Versión exacta | Ya verificada antes |
|---|---|---|---|
| `active` | Sí | Sí | Sí |
| `yanked` | No | Solo con `--allow-yanked`, con aviso | Igual |
| `revoked` | No | Nunca | Nunca |

`yanked` puede volver a `active`; `revoked` es definitivo dentro de una `epoch`. Los motivos son una lista cerrada, no texto libre.

**Cambio de clave de autor.** Si la clave anterior firmó el relevo, se acepta y se informa. Si no (`recovery`), quien ya tenía fijada la clave anterior recibe `author_key_changed` y debe pasar la huella completa con `--accept-author-key`, tras confirmarla con el autor por otro canal.

## Primer uso

```bash
skillshub trust init --root roots/1.json --fingerprint <sha256> --minimum-epoch 1 --minimum-version 42
```

Con una raíz externa los cuatro datos son obligatorios. La huella prueba **qué** raíz es, no que sea reciente: quien sirve los archivos podría entregar una raíz y un índice antiguos, auténticos y sin caducar. El mínimo lo impide, porque `trust update` rechaza todo índice anterior a ese número.

**De dónde sale el mínimo.** Los maintainers deben anunciar juntos, en un canal que no sea el que sirve el registry (por ejemplo, su sitio web o un comunicado firmado), la versión y la huella de la raíz vigente y la `epoch` y la `version` del último índice. Copia los números de ese anuncio. **No los leas de `index.json` ni de `roots/`**: quien pueda darte archivos viejos te daría también números viejos. El cliente no puede comprobar de dónde los sacaste. Hoy no existe ningún anuncio porque no hay registry publicado.

| Situación | Resultado |
|---|---|
| Raíz externa sin alguno de los dos números | `minimum_required` |
| Número que no es un entero positivo | `invalid_minimum` |
| `epoch` menor que la de la raíz, o mínimo inferior al del ancla incluida | `minimum_too_low` |
| `epoch` mayor que la de la raíz | Se acepta; `trust update` tendrá que recibir las raíces que faltan |
| Raíz caducada (`expires` igual o anterior a la hora actual) | `root_expired`: pide a los maintainers la raíz vigente |
| Raíz que caduca en 30 días o menos | Se ancla y se avisa. Al caducar, `update` y `verify` se detienen hasta recibir otra |

Si una versión futura incluye un ancla, su mínimo se revisa junto con ella y `trust init` no necesitará argumentos; se podrá pasar un mínimo mayor, no uno menor. Ese mínimo nunca se aplica a una raíz externa.

Todo se comprueba antes de escribir. Si la inicialización se rechaza no se crea nada, y si falla la escritura se retira lo escrito: el cliente sigue como nunca usado y se puede repetir.

## Estado local

`~/.skillshub/trust/` guarda la raíz vigente, el último índice, el mínimo aceptable y las claves fijadas. La escritura es atómica y un archivo `lock` impide dos procesos a la vez.

| Situación | Resultado |
|---|---|
| Nunca se usó | `trust_state_uninitialized`: hay que ejecutar `trust init` |
| Falta `state.json` pero está la marca `initialized` | `trust_state_lost` |
| No se puede leer | `trust_state_corrupt` |

El cliente **nunca** se reinicia solo: perder el estado en silencio permitiría servir un índice antiguo.

### Recuperación

1. Consulta el número del último índice (`epoch` y `version`) y la huella de la raíz **por un canal distinto** del que sirve los archivos.
2. Ejecuta:

   ```bash
   skillshub trust recover --minimum-epoch 1 --minimum-version 42 --root roots/1.json --fingerprint <sha256>
   skillshub trust update --from <copia-del-registry>
   ```

3. Vuelve a comparar las claves de los autores: las fijadas se perdieron.

`recover` aplica las mismas reglas que `init` y siempre exige el mínimo. Si lo rechaza, el estado dañado queda donde estaba. También se niega a actuar sobre un estado sano, conserva una copia del dañado y no acepta índices por debajo del mínimo.

**Límites.** Si desaparece todo el directorio, el cliente no distingue la pérdida de un primer uso y pide `init`. Con una raíz externa, `init` vuelve a exigir el mínimo; con un ancla incluida solo protegen el mínimo de esa versión del cliente y la caducidad, salvo que el usuario pase uno mayor. Si el mínimo que escribe el usuario es más bajo que el real, un índice antiguo sin caducar pasaría.

## Modelo de amenazas

| Atacante | Puede | No puede |
|---|---|---|
| Controla el servidor, la CDN o el repositorio | Negar el servicio; ocultar novedades hasta que caduque el índice | Cambiar el índice o un bundle, volver atrás, servir una versión revocada a quien ya vio la revocación |
| Roba la clave de un autor | Firmar bundles | Que alguien los acepte sin que el índice los incluya |
| Roba la clave del índice | Añadir nombres y versiones, retirar versiones, declarar una clave nueva con `recovery`, engañar a clientes **nuevos** | Cambiar una versión existente, deshacer revocaciones ante un cliente al día, sustituir en silencio la clave de un autor ya fijada, cambiar la raíz |
| Roba las claves raíz que exige el umbral | Todo, para quien actualice | — |
| Autor malicioso con una versión aprobada | Publicar contenido dañino correctamente firmado | — |
| Escribe en la cuenta del usuario | Todo: puede cambiar la CLI y el estado | — |

**Fuera de alcance:** detectar contenido malicioso o inyección de prompts. *Firmado no significa seguro.*

**Congelación.** Quien controle el servidor puede ocultar una revocación hasta `expires`. Por eso conviene firmar índices de 14 a 30 días, aunque el formato admita 90.

**Reloj.** Un reloj atrasado prolonga la vida de un índice. Solo se detecta si va más de 24 horas por detrás de la emisión.

## Claves: generar y custodiar

Esto lo hace el owner, en su equipo. Ninguna clave privada va a GitHub, a un secreto de Actions, a un chat ni a un agente.

```bash
umask 077
openssl genpkey -algorithm ed25519 -aes-256-cbc -out root-a.pem    # pide una contraseña
openssl genpkey -algorithm ed25519 -aes-256-cbc -out index-a.pem
node scripts/trust-sign.mjs public --key root-a.pem                # keyId y publicKey para la raíz
openssl pkey -in root-a.pem -pubout -outform DER | sha256sum       # debe dar el mismo keyId
```

| Clave | Uso | Custodia recomendada |
|---|---|---|
| Raíz | Una o dos veces al año | Fuera de línea: dos copias cifradas en soportes y lugares distintos, contraseña guardada aparte |
| Índice | Cada publicación | Equipo del maintainer, cifrada, con una copia fuera de línea |
| Autor | Cada versión | `~/.skillshub/publisher.json`, la que ya crea `publish` (**sin cifrar**) |

Recomendado para producción: tres claves raíz en lugares distintos y `threshold: 2`. Con una sola clave raíz, perderla impide rotar y robarla lo compromete todo.

**Firmar**

```bash
node scripts/trust-sign.mjs root  --key root-a.pem --in root-1.json --out roots/1.json
node scripts/trust-sign.mjs index --key index-a.pem --in next.json --out index.json --root roots/1.json --first
node scripts/trust-sign.mjs index --key index-a.pem --in next.json --out index.json --root roots/1.json --previous index.json
```

Al firmar el índice, el script aplica las mismas reglas que el cliente y se niega a reescribir la historia. Antes de comparar verifica `--previous` completo: JSON canónico, esquema, firma con el umbral de su raíz y `epoch`. Si no es válido, no firma nada.

Tras cambiar la clave del índice o la `epoch`, el índice anterior se verifica con la raíz de su momento:

```bash
node scripts/trust-sign.mjs index --key index-b.pem --in next.json --out index.json --root roots/3.json \
  --previous index.json --previous-root roots/1.json --previous-root roots/2.json --previous-fingerprint <sha256 de roots/1.json>
```

`--previous-root` empieza por la raíz que autorizó `--previous` y sigue con las intermedias hasta `--root`; cada una debe estar firmada por la anterior. La huella de la primera sale de tus registros, no del repositorio: quien pudiera cambiar el índice anterior también podría cambiar esa raíz. Si solo se renovó la raíz y la clave del índice es la misma, no hace falta.

El script firma raíces por partes hasta completar el umbral. Los índices no: con un umbral de índice mayor que 1 todavía no sirve.

**Anclar.** Cuando exista la raíz de producción, sus bytes exactos van en `packages/cli/src/trust/anchor.ts` mediante un PR revisado, y su huella se publica además en un canal que no sea este repositorio. Mientras `EMBEDDED_ANCHOR` sea `null`, el cliente falla cerrado salvo que el usuario ancle una raíz externa como explica [Primer uso](#primer-uso).

## Rotación

| Caso | Qué hacer |
|---|---|
| Clave del índice, planificada | Raíz N+1 con la clave nueva y la misma `epoch`; volver a firmar el índice |
| Clave del índice, robada o perdida | Raíz N+1 con la clave nueva y **`epoch` + 1**; revisar todo lo publicado y firmar un índice nuevo desde `version: 1`, con el último índice propio como `--previous` y lo sospechoso como `revoked` |
| Clave raíz | Raíz N+1 firmada por las claves anteriores y por las nuevas |
| Raíz por caducar | Raíz N+1 con las mismas claves y otra fecha |
| Clave de autor, disponible | `trust-sign.mjs rotate-author` con la anterior y añadir el resultado a `keys` |
| Clave de autor, perdida o robada | Añadir la nueva con `recovery`, revocar lo afectado y avisar a los usuarios |

### Cambio de epoch

Una `epoch` nueva existe para recuperarse del robo de la clave del índice, así que puede corregir la historia. Pero lo que un usuario ya verificó en su equipo no cambia sin que se entere:

| Versión ya verificada, en el índice de la `epoch` nueva | `trust update` |
|---|---|
| Sigue, con el mismo hash | Se acepta |
| Sigue, como `yanked` o `revoked` | Se acepta; `verify` aplica ese estado |
| Tiene otro hash | `version_reused`. No hay forma de aceptarlo |
| No aparece | `verified_version_removed`, con la lista. Tras preguntar el motivo por otro canal, el usuario repite con `--accept-removed nombre@versión` para cada una |
| Aceptó que faltara y vuelve con el mismo hash | Se acepta |
| Aceptó que faltara y vuelve con otro hash | `version_reused`: el cliente no olvida el hash |

Rechazar sin alternativa dejaría sin actualizaciones a quien verificó una versión falsa publicada por el ladrón, que los maintainers quizá ni conozcan. Aceptar en silencio ocultaría la retirada. Por eso decide el usuario, versión por versión. Dentro de una misma `epoch` nada desaparece y `--accept-removed` no sirve.

**Regla para los maintainers:** no quitar versiones publicadas, sino marcarlas `revoked`, y no volver a usar nunca un número de versión. `trust-sign.mjs` lo exige respecto a `--previous` (`published_version_removed`, `version_reused`); quitar una pide también `--accept-removed`.

Las versiones que el usuario nunca verificó no tienen esta protección: solo las cubre la regla anterior. La política de revocación no cambia.

**Límites**

- Si una versión ya verificada aparece con otro hash, ese cliente no puede actualizarse. Es deliberado: una de las dos es falsa. Para salir hay que investigar cuál, apartar a mano `state.json` y usar `recover`.
- Si se pierden más claves raíz de las que tolera el umbral, no hay rotación posible: hay que publicar una versión del cliente con otra ancla y pedir a los usuarios que empiecen de nuevo.
- Las raíces antiguas no se borran: un cliente viejo necesita recorrerlas todas.
- Una `epoch` nueva permite reescribir la historia. El cliente solo protege las versiones que ese usuario ya verificó; una revocación podría deshacerse. Por eso requiere la clave raíz.

## Pruebas y vectores

`tests/vectors/trust-v1.json` contiene claves de prueba públicas, documentos y firmas reproducibles. `node tests/vectors/generate.mjs --check` los regenera y compara byte a byte. `tests/vectors/verify.py` los comprueba con otra implementación, sin código compartido. Necesita Python y `cryptography`, que no son requisito para usar ni para desarrollar el paquete.

| Dónde | Qué se ejecuta |
|---|---|
| CI, Linux, Node 20, 22 y 24 | `lint`, `build`, suite completa y `generate.mjs --check` |
| CI, Linux, Python | `verify.py`. Si no se puede instalar `cryptography`, el trabajo avisa y no lo da por ejecutado |
| Windows y macOS | **Nada**: ninguna prueba del repositorio se ha ejecutado ahí |

En Windows y macOS quedan sin comprobar, en particular: el reemplazo atómico de `state.json` y el archivo `lock`; los permisos `0600` y `0700`, que Windows no aplica igual; la carpeta por defecto del estado; las rutas y los nombres que solo difieren en mayúsculas o en su forma Unicode; la contraseña que `trust-sign.mjs` pide en la terminal, y que los vectores salgan idénticos. La petición de contraseña tampoco tiene prueba automática en Linux.

## Limitaciones conocidas

- Los bundles heredan la verificación v2 de la CLI: el orden de `files` ya no depende del idioma del sistema, pero todavía puede variar con la versión de ICU en algunos nombres no ASCII. El índice y el hash del bundle no dependen de ello.
- `dependencies` no se resuelve.
- No hay transporte por red: `--from` lee una copia local.
- Los índices completos se descargan enteros; el límite es 16 MiB.
- Una herramienta que solo compare el hash, como el `digest` de `.well-known/agent-skills`, **no** equivale a este protocolo: no comprueba firmas, retrocesos ni revocaciones.
