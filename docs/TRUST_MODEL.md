# Modelo de confianza

Qué significa confiar en una skill en SkillsHub, qué mecanismos lo respaldan hoy y qué no pueden garantizar.

## Mecanismos

### Procedencia

Cada manifiesto v2 declara nombre, versión SemVer, descripción, licencia, repositorio de origen y punto de entrada. Un fork conserva la procedencia en `forkedFrom`. La procedencia declarada es eso: declarada por el autor; el registry no verifica que el repositorio enlazado contenga ese código.

### Integridad

La CLI calcula SHA-256 de cada archivo y del bundle completo al publicar. Al instalar, el cliente recalcula y compara antes de escribir: si un archivo o el bundle no coinciden con el manifiesto, la instalación se rechaza. También se rechazan rutas inseguras (`../`, absolutas) y no se sobrescribe un directorio no vacío sin `--force` explícito, con respaldo temporal y restauración si la activación falla.

### Firmas

El manifiesto se firma con una clave Ed25519 local del publicador (guardada con permisos `0600`). La firma cubre el manifiesto completo, incluidos los hashes de los archivos. Verificar la firma prueba que el manifiesto no cambió desde que lo firmó quien posee esa clave. No prueba la identidad real de esa persona: hoy no hay sistema de identidad que vincule claves con cuentas verificadas.

### Versiones e inmutabilidad

Nombre y versión se validan igual en CLI y servidor. Una versión publicada no puede sobrescribirse (`409 version_immutable`); el selector `latest` solo resuelve al leer (última aprobada; si no hay, última publicada) y nunca es una versión publicable.

### Estado de revisión

Toda skill publicada entra en estado `pending`. `install` solo instala skills `approved` con bundle firmado. Hoy la aprobación está bloqueada a propósito: sin identidad autenticada de maintainer, el endpoint responde `501 authentication_not_available` y ningún identificador enviado en el body cuenta como prueba. Preferimos un `pending` honesto a una aprobación falsificable.

## Límites: lo que esto no garantiza

- **Firmado no significa seguro.** Una firma garantiza procedencia e integridad, no que el código sea benigno. Una skill firmada puede ser maliciosa si su autor lo es.
- **Aprobado no significa auditado en profundidad.** Cuando exista aprobación, significará que un maintainer autenticado la aceptó según el proceso vigente, no una certificación de seguridad.
- **Sin identidad todavía.** Hasta implementar la arquitectura de [identidad y acceso](architecture/identity-and-access.md), no hay cuentas, workspaces ni claves acuñables por HTTP, y la publicación autenticada está bloqueada en la práctica.
- **Persistencia en memoria.** El control plane MVP guarda el estado en memoria; PostgreSQL está especificado ([modelo de datos](architecture/data-model.md)) pero no conectado. No es un servicio de producción.
- **Skills semilla legacy.** Los manifiestos v1 sin bundle firmado no son instalables; la CLI los rechaza en vez de fingir la instalación.

## Cómo evaluar una skill tú mismo

1. Revisa el manifiesto: nombre, versión, licencia, repositorio y `forkedFrom` si es un fork.
2. Comprueba el estado (`pending`/`approved`) y no instales nada que no puedas inspeccionar.
3. Lee el contenido antes de ejecutarlo con tu agente, igual que leerías cualquier dependencia nueva.
4. Fija versiones exactas (`nombre@1.0.0`) cuando la reproducibilidad importe.
