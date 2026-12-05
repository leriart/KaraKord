/**
 * Búsqueda web con SearXNG.
 *
 * SearXNG es un metabuscador open source (AGPL-3.0) que se puede autoalojar y
 * expone una API JSON en `/search`. KaraKord no depende de ninguna API de
 * pago: solo necesita la URL de una instancia propia con `format: json`
 * habilitado en `search.formats`.
 *
 * La URL la configura un administrador, no el modelo ni un usuario de Discord.
 * Las consultas viajan como parámetros de búsqueda y nunca cambian el host, así
 * que esta herramienta no abre la puerta a SSRF como `read_link`. Aun así, los
 * resultados son contenido de terceros: se tratan como datos no confiables y
 * se limpian antes de devolverlos al modelo.
 */

export type WebSearchTimeRange = '' | 'day' | 'month' | 'year';
export type WebSearchCategory = 'general' | 'news';

export interface WebSearchConfig {
  enabled: boolean;
  provider: 'searxng' | 'duckduckgo' | 'auto';
  url: string;
  duckduckgoUrl: string;
  maxResults: number;
  language: string;
  safeSearch: number;
  timeRange: WebSearchTimeRange;
  category: WebSearchCategory;
  timeoutMs: number;
}

export interface WebSearchInput {
  query: string;
  limit?: number;
  timeRange?: WebSearchTimeRange;
  category?: WebSearchCategory;
}

export interface WebSearchHit {
  title: string;
  url: string;
  snippet?: string;
  engine?: string;
  publishedAt?: string;
}

export interface WebSearchResult {
  ok: boolean;
  query: string;
  results: WebSearchHit[];
  answers: string[];
  error?: string;
}

/** Puerto mínimo para inyectar la búsqueda en el agente y en el respondedor. */
export interface WebSearchPort {
  search(input: WebSearchInput): Promise<WebSearchResult>;
}

export interface WebSearchServiceOptions {
  getConfig: () => WebSearchConfig;
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
  now?: () => number;
}

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;
const MAX_QUERY = 240;
const MAX_TITLE = 200;
const MAX_SNIPPET = 400;
const MAX_ANSWER = 500;
const MAX_BODY_BYTES = 1_024 * 1_024;
const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const MAX_CACHE_ENTRIES = 100;

export class WebSearchService implements WebSearchPort {
  private readonly cache = new Map<string, { at: number; result: WebSearchResult }>();
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly cacheTtlMs: number;

