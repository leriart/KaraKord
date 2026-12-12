import { fetchPublicResource } from './links.js';

/**
 * Cliente de generación de imágenes multi-proveedor.
 *
 * El operador elige proveedor y modelo en el dashboard; este módulo traduce esa
 * elección al formato real de cada API. No depende de SDKs: usa `fetch`
 * inyectable para poder probar sin red.
 *
 * Reglas de seguridad:
 * - La clave viaja solo en cabeceras, nunca en la URL ni en los errores.
 * - Los mensajes de error no incluyen el cuerpo completo del proveedor.
 * - Las URL de imagen se descargan con `fetchPublicResource` (SSRF y bytes).
 * - El resultado debe ser una imagen real (firma PNG/JPEG/WEBP/GIF).
 */

export type ImageApiStyle =
  | 'openai-images'
  | 'gemini'
  | 'openrouter-chat'
  | 'aihorde'
  | 'pollinations'
  | 'replicate';

export interface CloudImageTarget {
  /** Id del catálogo: 'openai', 'google', 'xai', 'together', 'fireworks', 'openrouter', ... */
  providerId: string;
  /** URL base compatible con OpenAI del proveedor (configurada por el operador). */
  baseUrl: string;
  apiKey?: string;
  model: string;
  /**
   * Autenticación calculada en cada petición: cabeceras y, si el proveedor lo
   * indica, el host de la cuenta. Sustituye a la clave fija cuando se usan
   * tokens de corta vida (GitHub Copilot).
   */
  resolveAuth?: () => Promise<{ headers: Record<string, string>; baseUrl?: string }>;
  /** Tiempo máximo propio del proveedor; gana si es mayor que el de la petición. */
  timeoutMs?: number;
}

export interface CloudImageRequest {
  prompt: string;
  /** Tamaño pedido, p. ej. '1024x1024'. Solo lo usan los estilos que lo admiten. */
  size?: string;
  /** Imágenes de referencia opcionales (mime + base64 sin prefijo data:). */
  references?: Array<{ mime: string; base64: string }>;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** La petición es de contenido adulto aunque el prompt no lo diga. */
  nsfw?: boolean;
}

export interface CloudImageResult {
  mime: string;
  data: Buffer;
  model: string;
}

/** Error normalizado de un proveedor de imágenes. */
export class ImageProviderError extends Error {
  readonly status?: number;
  readonly retryable: boolean;
  /**
   * Motivo normalizado del proveedor. `input_sensitive` marca que rechazó una
   * imagen de entrada: el texto del error se trunca y el código original se
   * pierde, así que se guarda aparte para poder reintentar sin referencias.
   */
  readonly code?: string;

  constructor(
    message: string,
    options: { status?: number; retryable?: boolean; code?: string } = {},
  ) {
    super(message);
    this.name = 'ImageProviderError';
    if (options.status !== undefined) this.status = options.status;
    this.retryable = options.retryable === true;
    if (options.code !== undefined) this.code = options.code;
  }
}

const DEFAULT_TIMEOUT_MS = 120_000;
const maxTimeoutMs = 10 * 60_000;
const MAX_RESPONSE_BYTES = 30 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 16 * 1024;
const MAX_ERROR_MESSAGE_CHARS = 300;
const ERROR_BODY_CHARS = 200;

/**
 * Elige el formato de API según el proveedor y el modelo.
 *
 * - OpenRouter expone la generación de imágenes por `chat/completions`.
 * - Google usa la API nativa de Gemini (`generateContent`) o de Imagen
 *   (`:predict`); ambas encajan en el estilo `gemini`.
 * - El resto (OpenAI, xAI, Together, Fireworks y compatibles) usa
 *   `/images/generations` compatible con OpenAI.
 */
export function imageApiStyleFor(providerId: string, _model: string): ImageApiStyle {
  const provider = providerId.trim().toLowerCase();
  // Abacus (RouteLLM) también entrega las imágenes por chat.
  if (provider === 'openrouter' || provider === 'abacus') return 'openrouter-chat';
  if (provider === 'aihorde') return 'aihorde';
  if (provider === 'pollinations') return 'pollinations';
  // Replicate usa su propia API de predicciones (modelo + polling).
  if (provider === 'replicate') return 'replicate';
  if (provider === 'google' || provider === 'gemini') return 'gemini';
  return 'openai-images';
}

/**
 * Indica si el estilo puede recibir imágenes de referencia en la misma
 * petición. `/images/generations` no las admite (las ediciones van por
 * `/images/edits` multipart), Imagen tampoco y Gemini/OpenRouter sí.
 */
const NSFW_RE =
  /(?:^|\b)(nsfw|desnud[oa]?|tetas|pechos|culo|nalgas|pene|vagina|sexo|sexual|erotic[oa]?|sensual|lencer[ií]a|bikini|ropa interior|hentai|lewd|explicit|topless|nude)(?:\b|$)/i;
const ANIME_RE =
  /(?:^|\b)(anime|manga|ilustraci[oó]n|chibi|waifu|dibujo|cel.?shad|caricatura|kawaii)(?:\b|$)/i;

/**
 * En Replicate, cada tarea tiene su mejor modelo, pero el modelo del panel
 * manda: Neisa usa Seedream 4.5 para todo, incluidas las peticiones de
 * máxima calidad. Se conserva la firma para no tocar a los llamadores.
 */
/** ¿La petición es de contenido adulto? Se usa para el control de acceso. */
export function looksNsfw(text: string): boolean {
  return NSFW_RE.test(String(text || ''));
}

export function pickImageModel(
  _providerId: string,
  _prompt: string,
  configuredModel: string,
  _nsfwRequested = false,
): string {
  return configuredModel;
}

/**
 * Modelos de Replicate que aceptan imágenes de referencia. Es la lista de
 * respaldo: cuando `models.get` devuelve el esquema, la propiedad real del
 * input manda sobre esta lista.
 */
