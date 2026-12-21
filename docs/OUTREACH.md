# Materiales de difusión

Textos listos para revisar y publicar manualmente. Regla de la casa: nada de métricas, usuarios ni funcionalidades inventadas; el estado honesto es parte del mensaje. No publicar en automático ni hacer spam: cada comunidad tiene sus normas y hay que leerlas antes.

## Descripción corta

SkillsHub es un registro abierto de skills para agentes de IA: manifiestos firmados con Ed25519, integridad SHA-256, versiones inmutables y estado de revisión explícito. Discover skills. Verify trust. Install anywhere. MVP open source (MIT), con la identidad todavía especificada y no implementada — y lo decimos en el README.

## Presentación técnica (comunidades de desarrolladores)

**Título:** SkillsHub — un registro abierto de skills para agentes, con firma e integridad verificables

Instalar una skill hoy suele ser confiar a ciegas en un repositorio. SkillsHub trata las skills como paquetes: la CLI empaqueta todos los archivos, calcula SHA-256 por archivo y del bundle, y firma un manifiesto v2 con Ed25519. El registry valida firma, integridad y SemVer, guarda versiones inmutables y deja cada publicación en `pending`. `install` solo instala skills aprobadas con bundle firmado y verifica todo antes de escribir; `fork` copia los archivos reales conservando la procedencia.

Lo que todavía no hay, dicho claro: identidad. Crear workspaces, acuñar API keys y aprobar skills responden `501 authentication_not_available` porque no queremos aprobaciones falsificables; la arquitectura OIDC/sesiones/PostgreSQL está especificada en el repo y es el siguiente paso. Buscamos crítica sobre el modelo de confianza y contribuciones pequeñas (docs, pruebas, reportes). Repo: https://github.com/zarzmra/skillshub-mvp · Demo: https://zarzmra.github.io/skillshub-mvp/demo/

## Publicación de actualización

SkillsHub sigue creciendo en abierto: README y documentación de confianza reescritos para distinguir lo que funciona hoy de lo especificado y lo planeado, guía de contribución práctica y plantillas de issues. El núcleo —firma, integridad, versiones inmutables— ya funciona; la identidad es el siguiente paso y está especificada sin simularla. Si instalas skills en tu agente, cuéntanos qué señal de confianza te falta.

## Mensaje breve para redes

Instalar una skill de agente hoy = confiar a ciegas en un repo. SkillsHub lo trata como un paquete: manifiesto firmado, integridad verificable, versiones inmutables y revisión explícita. Open source, MVP honesto sobre lo que falta. https://github.com/zarzmra/skillshub-mvp

## Por qué es necesario

Las skills se ejecutan con tus permisos, pero se distribuyen sin las garantías de un gestor de paquetes: sin versión exacta, sin integridad, sin procedencia comprobable. SkillsHub construye esa capa en abierto. Detalle: [WHY_SKILLSHUB.md](WHY_SKILLSHUB.md).

## Calendario editorial inicial (realista)

Una pieza por semana, solo si hay algo verificable que contar:

1. Semana 1: presentación técnica en una comunidad; responder comentarios.
2. Semana 2: explicación del modelo de confianza y sus límites.
3. Semana 3: cómo contribuir (una tarea `good first issue` real, si existe).
4. Semana 4: actualización de estado: qué cambió en el repo, con enlaces a PRs.

Sin publicar por publicar: si no hay avance real, se salta la semana.

## Comunidades y canales

Verifica las normas de cada espacio antes de publicar; varios prohíben autopromoción fuera de hilos concretos.

- GitHub (repo, issues y releases): https://github.com/zarzmra/skillshub-mvp
- Hacker News (Show HN, solo con algo probabile): https://news.ycombinator.com
- Reddit r/opensource: https://www.reddit.com/r/opensource/
- Reddit r/LocalLLaMA: https://www.reddit.com/r/LocalLLaMA/
- DEV Community: https://dev.to
- Product Hunt (cuando haya lanzamiento real, no antes): https://www.producthunt.com
