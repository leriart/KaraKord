import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Lectura segura de enlaces.
 *
 * Reglas:
 * - Solo http/https, sin credenciales en la URL y sin puertos no estandar.
 * - Se bloquean localhost, nombres internos y direcciones IP privadas,
 *   loopback, link-local, metadata de nube, multicast y rangos reservados.
 * - El DNS se resuelve antes del fetch y se valida cada direccion. Esto reduce
 *   el SSRF clasico, pero no elimina por completo el DNS rebinding: entre
 *   nuestra resolucion y la que hace fetch podria cambiar el registro. Para una
 *   defensa completa haria falta fijar el socket/`lookup` del cliente HTTP.
 * - Limite de bytes y tiempo, tipos de contenido permitidos y sin ejecutar JS.
 */

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;
const EXCERPT_LIMIT = 1_000;
const MAX_TITLE = 300;
const MAX_DESCRIPTION = 500;
const ALLOWED_CONTENT_TYPES = new Set(['text/html', 'text/plain']);

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type LinkLookupResult =
  | ReadonlyArray<ResolvedAddress | string>
  | ResolvedAddress
  | string
  | null
  | undefined;

/**
 * Lookup inyectable. Acepta la forma de `dns.lookup(..., { all: true })` y
 * tambien arreglos de strings para facilitar las pruebas.
 */
export type LinkLookup = (hostname: string) => LinkLookupResult | Promise<LinkLookupResult>;

export interface LinkPreviewOptions {
  fetchImpl?: typeof fetch;
  lookup?: LinkLookup;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface LinkPreview {
  ok: boolean;
  url: string;
  title?: string;
  description?: string;
  siteName?: string;
  image?: string;
  text?: string;
  error?: string;
}

const defaultLookup: LinkLookup = async (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

/**
 * Extrae enlaces http/https de un texto, sin duplicados, conservando el orden
 * y el formato original (salvo puntuacion final de la frase).
 */
export function extractUrls(text: string, max = 3): string[] {
  if (typeof text !== 'string') return [];
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 3;
  if (limit === 0) return [];

  const found: string[] = [];
  const seen = new Set<string>();
  const pattern = /\bhttps?:\/\/[^\s<>"'`]+/gi;
  for (const match of text.matchAll(pattern)) {
    const raw = match[0].replace(/[.,;:!?)\]}>'"]+$/g, '');
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (!parsed.hostname) continue;
      const key = parsed.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(raw);
      if (found.length >= limit) break;
    } catch {
      // Texto con forma de URL pero invalido: se ignora.
    }
  }
  return found;
}

/**
 * Descarga y resume un enlace. Nunca lanza: cualquier fallo se devuelve como
 * `{ ok: false, url, error }` para que el llamador pueda seguir respondiendo.
 */
export async function fetchLinkPreview(
  input: string,
  options: LinkPreviewOptions = {},
): Promise<LinkPreview> {
  const original = typeof input === 'string' ? input.trim() : '';
  if (!original) return { ok: false, url: original, error: 'url vacia' };

  const fetchImpl = options.fetchImpl ?? fetch;
  const lookup = options.lookup ?? defaultLookup;
  const timeoutMs = clampInteger(options.timeoutMs, 1, 60_000, DEFAULT_TIMEOUT_MS);
  const maxBytes = clampInteger(options.maxBytes, 1, 5 * 1024 * 1024, DEFAULT_MAX_BYTES);

  let current: URL;
  try {
    current = new URL(original);
  } catch {
    return { ok: false, url: original, error: 'url invalida' };
  }
  // Se conserva la forma original cuando no hay redirecciones; al redirigir se
  // muestra la URL final ya normalizada.
  let visibleUrl = original;

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const validation = await validateTarget(current, lookup);
    if (!validation.ok) {
      return { ok: false, url: redactUrl(current), error: validation.error };
    }

    let loaded: LoadedPage;
    try {
      loaded = await requestPage(fetchImpl, current, timeoutMs, maxBytes);
    } catch (error) {
      if (error instanceof TimeoutFailure) {
        return { ok: false, url: redactUrl(current), error: 'timeout' };
      }
      if (error instanceof BodyTooLargeFailure) {
        return { ok: false, url: redactUrl(current), error: 'respuesta demasiado grande' };
      }
      return {
        ok: false,
        url: redactUrl(current),
        error: `no se pudo leer el enlace: ${describeError(error)}`,
      };
    }

    const { response, body, contentType, contentTypeHeader } = loaded;

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return { ok: false, url: redactUrl(current), error: 'redireccion sin destino' };
      }
      if (redirects === MAX_REDIRECTS) {
        return { ok: false, url: redactUrl(current), error: 'demasiadas redirecciones' };
      }
      try {
        current = new URL(location, current);
        visibleUrl = current.toString();
      } catch {
        return { ok: false, url: redactUrl(current), error: 'redireccion invalida' };
      }
      // La siguiente vuelta valida de nuevo esquema, host, DNS y puerto.
      continue;
    }

    if (!response.ok) {
      return { ok: false, url: redactUrl(current), error: `estado http ${response.status}` };
    }
    if (!contentType || !ALLOWED_CONTENT_TYPES.has(contentType)) {
      return { ok: false, url: redactUrl(current), error: 'content-type no permitido' };
    }
    if (!body || body.byteLength === 0) {
      return { ok: false, url: redactUrl(current), error: 'respuesta vacia' };
    }

    const preview = buildPreview(current, decodeBody(body, contentTypeHeader), contentType);
    preview.url = visibleUrl;
    return preview;
  }

  return { ok: false, url: redactUrl(current), error: 'demasiadas redirecciones' };
}

