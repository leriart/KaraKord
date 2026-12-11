import { modelsFor } from '../brain/catalog.js';

/**
 * Catálogo de modelos de imagen de Replicate para el panel.
 *
 * Replicate no expone un listado plano de modelos: hay colecciones curadas
 * (`/collections/{slug}`) y una búsqueda en beta (`/search`). Este módulo
 * consulta ambas, normaliza el resultado y cae al catálogo estático del
 * proyecto cuando no hay clave o la API falla.
 *
 * Reglas de seguridad:
 * - La clave solo viaja en `Authorization`; nunca en la URL, la caché ni el
 *   mensaje de error.
 * - La `query` del panel se codifica antes de entrar en la URL.
 * - La respuesta se limita en bytes y tiempo; el cuerpo crudo no se propaga.
 */

export interface ReplicateImageModel {
  /** `owner/name`, el identificador que usa la API de predicciones. */
  id: string;
  /** Nombre legible para el panel. */
  name: string;
  description: string;
  kind: 'image';
  runCount?: number;
  coverUrl?: string;
  /** Página del modelo en Replicate. */
  url?: string;
  official?: boolean;
  /** El esquema de entrada admite imágenes de referencia. */
  references?: boolean;
  /** Etiqueta corta si el modelo está en la tabla de recomendados. */
  recommended?: string;
  source: 'live' | 'catalog';
}

export interface ReplicateCatalogResult {
  models: ReplicateImageModel[];
  source: 'live' | 'catalog';
  /** Mejor modelo para este proyecto. */
  best: string;
  recommended: Array<{ id: string; label: string }>;
  /** Mensaje corto y sanitizado si la API falló. */
  error?: string;
  updatedAt: number;
}

/** Colección oficial de Replicate con modelos de texto a imagen. */
export const REPLICATE_IMAGE_COLLECTION = 'text-to-image';

/** Modelo elegido como mejor opción general del proyecto. */
export const REPLICATE_BEST_MODEL = 'google/nano-banana-3';

/**
 * Recomendados del proyecto, en orden de preferencia. El `label` es el texto
 * corto que el panel muestra junto al modelo.
 */
export const REPLICATE_RECOMMENDED: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'google/nano-banana-3', label: 'Mejor en general' },
  { id: 'google/nano-banana-2.1', label: '4K con 14 referencias' },
  { id: 'black-forest-labs/flux-3.1-image', label: 'Máxima calidad' },
  { id: 'black-forest-labs/flux-2-max', label: 'Fidelidad probada' },
  { id: 'black-forest-labs/flux-2-pro', label: 'Equilibrio calidad/precio' },
  { id: 'black-forest-labs/flux-2-klein-4b', label: 'Casi en tiempo real' },
  { id: 'prunaai/z-image-turbo', label: 'Rápido y barato' },
  { id: 'bytedance/seedream-5-lite', label: 'Cinemático con razonamiento' },
  { id: 'bytedance/seedream-4.5', label: '4K con 14 referencias' },
  { id: 'kwaivgi/kling-v4-image', label: 'Series consistentes y 8K' },
  { id: 'xai/grok-imagine-image', label: 'Anime y cine' },
  { id: 'openai/gpt-image-2', label: 'Texto y edición precisa' },
];

/** Modelos retirados en Replicate que la colección puede seguir mostrando. */
const RETIRED_MODELS = new Set([
  'google/imagen-4-ultra',
  'google/imagen-4-fast',
  'bytedance/seedream-5',
]);

const RECOMMENDED_INDEX = new Map(REPLICATE_RECOMMENDED.map((entry, index) => [entry.id, index]));
const RECOMMENDED_LABEL = new Map(REPLICATE_RECOMMENDED.map((entry) => [entry.id, entry.label]));

const DEFAULT_BASE_URL = 'https://api.replicate.com/v1';
const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 2_000_000;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX_ENTRIES = 20;
const SEARCH_LIMIT = 50;
const MAX_DESCRIPTION_CHARS = 500;
const ID_PART_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Nombres de propiedad que, en el esquema de entrada, indican referencias. */
const REFERENCE_PROPERTIES = new Set([
  'image_input',
  'input_images',
  'input_image',
  'image',
  'images',
  'reference_images',
  'ref_images',
  'init_image',
  'start_image',
]);

/** Clave de caché: nunca contiene la clave de API, solo si está presente. */
interface CacheEntry {
  at: number;
  result: ReplicateCatalogResult;
}

