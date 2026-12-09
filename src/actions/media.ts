import { MEME_TEMPLATES, type MemeSpec } from '../filter/participation.js';

const MEME_TEMPLATE_SET = new Set<string>(MEME_TEMPLATES);

export interface GifSearchOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface TenorResponse {
  results?: Array<{
    media_formats?: Record<string, { url?: string } | undefined>;
  }>;
}

/**
 * Busca un GIF seguro en Tenor. Sin API key o ante cualquier fallo devuelve
 * null y la respuesta continúa solo con texto.
 *
 * Nota de seguridad: el host de Tenor esta hardcodeado (endpoint del
 * operador), asi que la busqueda no acepta URLs del usuario. La URL del
 * resultado es contenido de terceros y solo se devuelve si pasa
 * `isSafeMediaUrl`; aqui no se descarga.
 */
export async function searchTenorGif(
  query: string,
  options: GifSearchOptions = {},
): Promise<string | null> {
  const apiKey = options.apiKey?.trim();
  const cleanQuery = query.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!apiKey || cleanQuery.length < 2) return null;
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = new URL('https://tenor.googleapis.com/v2/search');
  endpoint.searchParams.set('q', cleanQuery);
  endpoint.searchParams.set('key', apiKey);
  endpoint.searchParams.set('limit', '1');
  endpoint.searchParams.set('contentfilter', 'high');
  endpoint.searchParams.set('media_filter', 'gif,tinygif');
  try {
    const response = await fetchImpl(endpoint, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 4_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as TenorResponse;
    const formats = data.results?.[0]?.media_formats;
    const candidate = formats?.gif?.url ?? formats?.tinygif?.url;
    return isSafeMediaUrl(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * Construye una URL de meme con memegen.link. La plantilla debe estar en la
 * lista permitida y el texto se escapa para no romper la ruta.
 */
export function buildMemeUrl(meme: MemeSpec | null): string | null {
  if (!meme || !MEME_TEMPLATE_SET.has(meme.template)) return null;
  const top = memeSegment(meme.topText);
  const bottom = memeSegment(meme.bottomText);
  if (top === '_' && bottom === '_') return null;
  return `https://api.memegen.link/images/${meme.template}/${encodeURIComponent(top)}/${encodeURIComponent(bottom)}.jpg?width=800`;
}

export function isSafeMediaUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return (
      url.hostname === 'media.tenor.com' ||
      url.hostname === 'media1.tenor.com' ||
      url.hostname === 'c.tenor.com' ||
      url.hostname === 'api.memegen.link'
    );
  } catch {
    return false;
  }
}

function memeSegment(text: string): string {
  const escaped = text
    .normalize('NFKC')
    .trim()
    .slice(0, 120)
    .replace(/%/g, '~p')
    .replace(/\?/g, '~q')
    .replace(/&/g, '~a')
    .replace(/#/g, '~h')
    .replace(/\//g, '~s')
    .replace(/\\/g, '~b')
    .replace(/</g, '~l')
    .replace(/>/g, '~g')
    .replace(/'/g, "''")
    .replace(/_/g, '__')
    .replace(/-/g, '--')
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}~_.!?,:;()'-]/gu, '');
  return escaped || '_';
}