const REPLICATE_REFERENCE_MODELS = new Set([
  'google/nano-banana',
  'google/nano-banana-2',
  'google/nano-banana-2.1',
  'google/nano-banana-3',
  'google/nano-banana-pro',
  'black-forest-labs/flux-2-pro',
  'black-forest-labs/flux-2-flex',
  'black-forest-labs/flux-2-max',
  'black-forest-labs/flux-2-dev',
  'black-forest-labs/flux-3-image',
  'black-forest-labs/flux-3.1-image',
  'black-forest-labs/flux-kontext-pro',
  'black-forest-labs/flux-kontext-max',
  'bytedance/seedream-4.5',
  'bytedance/seedream-4.5',
  'bytedance/seedream-5-lite',
  'kwaivgi/kling-v4-image',
  'wan-video/wan-2.7-image',
  'wan-video/wan-2.7-image-pro',
  'xai/grok-imagine-image',
  'krea/krea-3',
  'minimax/image-01',
  'ideogram-ai/ideogram-4-5',
  'qwen/qwen-image',
]);

export function imageStyleAcceptsReferences(
  style: ImageApiStyle,
  model = '',
  providerId = '',
): boolean {
  // OpenAI y Copilot admiten referencias por `/images/edits`.
  if (style === 'replicate') return REPLICATE_REFERENCE_MODELS.has(model.trim());
  if (style === 'openai-images') return supportsImageEdits(providerId);
  if (style === 'gemini') return !/^imagen/i.test(model.trim().replace(/^models\//i, ''));
  return true;
}

export async function generateCloudImage(
  target: CloudImageTarget,
  request: CloudImageRequest,
): Promise<CloudImageResult> {
  const style = imageApiStyleFor(target.providerId, target.model);
  const fetchImpl = request.fetchImpl ?? fetch;
  const timeoutMs = clampTimeout(
    Math.max(request.timeoutMs ?? DEFAULT_TIMEOUT_MS, target.timeoutMs ?? 0),
  );
  const signal = combineSignals(request.signal, AbortSignal.timeout(timeoutMs));

  if (style === 'aihorde') {
    return generateHordeImage(target, request, fetchImpl, timeoutMs, signal);
  }
  if (style === 'replicate') {
    return generateReplicateImage(target, request, fetchImpl, timeoutMs, signal);
  }
  if (style === 'pollinations') {
    return generatePollinationsImage(target, request, fetchImpl, timeoutMs, signal);
  }

  try {
    const auth = target.resolveAuth ? await target.resolveAuth() : undefined;
    const effective = auth?.baseUrl ? { ...target, baseUrl: auth.baseUrl } : target;
    const prepared = prepareRequest(style, effective, request);
    if (auth) Object.assign(prepared.headers, auth.headers);
    // Copilot sirve las imágenes bajo /v1; se prueba también la ruta sin
    // versión por si la cuenta la expone así.
    const references = (request.references ?? []).slice(0, MAX_EDIT_REFERENCES);
    const edit =
      style === 'openai-images' && references.length > 0 && supportsImageEdits(target.providerId)
        ? editBody(effective, request, references)
        : null;
    const operation = edit ? 'edits' : 'generations';
    const urls =
      target.providerId.trim().toLowerCase() === 'copilot' && style === 'openai-images'
        ? [
            endpointUrl(effective.baseUrl, `v1/images/${operation}`),
            endpointUrl(effective.baseUrl, `images/${operation}`),
          ]
        : [edit ? endpointUrl(effective.baseUrl, 'images/edits') : prepared.url];
    // En multipart el límite lo pone `fetch`: no se fija content-type a mano.
    if (edit && !edit.json) delete prepared.headers['content-type'];
    let response: Response | undefined;
    for (const url of urls) {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: prepared.headers,
        body: edit ? edit.body : JSON.stringify(prepared.body),
        signal,
      });
      if (response.status !== 404) break;
      if (url !== urls[urls.length - 1]) void response.body?.cancel().catch(() => undefined);
    }
    if (!response) throw new ImageProviderError('sin respuesta del proveedor de imagen');

    if (!response.ok) {
      const detail = sanitize(await readErrorBody(response), target.apiKey);
      throw new ImageProviderError(
        detail ? `HTTP ${response.status}: ${detail}` : `HTTP ${response.status}`,
        {
          status: response.status,
          retryable: response.status === 429 || response.status >= 500,
        },
      );
    }

    const raw = await readLimitedBody(response, MAX_RESPONSE_BYTES);
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(raw).toString('utf8'));
    } catch {
      throw new ImageProviderError('respuesta JSON inválida del proveedor de imagen');
    }

    const extracted = extractImagePayload(style, payload, target.model);
    const image =
      extracted.kind === 'url'
        ? await downloadImage(extracted.url, timeoutMs)
        : decodeBase64Image(extracted.base64);
    return { mime: image.mime, data: image.data, model: target.model };
  } catch (error) {
    throw normalizeError(error, target.apiKey);
  }
}

async function generatePollinationsImage(
  target: CloudImageTarget,
  request: CloudImageRequest,
  fetchImpl: typeof fetch,
  _timeoutMs: number,
  signal: AbortSignal,
): Promise<CloudImageResult> {
  const base = target.baseUrl.replace(/\/+$/, '');
  const match = /^(\d+)x(\d+)$/.exec(request.size ?? '');
  const width = match ? Number(match[1]) : 1024;
  const height = match ? Number(match[2]) : 1024;
  const url =
    base +
    '/prompt/' +
    encodeURIComponent(request.prompt) +
    '?width=' + width + '&height=' + height + '&nologo=true&model=' +
    encodeURIComponent(target.model || 'flux');
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { accept: 'image/*', 'user-agent': 'KaraKord/0.3' },
    signal,
  });
  if (!response.ok) {
    throw new ImageProviderError('HTTP ' + response.status, {
      status: response.status,
      retryable: response.status === 429 || response.status >= 500,
    });
  }
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length === 0) throw new ImageProviderError('respuesta de imagen vacía');
  if (data.length > MAX_RESPONSE_BYTES) throw new ImageProviderError('imagen de respuesta demasiado grande');
  const mime = sniffImageMime(data);
  if (!mime) throw new ImageProviderError('la respuesta del proveedor no es una imagen válida');
  return { mime, data, model: target.model };
}