const cache = new Map<string, CacheEntry>();

/** Solo para pruebas y para invalidar el catálogo al cambiar de baseUrl. */
export function clearReplicateModelCache(): void {
  cache.clear();
}

/**
 * Clave de caché estable. La clave de API no entra: solo su presencia, para
 * no mezclar resultados con y sin autenticación.
 */
export function replicateModelsCacheKey(input: {
  baseUrl?: string;
  query?: string;
  apiKey?: string;
}): string {
  const base = normalizeBaseUrl(input.baseUrl) ?? DEFAULT_BASE_URL;
  const query = input.query?.trim() ?? '';
  return `${base}|${query}|${input.apiKey ? 'key' : 'anon'}`;
}

export function isReplicateModelId(value: unknown): boolean {
  return typeof value === 'string' && MODEL_ID_RE.test(value);
}

export async function listReplicateImageModels(input: {
  apiKey?: string;
  baseUrl?: string;
  query?: string;
  refresh?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: () => number;
}): Promise<ReplicateCatalogResult> {
  const now = input.now ?? Date.now;
  const apiKey = input.apiKey?.trim();
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const query = input.query?.trim() ?? '';

  // Sin clave no hay llamada: el panel muestra el catálogo estático y explica
  // que falta la conexión.
  if (!apiKey) return catalogResult(now());
  if (!baseUrl) return catalogResult(now(), 'baseUrl inválida');

  const cacheKey = replicateModelsCacheKey({ baseUrl, query, apiKey });
  if (!input.refresh) {
    const cached = cache.get(cacheKey);
    const nowMs = now();
    if (cached && nowMs - cached.at < CACHE_TTL_MS) return cached.result;
    if (cached) cache.delete(cacheKey);
  }

  const timeoutMs =
    typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)
      ? Math.max(1, Math.trunc(input.timeoutMs))
      : DEFAULT_TIMEOUT_MS;
  const fetchImpl = input.fetchImpl ?? fetch;
  const url = query
    ? `${baseUrl}/search?query=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}`
    : `${baseUrl}/collections/${encodeURIComponent(REPLICATE_IMAGE_COLLECTION)}`;

  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: 'application/json',
      },
      signal: combineSignals(input.signal, AbortSignal.timeout(timeoutMs)),
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return catalogResult(now(), errorForStatus(response.status));
    }

    const text = await readLimitedText(response, MAX_RESPONSE_BYTES);
    if (text === null) return catalogResult(now(), 'respuesta de Replicate demasiado grande');

    let payload: unknown;
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      return catalogResult(now(), 'respuesta de Replicate inválida');
    }

    const entries = query ? searchEntries(payload) : collectionEntries(payload);
    const models = normalizeModels(entries, query ? 'search' : 'collection');
    const result: ReplicateCatalogResult = {
      models,
      source: 'live',
      best: REPLICATE_BEST_MODEL,
      recommended: REPLICATE_RECOMMENDED.map((entry) => ({ ...entry })),
      updatedAt: now(),
    };
    store(cacheKey, result, now());
    return result;
  } catch (error) {
    // Timeout, aborto o fallo de red: mensaje corto, nunca la causa cruda.
    return catalogResult(now(), 'Replicate no respondió');
  }
}

/** Catálogo estático del proyecto, listo para el panel. */
function catalogResult(updatedAt: number, error?: string): ReplicateCatalogResult {
  const models = modelsFor('replicate').map((model): ReplicateImageModel => {
    const label = RECOMMENDED_LABEL.get(model.id);
    return {
      id: model.id,
      name: model.name,
      description: model.notes ?? '',
      kind: 'image',
      ...(label ? { recommended: label } : {}),
      source: 'catalog',
    };
  });
  return {
    models: sortModels(models),
    source: 'catalog',
    best: REPLICATE_BEST_MODEL,
    recommended: REPLICATE_RECOMMENDED.map((entry) => ({ ...entry })),
    ...(error ? { error } : {}),
    updatedAt,
  };
}

function normalizeModels(entries: unknown[], mode: 'collection' | 'search'): ReplicateImageModel[] {
  const byId = new Map<string, ReplicateImageModel>();
  for (const entry of entries) {
    const record = unwrapModel(entry);
    if (!record) continue;
    if (mode === 'search' && !looksLikeImageModel(record)) continue;
    const model = normalizeModel(record);
    if (!model || byId.has(model.id)) continue;
    byId.set(model.id, model);
  }
  return sortModels([...byId.values()]);
}

