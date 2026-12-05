# GIFs y memes

KaraKord puede elegir y enviar GIFs y memes sin depender de una API key.

## Fuente remota: Openverse

Cuando no hay un GIF local que coincida, el bot busca en
[Openverse](https://openverse.org), un catálogo open source de contenido con
licencias Creative Commons. La API pública no requiere clave; se usa con un
User-Agent identificable, filtros de contenido maduro y un límite de tamaño.
Cada resultado conserva su atribución y licencia para poder mostrarla.

Openverse no es un catálogo de memes: es una fuente amplia de imágenes y GIFs
con licencia. Para humor específico de un servidor conviene usar la biblioteca
local o memes.

## Biblioteca local

Coloca archivos `.gif`, `.png`, `.jpg` o `.webp` en `data/gifs/` y, si quieres
etiquetas, crea `data/gifs/index.json`:

```json
[
  {
    "file": "aplausos.gif",
    "tags": ["aplausos", "bravo", "celebrar"],
    "title": "Aplausos",
    "attribution": "Autor / licencia",
    "license": "CC BY 4.0"
  }
]
```

Si no hay índice, el nombre del archivo se usa como etiqueta. El bot descarga
los GIFs remotos a `data/gifs-cache/` y los envía como adjunto, de modo que no
depende de que el dominio original permita hotlinking.

## Memes

Los memes usan `memegen.link`, un generador open source que no requiere clave.
El juez de participación elige una plantilla y dos textos cortos; el resultado
se envía como imagen o solo como meme cuando el contexto lo permite.

También puedes poner plantillas locales en `data/memes/templates/` con un
`index.json` de `{ "id": "...", "file": "...", "tags": ["..."] }`. Si una
plantilla local o ffmpeg falla, se usa memegen como respaldo.

## Límites

- Solo se aceptan imágenes/GIFs dentro de los límites de tamaño configurados.
- El contenido NSFW o marcado como maduro se descarta.
- Un GIF remoto se descarga una vez y se cachea; no se reenvía basura ni HTML.
- La atribución de Openverse se conserva para respetar la licencia.
