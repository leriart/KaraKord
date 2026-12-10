# Contribuir a KaraKord

Gracias por querer aportar. Este proyecto es un bot autocontenido: intentamos
mantener el núcleo pequeño, seguro y fácil de desplegar.

## Antes de empezar

- Busca un issue existente o abre uno para discutir el cambio.
- Para cambios grandes, abre una propuesta antes de escribir código.
- No incluyas tokens, API keys, datos de servidores ni configuraciones
  personales.
- Lee [`AGENTS.md`](AGENTS.md) antes de tocar código; ahí está el mapa de
  áreas, el modelo Maestro/Esclavo y la verificación esperada.

## Entorno

~~~bash
git clone https://github.com/leriart/KaraKord.git
cd KaraKord
npm ci
cp .env.example .env
npm run typecheck
npm test
~~~

Necesitas Node 22+. Para probar Discord hace falta un bot de pruebas; nunca
uses el token de producción en local. Para revisar el dashboard sin Discord ni
base real:

~~~bash
npm run dashboard:preview
~~~

## Estilo

- TypeScript estricto y módulos ESM.
- Cambios pequeños, con una intención clara y pruebas.
- Sigue la estructura existente: brain, filter, handlers, memory, dashboard.
- No añadas dependencias sin justificarlo en el PR.
- Los textos de UI van en español; el código y los comentarios pueden ir en
  español o inglés, pero sé consistente en el archivo.

## Pull requests

1. Crea una rama descriptiva.
2. Incluye pruebas del comportamiento nuevo.
3. Ejecuta la verificación completa:

~~~bash
npm run typecheck
npm test
npm run build
~~~

4. Describe qué cambia, por qué y cómo probarlo.
5. Si toca seguridad, dilo explícitamente.

## Reportar problemas de seguridad

No abras un issue público con detalles explotables. Usa el canal privado del
repositorio (Security, Report a vulnerability en GitHub) o contacta al
mantenedor indicado en el perfil del proyecto. Incluye pasos de reproducción y
alcance. Consulta [`SECURITY.md`](SECURITY.md).

## Código de conducta

Sé claro, sé amable y discute ideas, no personas. No se toleran ataques
personales, acoso ni filtraciones de datos privados.