function unwrapModel(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  // La búsqueda puede envolver cada resultado como `{type: 'model', model: {...}}`.
  if (isRecord(value.model)) return value.model;
  return value;
}

function normalizeModel(record: Record<string, unknown>): ReplicateImageModel | null {
  const owner = stringValue(record.owner)?.trim();
  const name = stringValue(record.name)?.trim();
  if (!owner || !name) return null;
  if (!ID_PART_RE.test(owner) || !ID_PART_RE.test(name)) return null;
  const id = `${owner}/${name}`;
  if (!isReplicateModelId(id)) return null;

  const latest = isRecord(record.latest_version) ? record.latest_version : {};
  const properties = inputProperties(latest);
  const description = stringValue(record.description) ?? '';
  if (!isGeneratableModel(id, description, latest, properties)) return null;
  const label = RECOMMENDED_LABEL.get(id);
  const runCount = numberValue(record.run_count);
  const coverUrl = httpUrl(record.cover_image_url);
  const pageUrl = httpUrl(record.url);
  const official =
    typeof record.official === 'boolean'
      ? record.official
      : typeof record.is_official === 'boolean'
        ? record.is_official
        : undefined;

  return {
    id,
    name: prettyName(name),
    description: description.slice(0, MAX_DESCRIPTION_CHARS),
    kind: 'image',
    ...(runCount !== undefined ? { runCount } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    ...(pageUrl ? { url: pageUrl } : {}),
    ...(official !== undefined ? { official } : {}),
    ...(properties ? { references: hasReferenceProperty(properties) } : {}),
    ...(label ? { recommended: label } : {}),
    source: 'live',
  };
}

/** Propiedades de `latest_version.openapi_schema.components.schemas.Input`. */
function inputProperties(latest: Record<string, unknown>): Record<string, unknown> | null {
  const schema = latest.openapi_schema;
  if (!isRecord(schema)) return null;
  const components = isRecord(schema.components) ? schema.components : null;
  const schemas = components && isRecord(components.schemas) ? components.schemas : null;
  const input = schemas && isRecord(schemas.Input) ? schemas.Input : null;
  const properties = input && isRecord(input.properties) ? input.properties : null;
  return properties;
}

function hasReferenceProperty(properties: Record<string, unknown>): boolean {
  return Object.keys(properties).some((key) => REFERENCE_PROPERTIES.has(key));
}

/**
 * Descarta lo que no sirve para «generar una imagen»: modelos retirados,
 * vectores SVG, workflows y editores que exigen una imagen de entrada.
 */
function isGeneratableModel(
  id: string,
  description: string,
  latest: Record<string, unknown>,
  properties: Record<string, unknown> | null,
): boolean {
  if (RETIRED_MODELS.has(id)) return false;
  if (id.endsWith('-svg') || /\bsvg\b/i.test(description)) return false;
  if (id === 'comfyui/any-comfyui-workflow') return false;
  const required = inputRequired(latest);
  if (required.some((key) => REFERENCE_PROPERTIES.has(key))) return false;
  // Un modelo sin prompt no puede generar desde texto.
  if (properties && !('prompt' in properties) && !('text' in properties)) return false;
  return true;
}

/** Propiedades obligatorias de `Input.required`. */
function inputRequired(latest: Record<string, unknown>): string[] {
  const schema = latest.openapi_schema;
  if (!isRecord(schema)) return [];
  const components = isRecord(schema.components) ? schema.components : null;
  const schemas = components && isRecord(components.schemas) ? components.schemas : null;
  const input = schemas && isRecord(schemas.Input) ? schemas.Input : null;
      const required = input && Array.isArray(input.required) ? input.required : [];
  return required.filter((value): value is string => typeof value === 'string');
}

function looksLikeImageModel(record: Record<string, unknown>): boolean {
  const latest = isRecord(record.latest_version) ? record.latest_version : {};
  const properties = inputProperties(latest);
  const hasPrompt = Boolean(properties && ('prompt' in properties || 'text' in properties));
  if (!hasPrompt) return false;
  // Un LLM también acepta `prompt`: la salida tiene que ser una imagen (URL).
  if (hasImageOutput(latest)) return true;
  // Sin esquema de salida, exige señales de imagen en la entrada o en las
  // etiquetas que devuelve la búsqueda.
  if (
    properties &&
    Object.keys(properties).some((key) =>
      ['aspect_ratio', 'width', 'height', 'image_input', 'input_images', 'input_image', 'image', 'output_format', 'num_outputs'].includes(key),
    )
  ) {
    return true;
  }
  const tags = isRecord(record.metadata) && Array.isArray(record.metadata.tags)
    ? record.metadata.tags.filter((tag): tag is string => typeof tag === 'string')
    : [];
  if (tags.some((tag) => /image|text-to-image|image-to-image/i.test(tag))) return true;
  const description = stringValue(record.description) ?? '';
  return /im[aá]gen|image|ilustraci[oó]n|illustration/i.test(description);
}

/** ¿El esquema de salida declara una imagen (URL o lista de URLs)? */
function hasImageOutput(latest: Record<string, unknown>): boolean {
  const schema = latest.openapi_schema;
  if (!isRecord(schema)) return false;
  const components = isRecord(schema.components) ? schema.components : null;
  const schemas = components && isRecord(components.schemas) ? components.schemas : null;
  const output = schemas && isRecord(schemas.Output) ? schemas.Output : null;
  if (!output) return false;
  const isUri = (value: unknown): boolean =>
    isRecord(value) && (value.format === 'uri' || value.format === 'data-url');
  if (isUri(output)) return true;
  if (output.type === 'array' && isRecord(output.items) && isUri(output.items)) return true;
  // Algunos modelos devuelven un objeto {image: url} o {images: [url]}.
  const properties = isRecord(output.properties) ? output.properties : null;
  if (!properties) return false;
  return ['image', 'images', 'url', 'output'].some((key) => key in properties);
}

function collectionEntries(payload: unknown): unknown[] {
  if (!isRecord(payload)) return [];
  return Array.isArray(payload.models) ? payload.models : [];
}

function searchEntries(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];
  if (Array.isArray(payload.results)) return payload.results;
  if (Array.isArray(payload.models)) return payload.models;
  return [];
}

