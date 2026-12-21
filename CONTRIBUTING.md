# Contribuir a SkillsHub

Gracias por querer ayudar. No necesitas entender toda la arquitectura para corregir un error de documentación o añadir una prueba.

## Tipos de contribución

- **Código:** correcciones y funcionalidades acordadas en un issue.
- **Pruebas:** casos que protejan comportamiento real (integridad, versiones, errores).
- **Documentación:** claridad, enlaces, ejemplos verificables.
- **Reportes:** errores reproducibles e ideas con el problema bien descrito.
- **Difusión:** compartir el proyecto con honestidad sobre su estado (materiales en [docs/OUTREACH.md](docs/OUTREACH.md)).

## Encontrar una tarea

Todavía no hay issues `good first issue` preparados. Cuando existan, estarán etiquetados `good first issue` o `help wanted`; mientras tanto, abre un issue proponiendo el cambio antes de invertir horas en él. Las etiquetas `bug`, `enhancement` y `documentation` describen el tipo de trabajo.

## Reportar un error

Usa la plantilla de bug report e incluye: qué hiciste, qué esperabas, qué pasó, pasos para reproducirlo y tu entorno (sistema operativo, versión de Node). Para vulnerabilidades no abras un issue público: sigue [SECURITY.md](SECURITY.md).

## Proponer una funcionalidad

Usa la plantilla de feature request. Describe primero el problema, después la solución. Ten en cuenta el [estado real del proyecto](docs/PROJECT_STATUS.md): identidad, persistencia y pagos están especificados pero no implementados, y no aceptamos cambios que simulen esas capacidades.

## Preparar un cambio

```bash
git clone https://github.com/zarzmra/skillshub-mvp.git
cd skillshub-mvp
npm ci
npm run lint
npm test
npm run build
```

1. Crea una rama temporal desde `main` (por ejemplo `fix/nombre-corto` o `docs/nombre-corto`).
2. Haz un cambio pequeño y enfocado; un PR por cambio.
3. Si tocas comportamiento, añade o ajusta pruebas. Si tocas documentación, verifica que los enlaces existan y que ninguna afirmación presente como disponible algo que solo está especificado.
4. Usa mensajes de commit estilo Conventional Commits (`fix(cli): ...`, `docs: ...`).

Estilo: TypeScript estricto; `npm run lint` debe pasar. Sin dependencias nuevas sin justificarlas en el PR.

## Enviar el pull request

La plantilla de PR pide: qué cambia y por qué, tipo de cambio, cómo lo verificaste y si la documentación quedó actualizada. Enlaza el issue relacionado si existe.

Después de enviarlo: CI debe pasar, un maintainer revisará el cambio y puede pedir ajustes. Las contribuciones incorporadas se reconocen en [CONTRIBUTORS.md](CONTRIBUTORS.md); el crédito no implica cofundación ni propiedad del proyecto. Al contribuir aceptas que tu aportación se licencie bajo la licencia MIT del proyecto. No hay CLA.

## Código de conducta

Participar implica respetar el [Código de Conducta](CODE_OF_CONDUCT.md).