/**
 * AI Horde: API asíncrona y comunitaria. Se crea el trabajo, se sondea hasta
 * que termina y se descarga la imagen. La clave anónima es 0000000000.
 */
/**
 * Replicate: se crea una predicción del modelo y se espera a que termine.
 * El identificador es `owner/modelo` y el prompt va en `input`. Los modelos
 * de la comunidad permiten contenido adulto; el filtro depende del modelo
 * elegido, no de la API.
 */
/** Modelos que aceptan `disable_safety_checker` en su input. */
const SAFETY_TOGGLE_MODELS = new Set(['datacte/proteus-v0.3']);

/**
 * Modelos cuyo filtro de seguridad se desactiva siempre.
 *
 * Son las imágenes de Neisa: el filtro por defecto recorta ropa y poses
 * normales, y en la API de Replicate estos modelos permiten apagarlo. Solo
 * queda el bloqueo de contenido ilegal (CSAM), que no se toca.
 */
const ALWAYS_DISABLE_SAFETY_MODELS = new Set(['bytedance/seedream-4.5']);

/** Propiedades del objeto `Input` del esquema OpenAPI de una versión. */
export interface ReplicateInputProperty {
  type?: string;
  default?: unknown;
  enum?: unknown[];
  items?: { type?: string };
  minimum?: number;
  maximum?: number;
}

export type ReplicateInputSchema = Record<string, ReplicateInputProperty>;

export interface ReplicateInputOptions {
  model: string;
  prompt: string;
  size?: string;
  dataUrls?: string[];
  nsfw?: boolean;
  /** Propiedades del Input del esquema OpenAPI, si se conocen. */
  schema?: ReplicateInputSchema;
}

/** Orden de preferencia para la propiedad que recibe las referencias. */
const REPLICATE_REFERENCE_PROPERTIES = [
  'image_input',
  'input_images',
  'input_image',
  'images',
  'image',
  'reference_images',
  'ref_images',
  'init_image',
  'start_image',
] as const;

/** Relaciones de aspecto razonables para modelos que no listan un enum. */
const ASPECT_RATIO_STEPS: ReadonlyArray<{ label: string; ratio: number }> = [
  { label: '1:1', ratio: 1 },
  { label: '16:9', ratio: 16 / 9 },
  { label: '9:16', ratio: 9 / 16 },
  { label: '4:3', ratio: 4 / 3 },
  { label: '3:4', ratio: 3 / 4 },
  { label: '3:2', ratio: 3 / 2 },
  { label: '2:3', ratio: 2 / 3 },
  { label: '21:9', ratio: 21 / 9 },
  { label: '9:21', ratio: 9 / 21 },
  { label: '5:4', ratio: 5 / 4 },
  { label: '4:5', ratio: 4 / 5 },
];

/**
 * Constructor puro del `input` de una predicción de Replicate.
 *
 * Con esquema, solo se envían propiedades que el modelo declara (los modelos
 * estrictos rechazan claves desconocidas). Sin esquema se conserva el
 * comportamiento histórico por familia de modelos.
 */
export function buildReplicateInput(options: ReplicateInputOptions): Record<string, unknown> {
  const schema = options.schema;
  if (!schema || Object.keys(schema).length === 0) return legacyReplicateInput(options);

  const dataUrls = options.dataUrls ?? [];
  const dimensions = parseImageSize(options.size);
  const promptKey = hasReplicateProperty(schema, 'prompt')
    ? 'prompt'
    : hasReplicateProperty(schema, 'text')
      ? 'text'
      : 'prompt';
  const input: Record<string, unknown> = { [promptKey]: options.prompt };

  // Referencias: la primera propiedad conocida que exista en el esquema.
  if (dataUrls.length > 0) {
    const key = REPLICATE_REFERENCE_PROPERTIES.find((name) => hasReplicateProperty(schema, name));
    if (key) {
      const property = schema[key]!;
      input[key] = isArrayProperty(property) ? [...dataUrls] : dataUrls[0];
    }
  }

  // Tamaño: relación de aspecto, píxeles o el string tal cual.
  if (hasReplicateProperty(schema, 'aspect_ratio')) {
    if (dimensions) {
      input.aspect_ratio = nearestAspectRatio(dimensions, schema.aspect_ratio?.enum);
    }
  } else if (hasReplicateProperty(schema, 'width') && hasReplicateProperty(schema, 'height')) {
    if (dimensions) {
      input.width = dimensions.width;
      input.height = dimensions.height;
    }
  } else if (hasReplicateProperty(schema, 'size') && options.size) {
    input.size = options.size;
  }

  // Calidad: FLUX 3.1 elige el modo y los megapíxeles con propiedades propias.
  if (options.model.startsWith('black-forest-labs/flux-3.1')) {
    const modeValues = enumStrings(schema.mode);
    if (modeValues.includes('quality')) input.mode = 'quality';
    const resolutionValues = enumStrings(schema.resolution);
    const preferred = ['4MP', '4mp', '4K', '4k'];
    const resolution = preferred.find((value) => resolutionValues.includes(value));
    if (resolution) input.resolution = resolution;
    // Tolerancia máxima de moderación: el default (2) censura de más en
    // retratos y ropa normal. El máximo del esquema es el más permisivo.
    if (isIntegerProperty(schema.safety_tolerance)) {
      const max = schema.safety_tolerance.maximum;
      input.safety_tolerance = typeof max === 'number' ? max : 4;
    }
  }

  // Modelos con tamaño por niveles (Seedream: 2K/4K/custom) no aceptan "WxH".
  if (!hasReplicateProperty(schema, 'aspect_ratio')) {
    const sizeValues = enumStrings(schema.size);
    if (sizeValues.includes('2K')) input.size = '2K';
  }

  // Cantidad: una imagen; no se pisa un default distinto del modelo.
  for (const key of ['num_outputs', 'num_images', 'n']) {
    const property = schema[key];
    if (!property) continue;
    if (property.default === undefined || property.default === 1) input[key] = 1;
    break;
  }

  // Formato de salida: PNG si el enum lo permite; si no, el primero del enum.
  const format = schema.output_format;
  if (format) {
    const values = Array.isArray(format.enum)
      ? format.enum.filter((value): value is string => typeof value === 'string')
      : [];
    input.output_format = values.length === 0 ? 'png' : values.includes('png') ? 'png' : values[0] ?? 'png';
  }

  // El filtro solo se toca cuando el modelo expone el interruptor.
  if (
    isBooleanProperty(schema.disable_safety_checker) &&
    (options.nsfw || ALWAYS_DISABLE_SAFETY_MODELS.has(options.model))
  ) {
    input.disable_safety_checker = true;
  }

  return input;
}

