# Analítica ligera

Sin claves privadas en el repo. Opciones de proveedores externos: Plausible, Umami o GoatCounter.

## Estado actual

SkillsHub **no tiene analítica implementada**: no existe script de analítica, sistema de eventos ni proveedor conectado, y la demo no carga ningún seguimiento. Las variables `ANALYTICS_SRC` y `ANALYTICS_DOMAIN` que menciona esta guía son solo nombres de referencia para una integración manual; ningún código del proyecto las lee ni las sustituye.

GitHub Pages sirve archivos estáticos tal cual están en el repo: no ofrece inyección automática de scripts ni configuración de secretos de servidor, así que definir variables de entorno no activa nada por sí solo.

## Ejemplo ilustrativo (no activo)

Así se vería, en una página estática propia, la integración manual de un proveedor externo. Los valores son placeholders: sustitúyelos por el snippet oficial de tu proveedor y por el identificador público de tu sitio.

```html
<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <title>Mi página</title>
    <!-- Analítica (ejemplo): script del proveedor, antes de </head>.
         ANALYTICS_SRC = URL pública del script, p. ej. https://proveedor.example/script.js
         ANALYTICS_DOMAIN = identificador público del sitio registrado en el proveedor -->
    <script
      defer
      data-domain="ANALYTICS_DOMAIN"
      src="ANALYTICS_SRC"
    ></script>
  </head>
  <body>
    <!-- contenido de la página -->
  </body>
</html>
```

Notas sobre el ejemplo:

- El script va dentro de `<head>`, antes de `</head>`, siguiendo las instrucciones oficiales del proveedor elegido (el atributo exacto del identificador varía según el proveedor).
- Solo se usa el identificador público del sitio. Nunca incluyas claves privadas, tokens de API ni credenciales en el HTML ni en el repo: todo lo que va en una página estática es visible para cualquiera.
- Este ejemplo **no está activo** en la demo de SkillsHub ni en ninguna página de este repo; es documentación para quien quiera añadir un proveedor por su cuenta.
- No recopiles información personal ni añadas fingerprinting. Antes de activar cualquier seguimiento, revisa la política de privacidad del proveedor y el consentimiento que aplique a tus visitantes, y actualiza tu propio aviso de privacidad.

## Activación

Activar analítica es un paso manual y separado de este repo:

1. Crea la cuenta y registra tu dominio en el proveedor externo que elijas.
2. Copia su snippet oficial y pégalo en el `<head>` de tu página, con tu identificador público.
3. Publica la página y comprueba en el panel del proveedor que llegan visitas.

Sin ese paso manual no se carga analítica alguna.