  constructor(private readonly options: WebSearchServiceOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  async search(input: WebSearchInput): Promise<WebSearchResult> {
    const query = typeof input.query === 'string' ? input.query.trim().slice(0, MAX_QUERY) : '';
    if (!query) {
      return { ok: false, query: '', results: [], answers: [], error: 'consulta vacía' };
    }

    const config = this.options.getConfig();
    if (!config.enabled) {
      return { ok: false, query, results: [], answers: [], error: 'búsqueda web desactivada' };
    }

    const limit = clamp(input.limit ?? config.maxResults ?? DEFAULT_LIMIT, 1, MAX_LIMIT);
    const timeRange = input.timeRange ?? config.timeRange;
    const category = input.category ?? config.category;
    const safeSearch = clamp(config.safeSearch, 0, 2);
    const providers: Array<'searxng' | 'duckduckgo'> =
      config.provider === 'auto' ? ['duckduckgo', 'searxng'] : [config.provider];
    let lastFailure: WebSearchResult | undefined;

    for (const provider of providers) {
      let result: WebSearchResult;
      if (provider === 'duckduckgo') {
        const endpoint = duckduckgoEndpoint(
          config.duckduckgoUrl,
          query,
          timeRange,
          safeSearch,
          category,
        );
        if (!endpoint) {
          lastFailure = failure(query, 'URL de DuckDuckGo vacía o inválida');
          continue;
        }
        const cacheKey = `${provider}|${endpoint.toString()}|limit=${limit}|range=${timeRange}|cat=${category}`;
        const cached = this.cache.get(cacheKey);
        if (cached && this.now() - cached.at < this.cacheTtlMs) {
          return { ...cached.result, results: cached.result.results.slice(0, limit) };
        }
        result = await this.requestDuckDuckGo(endpoint, query, limit, config.timeoutMs);
        if (result.ok) this.remember(cacheKey, result);
      } else {
        const endpoint = searchEndpoint(config.url);
        if (!endpoint) {
          lastFailure = failure(query, 'URL de SearXNG vacía o inválida');
          continue;
        }
        const params = new URLSearchParams({
          q: query,
          format: 'json',
          safesearch: String(safeSearch),
        });
        if (config.language && config.language !== 'auto' && config.language !== 'all') {
          params.set('language', config.language);
        }
        if (timeRange) params.set('time_range', timeRange);
        if (category === 'news') params.set('categories', 'news');
        endpoint.search = params.toString();
        const cacheKey = `${provider}|${endpoint.toString()}|limit=${limit}`;
        const cached = this.cache.get(cacheKey);
        if (cached && this.now() - cached.at < this.cacheTtlMs) {
          return { ...cached.result, results: cached.result.results.slice(0, limit) };
        }
        result = await this.request(endpoint, query, limit, config.timeoutMs);
        if (result.ok) this.remember(cacheKey, result);
      }

      if (result.ok) {
        if (result.results.length > 0 || result.answers.length > 0 || config.provider !== 'auto') {
          return result;
        }
        // En modo auto, un proveedor sin resultados deja pasar al siguiente.
      }
      lastFailure = result;
    }

    return (
      lastFailure ?? {
        ok: false,
        query,
        results: [],
        answers: [],
        error: 'no hay proveedor de búsqueda configurado',
      }
    );
  }

  private async requestDuckDuckGo(
    endpoint: URL,
    query: string,
    limit: number,
    timeoutMs: number,
  ): Promise<WebSearchResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), clamp(timeoutMs, 1_000, 30_000));
    timer.unref?.();

    try {
      const response = await this.fetchImpl(endpoint, {
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          accept: 'text/plain, text/markdown;q=0.9, */*;q=0.8',
          'user-agent': 'KaraKord web search (DuckDuckGo reader)',
        },
      });
      if (!response.ok) return failure(query, `DuckDuckGo respondió ${response.status}`);
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        return failure(query, 'la respuesta de DuckDuckGo es demasiado grande');
      }
      const raw = await response.text();
      if (raw.length > MAX_BODY_BYTES) {
        return failure(query, 'la respuesta de DuckDuckGo es demasiado grande');
      }
      if (/bots use DuckDuckGo|anomaly-modal|captcha/i.test(raw)) {
        return failure(query, 'DuckDuckGo pidió CAPTCHA desde esta IP');
      }
      const results = parseDuckDuckGoResults(raw, limit);
      if (results.length === 0) return failure(query, 'DuckDuckGo no devolvió resultados');
      return { ok: true, query, results, answers: [] };
    } catch (error) {
      if (controller.signal.aborted) return failure(query, 'timeout al consultar DuckDuckGo');
      return failure(query, `no se pudo consultar DuckDuckGo: ${describeError(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(
    endpoint: URL,
    query: string,
    limit: number,
    timeoutMs: number,
  ): Promise<WebSearchResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), clamp(timeoutMs, 1_000, 30_000));
    timer.unref?.();

    try {
      const response = await this.fetchImpl(endpoint, {
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          'user-agent': 'KaraKord web search (SearXNG client)',
        },
      });

      if (response.status === 403) {
        return failure(
          query,
          'SearXNG rechazó la petición (403). Activa "json" en search.formats de settings.yml.',
        );
      }
      if (response.status === 429) {
        return failure(query, 'SearXNG limitó las peticiones (429); espera un momento.');
      }
      if (!response.ok) {
        return failure(query, `SearXNG respondió ${response.status}`);
      }
      const declared = Number(response.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        return failure(query, 'la respuesta de SearXNG es demasiado grande');
      }

      const raw = await response.text();
      if (raw.length > MAX_BODY_BYTES) {
        return failure(query, 'la respuesta de SearXNG es demasiado grande');
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch {
        return failure(
          query,
          'SearXNG no devolvió JSON. Revisa la URL y habilita "json" en search.formats.',
        );
      }
      if (!isRecord(parsed)) {
        return failure(query, 'respuesta inesperada de SearXNG');
      }
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return failure(query, clip(parsed.error, 300));
      }

      return {
        ok: true,
        query,
        results: normalizeResults(parsed.results, limit),
        answers: normalizeAnswers(parsed.answers, 3),
      };
    } catch (error) {
      if (controller.signal.aborted) return failure(query, 'timeout al consultar SearXNG');
      return failure(query, `no se pudo consultar SearXNG: ${describeError(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private remember(key: string, result: WebSearchResult): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (typeof oldest === 'string') this.cache.delete(oldest);
    }
    this.cache.set(key, { at: this.now(), result });
  }
}

/**
 * Convierte una configuración de búsqueda en la URL final del endpoint.
 * Acepta tanto `http://host:8080` como `http://host:8080/search`.
 */
export function searchEndpoint(baseUrl: string): URL | null {
  const raw = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    url.hash = '';
    url.search = '';
    const path = url.pathname.replace(/\/+$/, '');
    url.pathname = /\/search$/i.test(path) ? path : `${path}/search`;
    return url;
  } catch {
    return null;
  }
}