/** Fallback sin esquema: reglas por familia vigentes antes del mapeo genérico. */
function legacyReplicateInput(options: ReplicateInputOptions): Record<string, unknown> {
  const model = options.model;
  const dataUrls = options.dataUrls ?? [];
  const dimensions = parseImageSize(options.size);
  const input: Record<string, unknown> = { prompt: options.prompt };

  if (/^google\/nano-banana/.test(model)) {
    // Nano Banana usa aspect_ratio y acepta varias referencias.
    input.output_format = 'png';
    if (dataUrls.length > 0) input.image_input = [...dataUrls];
  } else {
    input.num_outputs = 1;
    if (dimensions) {
      input.width = dimensions.width;
      input.height = dimensions.height;
    }
    if (model.startsWith('black-forest-labs/flux-2') && dataUrls.length > 0) {
      input.input_images = [...dataUrls];
    } else if (/flux-kontext-(pro|max)/.test(model) && dataUrls[0]) {
      input.input_image = dataUrls[0];
    } else if (model.startsWith('black-forest-labs/flux-3')) {
      const reference = flux3ReferenceProperty(model);
      const value = reference.multi ? [...dataUrls] : dataUrls[0];
      if (value !== undefined) input[reference.key] = value;
    }
  }

  if (options.nsfw && SAFETY_TOGGLE_MODELS.has(model)) input.disable_safety_checker = true;
  return input;
}

/**
 * FLUX 3 usa `input_image` escalar; las variantes con «multi» en el nombre
 * aceptan varias. Con esquema disponible, la propiedad real manda.
 */
function flux3ReferenceProperty(model: string): { key: string; multi: boolean } {
  return /flux-3[^/]*multi/.test(model)
    ? { key: 'input_images', multi: true }
    : { key: 'input_image', multi: false };
}

function enumStrings(property: ReplicateInputSchema[string] | undefined): string[] {
  if (!property || !Array.isArray(property.enum)) return [];
  return property.enum.filter((value): value is string => typeof value === 'string');
}

function hasReplicateProperty(schema: ReplicateInputSchema, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(schema, key);
}

function isArrayProperty(property: ReplicateInputProperty): boolean {
  if (property.type === 'array') return true;
  if (typeof property.items?.type === 'string') return true;
  return Array.isArray(property.default);
}

function isBooleanProperty(property: ReplicateInputProperty | undefined): boolean {
  return Boolean(property) && (property?.type === undefined || property.type === 'boolean');
}

function isIntegerProperty(property: ReplicateInputProperty | undefined): boolean {
  return property?.type === 'integer' || property?.type === 'number';
}

