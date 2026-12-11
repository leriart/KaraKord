# Catálogo de Replicate en el panel

> Propósito: explicar cómo KaraKord consulta los modelos de imagen de Replicate,
> qué devuelve `GET /api/providers/replicate/models` y cómo cae al catálogo
> estático cuando no hay conexión.

## Qué resuelve

Replicate no tiene un listado plano de modelos útiles: su API mezcla modelos de
todo tipo y pagina los resultados. El panel necesita una lista corta, ordenada y
solo de imagen, con una recomendación por caso de uso. El módulo
`src/actions/replicateModels.ts` hace esa traducción.

## Endpoints usados

Todos con `Authorization: Bearer <token>`:

| Petición | Uso |
| --- | --- |
| `GET /v1/collections/text-to-image` | Colección oficial de texto a imagen. Es la fuente por defecto. |
| `GET /v1/search?query=<texto>&limit=50` | Búsqueda libre cuando el panel filtra por texto. |

La búsqueda puede devolver modelos, colecciones y documentación; solo se
conservan entradas con `owner` y `name` válidos. Para decidir si un resultado es
de imagen se revisa el esquema (`latest_version.openapi_schema`): la entrada debe
declarar `prompt` o `text` y la salida debe ser una imagen (URL o lista de URLs).
Sin esquema de salida se aceptan señales de imagen en la entrada, las etiquetas
o la descripción. No se inventan campos que la API no envíe.

## Normalización

Cada modelo se expone como `ReplicateImageModel`:

- `id`: `owner/name`, el identificador que usa la API de predicciones.
- `name` y `description`: texto legible.
- `kind`: siempre `image`.
- `runCount`, `coverUrl`, `url`: datos de la API cuando existen.
- `official`: solo si la API trae `official` o `is_official`; nunca se deduce.
- `references`: `true` si el esquema de entrada admite `image_input`,
  `input_images`, `input_image`, `image`, `images`, `reference_images`,
  `ref_images`, `init_image` o `start_image`. `undefined` si no hay esquema.
- `recommended`: etiqueta corta si el modelo está en la tabla del proyecto.
- `source`: `live` si vino de la API, `catalog` si es el catálogo estático.

Se descartan duplicados y entradas sin `owner`/`name` válidos. El orden es:
recomendados primero, en el orden de la tabla, y luego por `runCount` de mayor a
menor.

## Recomendados del proyecto

| Modelo | Para qué sirve |
| --- | --- |
| `google/nano-banana-3` | Mejor en general: referencias, edición, fondos transparentes y hasta 8K. Opción por defecto. |
| `google/nano-banana-2.1` | Generación y edición con hasta 14 referencias y salida 4K. |
| `black-forest-labs/flux-3.1-image` | Máxima calidad: hasta 10 referencias y 4K en modo `quality`. |
| `black-forest-labs/flux-2-max` | Fidelidad y consistencia probadas. |
| `black-forest-labs/flux-2-pro` | Equilibrio calidad/precio. |
| `black-forest-labs/flux-2-klein-4b` | Casi en tiempo real. |
| `prunaai/z-image-turbo` | Rápido y barato. |
| `bytedance/seedream-5-lite` | Cinemático con razonamiento. |
| `bytedance/seedream-4.5` | 4K con 14 referencias. |
| `kwaivgi/kling-v4-image` | Series de personaje consistentes y 8K. |
| `xai/grok-imagine-image` | Estética anime y cinematográfica. |
| `openai/gpt-image-2` | Texto dentro de la imagen y edición precisa. |

`best` es `google/nano-banana-3`.

### Modelos que no se ofrecen para generar

- Retirados o inexistentes: `google/imagen-4-ultra`, `google/imagen-4-fast` y
  `bytedance/seedream-5`.
- Vectores SVG (`-svg`): el proyecto entrega imágenes raster.
- `comfyui/any-comfyui-workflow`: exige un workflow, no un prompt.
- Modelos que exigen una imagen de entrada (editores como
  `black-forest-labs/flux-kontext-*`): aparecen en la API, pero no se listan
  como generadores desde texto.

La colección y la búsqueda de Replicate pueden incluir modelos nuevos sin que
el proyecto los conozca: se muestran igualmente y se generan con el esquema de
entrada que devuelve la API. Si un modelo no trae esquema, se usa el mapeo
conservador por familia.

## Caché y errores

- Caché en memoria con clave `baseUrl | query | clave presente`. La clave de API
  nunca se guarda.
- TTL de 10 minutos, máximo 20 entradas; al insertar se purga lo caducado y, si
  sigue lleno, la entrada más antigua. `refresh=1` salta la caché.
- Tiempo máximo de 8 s y tope de 2 MB por respuesta.
- Cualquier fallo devuelve el catálogo estático con un `error` corto
  («Replicate no respondió», «clave inválida», etc.). No se propaga el cuerpo
  crudo ni la clave.

## Respuesta del panel

`GET /api/providers/replicate/models` (admin) acepta:

- `query`: texto de búsqueda, máximo 80 caracteres; se codifica antes de entrar
  en la URL.
- `refresh=1`: ignora la caché.

Devuelve:

```json
{
  "models": [],
  "source": "live",
  "best": "google/nano-banana-3",
  "recommended": [{ "id": "google/nano-banana-3", "label": "Mejor en general" }],
  "updatedAt": 0,
  "error": "solo si la API falló"
}
```

Si Replicate no está conectado, responde el catálogo estático sin llamar a la
API y añade `requiresConnection: true`. El panel puede así mostrar la lista,
explicar que falta la clave, permitir buscar y elegir el modelo que se usará al
generar imágenes.

## Verificación

```bash
npx vitest run test/replicate-models.test.ts test/dashboard-providers.test.ts
npm run typecheck
```