/** Recomendados primero (orden de tabla) y luego por `runCount` descendente. */
function sortModels(models: ReplicateImageModel[]): ReplicateImageModel[] {
  const rank = (model: ReplicateImageModel): number =>
    RECOMMENDED_INDEX.get(model.id) ?? REPLICATE_RECOMMENDED.length;
  return [...models].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    const byRuns = (b.runCount ?? 0) - (a.runCount ?? 0);
    if (byRuns !== 0) return byRuns;
    return 0;
  });
}

function store(key: string, result: ReplicateCatalogResult, nowMs: number): void {
  if (cache.size >= CACHE_MAX_ENTRIES && !cache.has(key)) {
    // Purga lo caducado y, si sigue lleno, la entrada más antigua.
    for (const [entryKey, entry] of cache) {
      if (nowMs - entry.at >= CACHE_TTL_MS) cache.delete(entryKey);
    }
    while (cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
  }
  cache.set(key, { at: nowMs, result });
}

function errorForStatus(status: number): string {
  if (status === 401 || status === 403) return 'clave inválida';
  if (status === 404) return 'catálogo no disponible';
  if (status === 429) return 'Replicate limitó las peticiones';
  if (status >= 500) return 'Replicate no respondió';
  return `Replicate respondió HTTP ${status}`;
}

async function readLimitedText(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) return null;
    return new TextDecoder().decode(buffer);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock?.();
  }
  return text + decoder.decode();
}

function normalizeBaseUrl(value: string | undefined): string | null {
  const raw = (value ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  if (!raw) return DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return raw;
}

function combineSignals(signal: AbortSignal | undefined, timeout: AbortSignal): AbortSignal {
  const anySignal = (
    AbortSignal as typeof AbortSignal & { any?: (items: AbortSignal[]) => AbortSignal }
  ).any;
  if (anySignal) return anySignal(signal ? [signal, timeout] : [timeout]);
  const controller = new AbortController();
  for (const source of signal ? [signal, timeout] : [timeout]) {
    if (source.aborted) {
      controller.abort(source.reason);
      break;
    }
    source.addEventListener('abort', () => controller.abort(source.reason), { once: true });
  }
  return controller.signal;
}

function prettyName(value: string): string {
  return value
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => (/^v\d/i.test(part) ? `V${part.slice(1)}` : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
}

function httpUrl(value: unknown): string | undefined {
  const raw = stringValue(value)?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.trunc(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