interface LoadedPage {
  response: Response;
  body?: Uint8Array;
  contentType: string;
  contentTypeHeader: string;
}

async function requestPage(
  fetchImpl: typeof fetch,
  url: URL,
  timeoutMs: number,
  maxBytes: number,
): Promise<LoadedPage> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const task = (async (): Promise<LoadedPage> => {
    const response = await fetchImpl(url, {
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        accept: 'text/html, text/plain;q=0.9',
        'user-agent': 'KaraKord link preview (safe reader)',
      },
    });
    const contentTypeHeader = response.headers.get('content-type') ?? '';
    const contentType = parseMediaType(contentTypeHeader);

    if (response.status >= 300 && response.status < 400) {
      return { response, contentType, contentTypeHeader };
    }
    if (!response.ok) {
      return { response, contentType, contentTypeHeader };
    }
    if (!contentType || !ALLOWED_CONTENT_TYPES.has(contentType)) {
      return { response, contentType, contentTypeHeader };
    }

    const body = await readBodyWithLimit(response, maxBytes);
    return { response, body, contentType, contentTypeHeader };
  })();

  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeoutFailure());
    }, timeoutMs);
    timer.unref?.();
  });

  try {
    return await Promise.race([task, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new BodyTooLargeFailure();

  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) throw new BodyTooLargeFailure();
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
      throw new BodyTooLargeFailure();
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

interface TargetValidation {
  ok: boolean;
  error?: string;
}

async function validateTarget(url: URL, lookup: LinkLookup): Promise<TargetValidation> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'solo se permiten enlaces http/https' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'la url no puede llevar credenciales' };
  }
  if (!isAllowedPort(url)) {
    return { ok: false, error: 'puerto no permitido' };
  }

  const host = normalizeHostname(url.hostname);
  if (!host || isBlockedHostname(host)) {
    return { ok: false, error: 'destino no permitido' };
  }

  if (isIP(host) !== 0) {
    return isBlockedIp(host)
      ? { ok: false, error: 'direccion ip no permitida' }
      : { ok: true };
  }

  const addresses = await resolveAddresses(host, lookup);
  if (!addresses || addresses.length === 0) {
    return { ok: false, error: 'no se pudo resolver el dominio' };
  }
  if (addresses.some((address) => isBlockedIp(address))) {
    return { ok: false, error: 'el dominio resuelve a una direccion no permitida' };
  }
  return { ok: true };
}

async function resolveAddresses(hostname: string, lookup: LinkLookup): Promise<string[] | null> {
  let result: LinkLookupResult;
  try {
    result = await lookup(hostname);
  } catch {
    return null;
  }

  const list = Array.isArray(result) ? result : result ? [result] : [];
  if (list.length === 0) return null;

  const addresses: string[] = [];
  for (const entry of list) {
    const raw = typeof entry === 'string' ? entry : entry?.address;
    const address = typeof raw === 'string' ? stripZone(raw.trim()) : '';
    if (!address || isIP(address) === 0) return null;
    addresses.push(address);
  }
  return addresses;
}

function isAllowedPort(url: URL): boolean {
  if (!url.port) return true;
  const port = Number(url.port);
  if (url.protocol === 'http:') return port === 80;
  if (url.protocol === 'https:') return port === 443;
  return false;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.com',
  'instance-data',
]);