/**
 * DuckDuckGo directo bloquea IPs de datacenter con un CAPTCHA. La URL por
 * defecto pasa por Jina Reader, que devuelve el HTML de DuckDuckGo en Markdown.
 * También acepta una URL directa si se despliega un proxy propio.
 */
export function duckduckgoEndpoint(
  baseUrl: string,
  query: string,
  timeRange: WebSearchTimeRange = '',
  safeSearch = 1,
  category: WebSearchCategory = 'general',
): URL | null {
  const raw = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    url.hash = '';
    url.searchParams.set('q', query);
    if (timeRange) {
      const df = timeRange === 'day' ? 'd' : timeRange === 'month' ? 'm' : 'y';
      url.searchParams.set('df', df);
    }
    if (safeSearch > 0) url.searchParams.set('kp', '1');
    if (category === 'news') url.searchParams.set('iar', 'news');
    return url;
  } catch {
    return null;
  }
}

/** Extrae resultados del Markdown que devuelve Jina Reader para DuckDuckGo. */
export function parseDuckDuckGoResults(markdown: string, limit: number): WebSearchHit[] {
  const lines = markdown.split(/\r?\n/);
  const results: WebSearchHit[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < lines.length && results.length < limit; index += 1) {
    const match = /^##\s+\[([^\]]+)\]\(([^)]+)\)\s*$/.exec(lines[index]?.trim() ?? '');
    if (!match) continue;
    const url = decodeDuckDuckGoUrl(match[2] ?? '');
    if (!url || seen.has(url)) continue;
    const title = clip(cleanDuckDuckGoText(match[1] ?? ''), MAX_TITLE);
    if (!title) continue;
    let snippet: string | undefined;
    for (let cursor = index + 1; cursor < Math.min(lines.length, index + 10); cursor += 1) {
      const rawLine = lines[cursor]?.trim() ?? '';
      if (!rawLine) continue;
      if (/^##\s+\[/.test(rawLine)) break;
      if (/^\[!\[/.test(rawLine) || /^!\[/.test(rawLine)) continue;
      const text = cleanDuckDuckGoText(rawLine);
      if (text.length < 20) continue;
      if (/^https?:\/\//i.test(text) || /^[\w.-]+\.[a-z]{2,}\//i.test(text)) continue;
      if (/^image\s/i.test(text)) continue;
      snippet = clip(text, MAX_SNIPPET);
      break;
    }
    seen.add(url);
    results.push({
      title,
      url,
      ...(snippet ? { snippet } : {}),
      engine: 'duckduckgo',
    });
  }
  return results;
}

function decodeDuckDuckGoUrl(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const redirected = url.searchParams.get('uddg');
    const target = redirected ? decodeURIComponent(redirected) : raw;
    return normalizeResultUrl(target);
  } catch {
    return normalizeResultUrl(raw);
  }
}

function cleanDuckDuckGoText(value: string): string {
  return decodeEntities(
    value
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_`>#]/g, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

/**
 * Compacta los resultados para inyectarlos en el prompt del respondedor.
 * Nunca ocupa más de `maxChars` y deja claro cuándo la búsqueda falló.
 */
export function formatWebSearchContext(result: WebSearchResult, maxChars = 1_800): string {
  const header = result.ok
    ? `Resultados de búsqueda web para "${result.query}":`
    : `La búsqueda web para "${result.query}" falló: ${result.error ?? 'error desconocido'}. No inventes datos actuales.`;
  const lines: string[] = [header];
  let used = header.length;

  for (const answer of result.answers) {
    const line = `Respuesta directa: ${answer}`;
    if (used + line.length > maxChars) break;
    lines.push(line);
    used += line.length + 1;
  }

  result.results.forEach((hit, index) => {
    if (!result.ok) return;
    const source = hit.snippet
      ? `${index + 1}. ${hit.title} — ${hit.url}\n   ${hit.snippet}`
      : `${index + 1}. ${hit.title} — ${hit.url}`;
    if (used + source.length > maxChars) return;
    lines.push(source);
    used += source.length + 1;
  });

  if (lines.length === 1) lines.push('No se encontraron resultados.');
  return lines.join('\n');
}

function normalizeResults(value: unknown, limit: number): WebSearchHit[] {
  if (!Array.isArray(value)) return [];
  const results: WebSearchHit[] = [];
  const seen = new Set<string>();

  for (const raw of value) {
    if (results.length >= limit) break;
    if (!isRecord(raw)) continue;
    const url = normalizeResultUrl(raw.url);
    if (!url || seen.has(url)) continue;
    const title = cleanText(raw.title, MAX_TITLE) ?? url;
    const snippet = cleanText(raw.content ?? raw.snippet, MAX_SNIPPET);
    const engine = cleanText(raw.engine, 40);
    const publishedAt = normalizeDate(raw.publishedDate);
    seen.add(url);
    results.push({
      title,
      url,
      ...(snippet ? { snippet } : {}),
      ...(engine ? { engine } : {}),
      ...(publishedAt ? { publishedAt } : {}),
    });
  }
  return results;
}

function normalizeAnswers(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const answers: string[] = [];
  for (const raw of value) {
    const text =
      typeof raw === 'string'
        ? raw
        : isRecord(raw) && typeof raw.answer === 'string'
          ? raw.answer
          : '';
    const clean = cleanText(text, MAX_ANSWER);
    if (clean) answers.push(clean);
    if (answers.length >= limit) break;
  }
  return answers;
}

function normalizeResultUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function normalizeDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text ? clip(text, 40) : undefined;
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = decodeEntities(value.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  return clean ? clip(clean, max) : undefined;
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
    const key = entity.toLowerCase();
    if (key === 'amp') return '&';
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'quot') return '"';
    if (key === 'apos') return "'";
    if (key === 'nbsp') return ' ';
    const numeric = key.startsWith('#x')
      ? Number.parseInt(key.slice(2), 16)
      : key.startsWith('#')
        ? Number.parseInt(key.slice(1), 10)
        : NaN;
    if (!Number.isInteger(numeric) || numeric < 0 || numeric > 0x10ffff) return match;
    try {
      return String.fromCodePoint(numeric);
    } catch {
      return match;
    }
  });
}

function failure(query: string, error: string): WebSearchResult {
  return { ok: false, query, results: [], answers: [], error };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clamp(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function clip(value: string, max: number): string {
  const clean = value.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message.trim() || 'error desconocido').slice(0, 300);
}