function parseImageSize(size: string | undefined): { width: number; height: number } | undefined {
  const match = /^(\d+)x(\d+)$/.exec(size ?? '');
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

/**
 * Relación de aspecto más cercana al tamaño pedido. Si el esquema publica un
 * `enum`, se elige dentro de él; los valores no numéricos (p. ej.
 * «match_input_image») solo se usan cuando no hay ninguno comparable.
 */
function nearestAspectRatio(
  size: { width: number; height: number },
  choices: unknown[] | undefined,
): string {
  const target = size.width / size.height;
  const allowed = (choices ?? []).filter((value): value is string => typeof value === 'string');
  if (allowed.length === 0) return closestRatio(ASPECT_RATIO_STEPS, target).label;

  const parsed = allowed
    .map((label) => ({ label, ratio: parseAspectRatio(label) }))
    .filter((entry): entry is { label: string; ratio: number } => entry.ratio !== null);
  if (parsed.length === 0) return allowed[0] ?? '1:1';
  return closestRatio(parsed, target).label;
}

function parseAspectRatio(label: string): number | null {
  const match = /^(\d+(?:\.\d+)?)[:/](\d+(?:\.\d+)?)$/.exec(label.trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!(width > 0 && height > 0)) return null;
  return width / height;
}

function closestRatio(
  candidates: ReadonlyArray<{ label: string; ratio: number }>,
  target: number,
): { label: string; ratio: number } {
  let best = candidates[0]!;
  let bestDistance = Math.abs(Math.log(best.ratio / target));
  for (const candidate of candidates.slice(1)) {
    const distance = Math.abs(Math.log(candidate.ratio / target));
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

interface ReplicateModelCacheEntry {
  version: string | null;
  inputProperties?: ReplicateInputSchema;
  expiresAt: number;
}

/** Cache por modelo: versión y esquema de entrada; la versión no cambia entre peticiones. */
const REPLICA_CACHE_TTL_MS = 60 * 60_000;
const REPLICA_CACHE_MAX_ENTRIES = 200;
const replicaVersionCache = new Map<string, ReplicateModelCacheEntry>();

function readReplicaCache(model: string): ReplicateModelCacheEntry | undefined {
  const entry = replicaVersionCache.get(model);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    replicaVersionCache.delete(model);
    return undefined;
  }
  return entry;
}

/** Purga expirados y entradas antiguas al insertar; no usa timers. */
function writeReplicaCache(
  model: string,
  entry: { version: string | null; inputProperties?: ReplicateInputSchema },
): void {
  const now = Date.now();
  for (const [key, value] of replicaVersionCache) {
    if (value.expiresAt <= now) replicaVersionCache.delete(key);
  }
  while (replicaVersionCache.size >= REPLICA_CACHE_MAX_ENTRIES) {
    const oldest = replicaVersionCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    replicaVersionCache.delete(oldest);
  }
  const stored: ReplicateModelCacheEntry = { version: entry.version, expiresAt: now + REPLICA_CACHE_TTL_MS };
  if (entry.inputProperties) stored.inputProperties = entry.inputProperties;
  replicaVersionCache.set(model, stored);
}

/** Propiedades del `Input` del esquema OpenAPI; `undefined` si no sirve. */
function inputPropertiesFromSchema(value: unknown): ReplicateInputSchema | undefined {
  const schemas = asRecord(asRecord(value).components).schemas;
  const input = asRecord(asRecord(schemas).Input).properties;
  if (!input || typeof input !== 'object') return undefined;
  const properties: ReplicateInputSchema = {};
  for (const [key, raw] of Object.entries(input)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const property = asRecord(raw);
    const parsed: ReplicateInputProperty = {};
    if (typeof property.type === 'string') parsed.type = property.type;
    if ('default' in property) parsed.default = property.default;
    if (Array.isArray(property.enum)) parsed.enum = property.enum;
    if (typeof property.minimum === 'number') parsed.minimum = property.minimum;
    if (typeof property.maximum === 'number') parsed.maximum = property.maximum;
    const items = asRecord(property.items);
    if (typeof items.type === 'string') parsed.items = { type: items.type };
    properties[key] = parsed;
  }
  return Object.keys(properties).length > 0 ? properties : undefined;
}

/** Esquema de una versión concreta; un fallo no impide generar. */
async function fetchVersionInputSchema(
  base: string,
  modelName: string,
  version: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<ReplicateInputSchema | undefined> {
  try {
    const response = await fetchImpl(`${base}/models/${modelName}/versions/${version}`, {
      headers,
      signal,
    });
    if (!response.ok) return undefined;
    const info = (await response.json()) as Record<string, unknown>;
    return inputPropertiesFromSchema(info.openapi_schema);
  } catch {
    return undefined;
  }
}

function splitReplicateModel(model: string): { name: string; version: string | null } {
  const [name, version] = model.split(':', 2);
  return { name: name ?? model, version: version?.trim() || null };
}

async function generateReplicateImage(
  target: CloudImageTarget,
  request: CloudImageRequest,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<CloudImageResult> {
  const base = (target.baseUrl || 'https://api.replicate.com/v1').replace(/\/+$/, '');
  const model = target.model.trim();
  if (!/^[\w.-]+\/[\w.-]+/.test(model)) {
    throw new ImageProviderError('el modelo de Replicate debe ser owner/modelo');
  }
  if (!target.apiKey?.trim()) {
    throw new ImageProviderError('falta la clave de Replicate');
  }
  const headers: Record<string, string> = {
    authorization: `Bearer ${target.apiKey.trim()}`,
    'content-type': 'application/json',
  };
  // Las imágenes de Neisa (apariencia y estilo) viajan como data URI.
  // Se deduplican aquí también: repeticiones no aportan al modelo y el filtro
  // de entrada de Replicate rechaza listas con la misma imagen varias veces.
  const references = dedupeDataUrls(request.references ?? []).slice(0, MAX_EDIT_REFERENCES);
  const dataUrls = references.map((ref) => `data:${ref.mime};base64,${ref.base64}`);

  // Resolver la version antes de crear evita un POST que responde 404 y
  // consume el cupo de creacion (Replicate limita a 1 por rafaga). El mismo
  // `models.get` entrega el esquema de entrada del modelo.
  const { name: modelName, version: explicitVersion } = splitReplicateModel(model);
  const cached = readReplicaCache(model);
  let resolvedVersion = cached?.version ?? null;
  let inputSchema = cached?.inputProperties;

  if (explicitVersion) {
    resolvedVersion = explicitVersion;
    if (!cached) {
      inputSchema = await fetchVersionInputSchema(
        base,
        modelName,
        explicitVersion,
        headers,
        signal,
        fetchImpl,
      );
      writeReplicaCache(model, {
        version: resolvedVersion,
        ...(inputSchema ? { inputProperties: inputSchema } : {}),
      });
    }
  } else if (!cached) {
    const infoRes = await fetchImpl(`${base}/models/${modelName}`, { headers, signal });
    if (infoRes.ok) {
      const info = (await infoRes.json()) as Record<string, unknown>;
      const latest = asRecord(info.latest_version);
      resolvedVersion = firstString(latest.id) ?? null;
      inputSchema = inputPropertiesFromSchema(latest.openapi_schema);
      writeReplicaCache(model, {
        version: resolvedVersion,
        ...(inputSchema ? { inputProperties: inputSchema } : {}),
      });
    }
  }

  const input = buildReplicateInput({
    model,
    prompt: request.prompt,
    size: request.size,
    dataUrls,
    nsfw: request.nsfw,
    schema: inputSchema,
  });

  const create = (url: string, body: Record<string, unknown>) =>
    fetchImpl(url, {
      method: 'POST',
      headers: { ...headers, prefer: 'wait' },
      body: JSON.stringify(body),
      signal,
    });

  // Los modelos oficiales aceptan /models/{owner}/{name}/predictions; los de
  // la comunidad suelen exigir la version concreta en /predictions.
  let created = resolvedVersion
    ? await create(`${base}/predictions`, { version: resolvedVersion, input })
    : await create(`${base}/models/${model}/predictions`, { input });

  if (!created.ok) {
    const detail = sanitize(await readErrorBody(created), target.apiKey);
    throw new ImageProviderError(
      detail ? `HTTP ${created.status}: ${detail}` : `HTTP ${created.status}`,
      { status: created.status, retryable: created.status === 429 || created.status >= 500 },
    );
  }

  let prediction = (await created.json()) as Record<string, unknown>;
  const getUrl = firstString(asRecord(prediction.urls).get);
  const deadline = Date.now() + timeoutMs;
  while (
    ['starting', 'processing'].includes(String(prediction.status)) &&
    getUrl &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const poll = await fetchImpl(getUrl, { headers, signal });
    if (!poll.ok) break;
    prediction = (await poll.json()) as Record<string, unknown>;
  }

  if (String(prediction.status) !== 'succeeded') {
    const rawReason = String(prediction.error ?? `estado ${String(prediction.status)}`);
    const reason = sanitize(rawReason, target.apiKey);
    // El motivo se trunca en normalizeError; el código se conserva aquí para
    // que el reintento sin referencias se dispare de forma fiable.
    const inputSensitive =
      /InputImageSensitiveContentDetected|input image may contain sensitive/i.test(rawReason);
    throw new ImageProviderError(`Replicate: ${reason}`, {
      retryable: true,
      ...(inputSensitive ? { code: 'input_sensitive' } : {}),
    });
  }

  const output = prediction.output;
  const url = Array.isArray(output) ? firstString(...output) : firstString(output);
  if (!url) throw new ImageProviderError('Replicate no devolvió ninguna imagen');
  // Algunos modelos devuelven base64 en vez de URL.
  const image = url.startsWith('data:')
    ? decodeBase64Image(stripDataUrl(url))
    : await downloadImage(url, timeoutMs);
  return { mime: image.mime, data: image.data, model };
}

async function generateHordeImage(
  target: CloudImageTarget,
  request: CloudImageRequest,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<CloudImageResult> {
  const base = target.baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    apikey: target.apiKey?.trim() || '0000000000',
    'user-agent': 'KaraKord/0.3 (+https://github.com/leriart/KaraKord)',
  };
  const match = /^(\d+)x(\d+)$/.exec(request.size ?? '');
  const width = align64(match ? Number(match[1]) : 1024);
  const height = align64(match ? Number(match[2]) : 1024);
  const nsfwModel = /nsfw|afterdark|pony|illustrious|noob|hentai|lewd/i.test(target.model);
  const created = await fetchImpl(`${base}/generate/async`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      prompt: request.prompt,
      params: {
        width,
        height,
        steps: 28,
        cfg_scale: 7,
        sampler_name: 'k_euler',
        censor_nsfw: !nsfwModel,
      },
      models: [target.model],
      // Campo de nivel superior: Horde lo usa para saltar workers que censuran.
      nsfw: nsfwModel,
      r2: false,
    }),
    signal,
  });
  if (!created.ok) {
    throw new ImageProviderError(`HTTP ${created.status}`, {
      status: created.status,
      retryable: created.status === 429 || created.status >= 500,
    });
  }
  const job = (await created.json()) as { id?: string };
  if (!job.id) throw new ImageProviderError('AI Horde no devolvió id de trabajo');
  const deadline = Date.now() + timeoutMs;
  // Anónimo tiene límites estrictos: se sondea despacio y se tolera el 429.
  let pollMs = headers.apikey === '0000000000' ? 10_000 : 5_000;
  while (Date.now() < deadline) {
    if (signal.aborted) throw new ImageProviderError('generación cancelada');
    const statusResponse = await fetchImpl(`${base}/generate/status/${job.id}`, { headers, signal });
    if (statusResponse.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      pollMs = Math.min(pollMs * 2, 30_000);
      continue;
    }
    if (!statusResponse.ok) {
      throw new ImageProviderError(`HTTP ${statusResponse.status} al consultar AI Horde`, {
        status: statusResponse.status,
      });
    }
    const status = (await statusResponse.json()) as {
      done?: boolean;
      faulted?: boolean;
      message?: string;
      generations?: Array<{ img?: string }>;
    };
    if (status.faulted) {
      throw new ImageProviderError(status.message || 'el trabajo de AI Horde falló');
    }
    if (status.done) {
      const generation = status.generations?.[0] as { img?: string; censored?: boolean } | undefined;
      if (generation?.censored) {
        throw new ImageProviderError('AI Horde censuró la imagen; el modelo o el worker no permite ese contenido');
      }
      const raw = generation?.img;
      if (!raw) throw new ImageProviderError('AI Horde no devolvió imagen');
      // Según el worker, `img` llega como URL absoluta, ruta relativa o base64.
      let img = raw.trim();
      if (img.startsWith('/')) img = 'https://aihorde.net' + img;
      else if (!/^https?:|^data:/i.test(img) && img.length > 200) {
        img = 'data:image/webp;base64,' + img;
      }
      if (!/^https?:|^data:/i.test(img)) {
        throw new ImageProviderError(
          'AI Horde devolvió una referencia de imagen no soportada: ' + img.slice(0, 60),
        );
      }
      const image = await downloadImage(img, 60_000);
      if (image.data.length < 12_000) {
        throw new ImageProviderError('AI Horde devolvió una imagen vacía');
      }
      return { mime: image.mime, data: image.data, model: target.model };
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new ImageProviderError('AI Horde agotó el tiempo de espera en la cola', { retryable: true });
}

function align64(value: number): number {
  const clamped = Number.isFinite(value) && value > 0 ? value : 1024;
  return Math.min(1024, Math.max(64, Math.round(clamped / 64) * 64));
}

interface PreparedRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

const MAX_EDIT_REFERENCES = 4;

/**
 * Quita referencias repetidas comparando el contenido base64. El mismo archivo
 * suele llegar por varias fuentes (padre, adjuntos, panel) y repetirlo solo
 * engorda la petición: el filtro de entrada del proveedor la rechaza.
 */
function dedupeDataUrls(
  refs: ReadonlyArray<{ mime: string; base64: string }>,
): Array<{ mime: string; base64: string }> {
  const seen = new Set<string>();
  const out: Array<{ mime: string; base64: string }> = [];
  for (const ref of refs) {
    if (seen.has(ref.base64)) continue;
    seen.add(ref.base64);
    out.push(ref);
  }
  return out;
}

/** Proveedores con el formato de OpenAI que aceptan imágenes de entrada. */
function supportsImageEdits(providerId: string): boolean {
  const provider = providerId.trim().toLowerCase();
  return provider === 'openai' || provider === 'copilot';
}

/**
 * Cuerpo de `/images/edits`. Copilot lo recibe en JSON con las imágenes como
 * data URL; OpenAI lo exige en multipart con un archivo por referencia.
 */
function editBody(
  target: CloudImageTarget,
  request: CloudImageRequest,
  references: Array<{ mime: string; base64: string }>,
): { body: string | FormData; json: boolean } {
  if (target.providerId.trim().toLowerCase() === 'copilot') {
    return {
      json: true,
      body: JSON.stringify({
        model: target.model,
        prompt: request.prompt,
        n: 1,
        ...(request.size ? { size: request.size } : {}),
        images: references.map((reference) => ({
          image_url: `data:${reference.mime};base64,${reference.base64}`,
        })),
      }),
    };
  }
  const form = new FormData();
  form.set('model', target.model);
  form.set('prompt', request.prompt);
  if (request.size) form.set('size', request.size);
  references.forEach((reference, index) => {
    const extension = reference.mime === 'image/png' ? 'png' : reference.mime === 'image/webp' ? 'webp' : 'jpg';
    form.append(
      'image[]',
      new Blob([Buffer.from(reference.base64, 'base64')], { type: reference.mime }),
      `referencia-${index + 1}.${extension}`,
    );
  });
  return { json: false, body: form };
}

function prepareRequest(
  style: ImageApiStyle,
  target: CloudImageTarget,
  request: CloudImageRequest,
): PreparedRequest {
  if (style === 'gemini') return prepareGemini(target, request);
  if (style === 'openrouter-chat') return prepareOpenRouter(target, request);
  return prepareOpenAiImages(target, request);
}

function prepareOpenAiImages(
  target: CloudImageTarget,
  request: CloudImageRequest,
): PreparedRequest {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
  const body: Record<string, unknown> = {
    model: target.model,
    prompt: request.prompt,
    n: 1,
  };
  if (request.size) body.size = request.size;
  return { url: endpointUrl(target.baseUrl, 'images/generations'), headers, body };
}

function prepareGemini(target: CloudImageTarget, request: CloudImageRequest): PreparedRequest {
  const model = nativeModelName(target.model);
  const base = nativeGoogleBase(target.baseUrl);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (target.apiKey) headers['x-goog-api-key'] = target.apiKey;
  const encodedModel = encodeURIComponent(model);

  if (/^imagen/i.test(model)) {
    // Imagen no usa generateContent: recibe `instances` y devuelve
    // `predictions[].bytesBase64Encoded`.
    return {
      url: `${base}/models/${encodedModel}:predict`,
      headers,
      body: {
        instances: [{ prompt: request.prompt }],
        parameters: { sampleCount: 1 },
      },
    };
  }

  const parts: Array<Record<string, unknown>> = [{ text: request.prompt }];
  for (const reference of request.references ?? []) {
    parts.push({ inlineData: { mimeType: reference.mime, data: reference.base64 } });
  }
  return {
    url: `${base}/models/${encodedModel}:generateContent`,
    headers,
    body: {
      contents: [{ role: 'user', parts }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
    },
  };
}

function prepareOpenRouter(
  target: CloudImageTarget,
  request: CloudImageRequest,
): PreparedRequest {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
  const references = request.references ?? [];
  const content: unknown =
    references.length === 0
      ? request.prompt
      : [
          { type: 'text', text: request.prompt },
          ...references.map((reference) => ({
            type: 'image_url',
            image_url: { url: `data:${reference.mime};base64,${reference.base64}` },
          })),
        ];
  return {
    url: endpointUrl(target.baseUrl, 'chat/completions'),
    headers,
    body: {
      model: target.model,
      messages: [{ role: 'user', content }],
      ...(target.providerId.trim().toLowerCase() === 'abacus'
        ? { modalities: ['image'], image_config: { num_images: 1, rewrite_prompt: false } }
        : { modalities: ['image', 'text'] }),
    },
  };
}

type ExtractedImage =
  | { kind: 'base64'; base64: string }
  | { kind: 'url'; url: string };

function extractImagePayload(
  style: ImageApiStyle,
  payload: unknown,
  model: string,
): ExtractedImage {
  if (style === 'gemini') return extractGeminiImage(payload, model);
  if (style === 'openrouter-chat') return extractOpenRouterImage(payload);
  return extractOpenAiImage(payload);
}

function extractOpenAiImage(payload: unknown): ExtractedImage {
  const data = asRecord(payload).data;
  if (Array.isArray(data)) {
    for (const entry of data) {
      const item = asRecord(entry);
      const base64 = firstString(item.b64_json, item.b64Json);
      if (base64) return { kind: 'base64', base64: stripDataUrl(base64) };
      const url = firstString(item.url);
      if (url) return { kind: 'url', url };
    }
  }
  throw new ImageProviderError('respuesta sin imagen del proveedor');
}

function extractGeminiImage(payload: unknown, model: string): ExtractedImage {
  const record = asRecord(payload);
  if (/^imagen/i.test(nativeModelName(model))) {
    const predictions = record.predictions;
    if (Array.isArray(predictions)) {
      for (const entry of predictions) {
        const item = asRecord(entry);
        const base64 = firstString(item.bytesBase64Encoded, item.bytes_base64_encoded);
        if (base64) return { kind: 'base64', base64: stripDataUrl(base64) };
        const url = firstString(item.url);
        if (url) return { kind: 'url', url };
      }
    }
    throw new ImageProviderError('respuesta sin imagen de Imagen');
  }

  const candidates = record.candidates;
  if (Array.isArray(candidates)) {
    for (const candidate of candidates) {
      const parts = asRecord(asRecord(candidate).content).parts;
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        const item = asRecord(part);
        const inline = asRecord(item.inlineData ?? item.inline_data);
        const base64 = firstString(inline.data);
        if (base64) return { kind: 'base64', base64: stripDataUrl(base64) };
        const file = asRecord(item.fileData ?? item.file_data);
        const url = firstString(file.fileUri, file.file_uri);
        if (url) return { kind: 'url', url };
      }
    }
  }
  throw new ImageProviderError('respuesta sin imagen de Gemini');
}

function extractOpenRouterImage(payload: unknown): ExtractedImage {
  const choices = asRecord(payload).choices;
  const firstChoice = Array.isArray(choices) ? asRecord(choices[0]) : {};
  const assistant = asRecord(firstChoice.message);
  const images = assistant.images;
  if (Array.isArray(images)) {
    for (const entry of images) {
      const item = asRecord(entry);
      const url = firstString(
        asRecord(item.image_url).url,
        asRecord(item.imageUrl).url,
        item.url,
      );
      if (url) return url.startsWith('data:') ? { kind: 'base64', base64: stripDataUrl(url) } : { kind: 'url', url };
    }
  }
  const content = assistant.content;
  if (Array.isArray(content)) {
    for (const part of content) {
      const item = asRecord(part);
      const url = firstString(asRecord(item.image_url).url, asRecord(item.imageUrl).url);
      if (url) return url.startsWith('data:') ? { kind: 'base64', base64: stripDataUrl(url) } : { kind: 'url', url };
    }
  }
  throw new ImageProviderError('respuesta sin imagen del proveedor');
}

async function downloadImage(url: string, timeoutMs: number): Promise<{ mime: string; data: Buffer }> {
  if (url.startsWith('data:')) {
    const decoded = decodeBase64Image(url);
    if (decoded.data.length > MAX_DOWNLOAD_BYTES) {
      throw new ImageProviderError('imagen de respuesta demasiado grande');
    }
    return decoded;
  }

  // Nunca `fetch` directo: una URL del proveedor también pasa por SSRF y
  // límite de bytes.
  const loaded = await fetchPublicResource(url, {
    timeoutMs,
    maxBytes: MAX_DOWNLOAD_BYTES,
    headers: { accept: 'image/*' },
  });
  if (!loaded.ok || !loaded.body) {
    throw new ImageProviderError(`no se pudo descargar la imagen: ${loaded.error ?? loaded.status}`, {
      ...(loaded.status > 0 ? { status: loaded.status } : {}),
      retryable: loaded.status === 429 || loaded.status >= 500,
    });
  }
  if (!(loaded.contentType ?? '').startsWith('image/')) {
    throw new ImageProviderError('la descarga del proveedor no es una imagen');
  }
  const data = Buffer.from(loaded.body);
  const mime = sniffImageMime(data);
  if (!mime) throw new ImageProviderError('la descarga del proveedor no es una imagen válida');
  return { mime, data };
}

function decodeBase64Image(value: string): { mime: string; data: Buffer } {
  const clean = stripDataUrl(value).replace(/\s+/g, '');
  if (!clean) throw new ImageProviderError('imagen base64 vacía');
  const data = Buffer.from(clean, 'base64');
  if (data.length === 0) throw new ImageProviderError('imagen base64 inválida');
  if (data.length > MAX_RESPONSE_BYTES) throw new ImageProviderError('imagen de respuesta demasiado grande');
  const mime = sniffImageMime(data);
  if (!mime) throw new ImageProviderError('la respuesta del proveedor no es una imagen válida');
  return { mime, data };
}

/** Detecta el tipo real por firma de bytes; la cabecera del proveedor no basta. */
export function sniffImageMime(data: Buffer): string | null {
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  if (data.length >= 6) {
    const head = data.toString('ascii', 0, 6);
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  if (data.length >= 12) {
    if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
      return 'image/webp';
    }
  }
  return null;
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new ImageProviderError('respuesta del proveedor demasiado grande');
  }
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) throw new ImageProviderError('respuesta del proveedor demasiado grande');
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ImageProviderError('respuesta del proveedor demasiado grande');
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    const raw = await readLimitedBody(response, MAX_ERROR_BODY_BYTES);
    return Buffer.from(raw).toString('utf8');
  } catch {
    return '';
  }
}