export function isBlockedHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    return true;
  }
  return false;
}

function normalizeHostname(hostname: string): string {
  let host = typeof hostname === 'string' ? hostname.trim().toLowerCase() : '';
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  while (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

/** Evita devolver usuario/contraseña si la URL traia credenciales. */
function redactUrl(url: URL): string {
  try {
    const copy = new URL(url.toString());
    if (copy.username || copy.password) {
      copy.username = '';
      copy.password = '';
    }
    return copy.toString();
  } catch {
    return url.toString();
  }
}

function stripZone(address: string): string {
  const zone = address.indexOf('%');
  return zone >= 0 ? address.slice(0, zone) : address;
}

/**
 * Indica si una IP pertenece a un rango que no debe alcanzarse desde la red
 * del bot. Una cadena que no sea una IP valida se considera bloqueada.
 */
export function isBlockedIp(address: string): boolean {
  const clean = stripZone(typeof address === 'string' ? address.trim() : '');
  const version = isIP(clean);
  if (version === 4) return isBlockedIpv4(clean);
  if (version === 6) return isBlockedIpv6(clean);
  return true;
}

function isBlockedIpv4(address: string): boolean {
  const parts = address.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];

  if (a === 0 || a === 10 || a === 127) return true;
  // 100.64.0.0/10 (CGNAT) incluye metadata de algunos proveedores.
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 169.254.0.0/16: link-local y metadata 169.254.169.254.
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12.
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16.
  if (a === 192 && b === 168) return true;
  // IP de plataforma de Azure (wireserver), no es un destino publico normal.
  if (a === 168 && b === 63 && c === 129 && parts[3] === 16) return true;
  // Rangos de documentacion, benchmark y reservados.
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  // Multicast, reservado y broadcast.
  if (a >= 224) return true;
  return false;
}

function isBlockedIpv6(address: string): boolean {
  const bytes = ipv6Bytes(address);
  if (!bytes) return true;

  const zeroPrefix = (length: number): boolean => bytes.slice(0, length).every((byte) => byte === 0);

  // :: y ::1.
  if (zeroPrefix(16)) return true;
  if (zeroPrefix(15) && bytes[15] === 1) return true;

  // ::ffff:0:0/96 (IPv4 mapeada): se valida la IPv4 embebida.
  if (zeroPrefix(10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isBlockedIpv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`);
  }
  // ::/96 (compatible IPv4, obsoleta).
  if (zeroPrefix(12)) return true;

  // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local).
  if ((bytes[0]! & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) return true;
  // ff00::/8 (multicast).
  if (bytes[0] === 0xff) return true;

  // 2001:db8::/32 (documentacion).
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) {
    return true;
  }
  // 100::/64 (discard-only).
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && bytes.slice(2, 8).every((byte) => byte === 0)) {
    return true;
  }
  // 64:ff9b::/96 (NAT64): se valida la IPv4 embebida.
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((byte) => byte === 0)
  ) {
    return isBlockedIpv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`);
  }
  // 2002::/16 (6to4): se valida la IPv4 embebida.
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    return isBlockedIpv4(`${bytes[2]}.${bytes[3]}.${bytes[4]}.${bytes[5]}`);
  }
  // 2001::/32 (Teredo) y rangos especiales de transicion.
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) {
    return true;
  }

  return false;
}

/** Convierte una IPv6 a 16 bytes sin depender de librerias externas. */
function ipv6Bytes(address: string): number[] | null {
  let value = stripZone(address).toLowerCase();
  if (!value || value.includes('%')) return null;

  // Convierte una cola IPv4 (::ffff:127.0.0.1) a dos grupos hexadecimales.
  const lastColon = value.lastIndexOf(':');
  const tail = lastColon >= 0 ? value.slice(lastColon + 1) : value;
  if (tail.includes('.')) {
    const v4 = tail.split('.').map((part) => Number(part));
    if (v4.length !== 4 || v4.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return null;
    }
    const high = ((v4[0]! << 8) | v4[1]!).toString(16);
    const low = ((v4[2]! << 8) | v4[3]!).toString(16);
    value = value.slice(0, lastColon + 1) + high + ':' + low;
  }

  const halves = value.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tailGroups = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (head.length + tailGroups.length > 8) return null;

  const groups = [
    ...head,
    ...Array<string>(8 - head.length - tailGroups.length).fill('0'),
    ...tailGroups,
  ];
  if (groups.length !== 8) return null;

  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    const parsed = Number.parseInt(group, 16);
    bytes.push((parsed >> 8) & 0xff, parsed & 0xff);
  }
  return bytes;
}

