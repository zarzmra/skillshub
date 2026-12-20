# Arquitectura

```mermaid
flowchart LR
  A[Usuario] --> B[Frontend Next.js]
  B --> C[API / Serverless]
  C --> D[(Base de datos)]
  C --> E[Almacenamiento de objetos]
```

## Componentes
Frontend, API serverless, base de datos y almacenamiento.

## Decisiones de diseño
TypeScript estricto, API serverless y base de datos gestionada.

## Flujo de datos
Request, API, DB y response.