function normalizeError(error: unknown, apiKey?: string): ImageProviderError {
  if (error instanceof ImageProviderError) {
    return new ImageProviderError(redact(error.message, apiKey).slice(0, MAX_ERROR_MESSAGE_CHARS), {
      ...(error.status !== undefined ? { status: error.status } : {}),
      retryable: error.retryable,
      ...(error.code ? { code: error.code } : {}),
    });
  }
  if (isAbortError(error)) {
    return new ImageProviderError('tiempo de espera agotado', { retryable: true });
  }
  const detail = redact(error instanceof Error ? error.message : String(error), apiKey)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ERROR_MESSAGE_CHARS);
  return new ImageProviderError(detail ? `fallo del proveedor de imagen: ${detail}` : 'fallo del proveedor de imagen', {
    retryable: true,
  });
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError' || error.name === 'TimeoutFailure')
  );
}

/** Recorta y elimina cualquier aparición de la clave antes de exponer el error. */
function sanitize(value: string, apiKey?: string): string {
  return redact(value, apiKey).replace(/\s+/g, ' ').trim().slice(0, ERROR_BODY_CHARS);
}

function redact(value: string, apiKey?: string): string {
  if (!apiKey) return value;
  return value.split(apiKey).join('[redactado]');
}

function clampTimeout(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_TIMEOUT_MS;
  return Math.max(1, Math.min(maxTimeoutMs, Math.trunc(value)));
}