function parseMediaType(header: string): string {
  return (header.split(';', 1)[0] ?? '').trim().toLowerCase();
}

function decodeBody(bytes: Uint8Array, contentTypeHeader: string): string {
  const charsetMatch = /charset\s*=\s*"?([^";\s]+)/i.exec(contentTypeHeader);
  const charset = charsetMatch?.[1]?.toLowerCase() ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function buildPreview(url: URL, body: string, contentType: string): LinkPreview {
  const result: LinkPreview = { ok: true, url: url.toString() };

  if (contentType === 'text/plain') {
    const text = clip(collapseWhitespace(body), EXCERPT_LIMIT);
    if (text) result.text = text;
    return result;
  }

  const meta = extractMetadata(body);
  const title = firstNonEmpty(meta['og:title'], meta['twitter:title'], extractTitle(body));
  const description = firstNonEmpty(
    meta['og:description'],
    meta['twitter:description'],
    meta.description,
  );
  const siteName = firstNonEmpty(meta['og:site_name'], meta['application-name']);
  const image = firstNonEmpty(
    resolveImageUrl(url, meta['og:image'] ?? ''),
    resolveImageUrl(url, meta['og:image:url'] ?? ''),
    resolveImageUrl(url, meta['og:image:secure_url'] ?? ''),
    resolveImageUrl(url, meta['twitter:image'] ?? ''),
    resolveImageUrl(url, meta['twitter:image:src'] ?? ''),
  );
  const text = extractVisibleText(body);

  if (title) result.title = clip(title, MAX_TITLE);
  if (description) result.description = clip(description, MAX_DESCRIPTION);
  if (siteName) result.siteName = clip(siteName, MAX_TITLE);
  if (image) result.image = image;
  if (text) result.text = clip(text, EXCERPT_LIMIT);
  return result;
}

function extractMetadata(html: string): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = parseAttributes(match[0]);
    const key = (attributes.property ?? attributes.name ?? '').trim().toLowerCase();
    const content = attributes.content;
    if (!key || content === undefined) continue;
    if (!(key in metadata)) metadata[key] = decodeEntities(content).trim();
  }
  return metadata;
}

function parseAttributes(tag: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (const match of tag.matchAll(pattern)) {
    const name = match[1]!.toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (!(name in attributes)) attributes[name] = value;
  }
  return attributes;
}

function extractTitle(html: string): string | undefined {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  return match?.[1] ? decodeEntities(match[1]).replace(/\s+/g, ' ').trim() : undefined;
}

function extractVisibleText(html: string): string | undefined {
  const withoutHead = html.replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, ' ');
  const withoutBlocks = withoutHead
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const text = decodeEntities(withoutBlocks)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text || undefined;
}

function resolveImageUrl(base: URL, candidate: string): string | undefined {
  const value = candidate.trim();
  if (!value) return undefined;
  try {
    const resolved = new URL(value, base);
    if (resolved.protocol !== 'https:') return undefined;
    if (resolved.username || resolved.password) return undefined;
    const host = normalizeHostname(resolved.hostname);
    if (!host || isBlockedHostname(host)) return undefined;
    if (isIP(host) !== 0 && isBlockedIp(host)) return undefined;
    return resolved.toString();
  } catch {
    return undefined;
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  deg: '°',
  middot: '·',
  bull: '•',
  times: '×',
  divide: '÷',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  sup2: '²',
  sup3: '³',
  micro: 'µ',
  para: '¶',
  sect: '§',
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      return codePoint(Number.parseInt(entity.slice(2), 16)) ?? match;
    }
    if (entity.startsWith('#')) {
      return codePoint(Number.parseInt(entity.slice(1), 10)) ?? match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function codePoint(value: number): string | undefined {
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff) return undefined;
  if (value >= 0xd800 && value <= 0xdfff) return undefined;
  try {
    return String.fromCodePoint(value);
  } catch {
    return undefined;
  }
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const clean = value?.trim();
    if (clean) return clean;
  }
  return undefined;
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function clip(value: string, max: number): string {
  const clean = value.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message.trim() || 'error desconocido').slice(0, 300);
}

class TimeoutFailure extends Error {
  constructor() {
    super('timeout');
    this.name = 'TimeoutFailure';
  }
}

class BodyTooLargeFailure extends Error {
  constructor() {
    super('respuesta demasiado grande');
    this.name = 'BodyTooLargeFailure';
  }
}
