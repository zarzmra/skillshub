# Analítica ligera

Sin claves privadas en el repo. Opciones: Plausible, Umami o GoatCounter.

Activación por variable de entorno en el hosting de la demo:

- `ANALYTICS_SRC`: URL del script del proveedor.
- `ANALYTICS_DOMAIN`: dominio registrado en el proveedor.

Inyecta en `demo/index.html` antes de `</head>` el snippet oficial de tu proveedor usando esas variables en tiempo de despliegue. No comprometas tokens de API; el snippet público de medición no es una clave privada. Si no defines variables, no se carga analítica.