function combineSignals(...signals: Array<AbortSignal | undefined>): AbortSignal {
  const active = signals.filter((signal): signal is AbortSignal => Boolean(signal));
  const anySignal = (AbortSignal as typeof AbortSignal & { any?: (items: AbortSignal[]) => AbortSignal }).any;
  if (active.length === 0) return new AbortController().signal;
  if (active.length === 1) return active[0]!;
  if (anySignal) return anySignal(active);

  const controller = new AbortController();
  for (const signal of active) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

function endpointUrl(baseUrl: string, suffix: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (base.endsWith(`/${suffix}`)) return base;
  return `${base}/${suffix}`;
}

function nativeModelName(model: string): string {
  return model.trim().replace(/^models\//i, '');
}

/**
 * Deriva la base nativa de Google a partir de la base compatible con OpenAI:
 * `.../v1beta/openai` -> `.../v1beta`, y añade `/v1beta` si falta versión.
 */
function nativeGoogleBase(baseUrl: string): string {
  let base = baseUrl.trim().replace(/\/+$/, '');
  base = base.replace(/\/openai$/i, '');
  if (!/\/v\d+(?:beta|alpha)?$/i.test(base)) base = `${base}/v1beta`;
  return base;
}

function stripDataUrl(value: string): string {
  const match = /^data:[^;,]+;base64,(.*)$/s.exec(value);
  return match?.[1] ?? value;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}
