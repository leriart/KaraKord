import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';

/**
 * Lectura segura de enlaces y base de las descargas remotas del bot.
 *
 * Reglas:
 * - Solo http/https, sin credenciales en la URL y sin puertos no estandar
 *   (80/443; otros solo si la configuracion los declara).
 * - Se bloquean localhost, nombres internos y direcciones IP privadas,
 *   loopback, link-local, metadata de nube, multicast y rangos reservados.
 * - El DNS se resuelve y se valida una sola vez por salto. En uso real la
 *   conexion TCP/TLS se hace contra esa misma IP validada (con `servername` y
 *   `host` del nombre original), asi que un segundo resolutor del sistema no
 *   puede devolver una IP privada: se cierra la ventana de DNS rebinding.
 * - Las redirecciones se siguen a mano y cada `Location` se valida y se fija
 *   de nuevo a su propia IP.
 * - Limite de bytes y tiempo, tipos de contenido permitidos y sin ejecutar JS.
 *
 * `fetchPublicResource` es la primitiva compartida por enlaces, imagenes,
 * stickers y transcripciones; no usar `fetch` directo para URLs externas.
 */

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;
const EXCERPT_LIMIT = 1_000;
const MAX_TITLE = 300;
const MAX_DESCRIPTION = 500;
const ALLOWED_CONTENT_TYPES = new Set(['text/html', 'text/plain']);
const ALLOWED_PROTOCOLS: readonly string[] = ['http:', 'https:'];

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
  /** Puertos adicionales permitidos ademas de 80/443 (configuracion explicita). */
  allowedPorts?: readonly number[];
}

/** Politica de validacion de destinos de red. */
export interface UrlPolicy {
  /** Esquemas permitidos; por defecto http y https. */
  protocols?: readonly string[];
  /** Puertos adicionales permitidos ademas de 80/443. */
  allowedPorts?: readonly number[];
  /** Resolver DNS inyectable para pruebas o resolvers propios. */
  lookup?: LinkLookup;
}

export interface UrlValidation {
  ok: boolean;
  addresses: readonly string[];
  error?: string;
}

export interface SafeFetchOptions extends UrlPolicy {
  fetchImpl?: typeof fetch;
  /**
   * Conector inyectable solo para pruebas. Recibe la IP ya validada y debe
   * abrir la conexion contra ella. En produccion se omite y se usa el
   * conector nativo `http`/`https`, que fija la IP y valida el certificado
   * contra el hostname original.
   */
  connect?: SafeConnect;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
}

/** Destino ya validado que recibe el conector. */
export interface SafeConnectTarget {
  url: URL;
  /** IP publica validada por `validatePublicUrl`. */
  address: string;
  family: 4 | 6;
  headers: Readonly<Record<string, string>>;
  signal: AbortSignal;
}

export type SafeConnect = (target: SafeConnectTarget) => Promise<Response>;

export interface SafeFetchResult {
  ok: boolean;
  /** 0 cuando el fallo ocurrio antes de recibir una respuesta HTTP. */
  status: number;
  /** URL final tras redirecciones, o la que fallo. */
  url: string;
  redirected: boolean;
  headers?: Headers;
  contentType?: string;
  contentTypeHeader?: string;
  body?: Uint8Array;
  error?: string;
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

  let current: URL;
  try {
    current = new URL(original);
  } catch {
    return { ok: false, url: original, error: 'url invalida' };
  }

  const loaded = await fetchPublicResource(current, {
    fetchImpl: options.fetchImpl,
    lookup: options.lookup,
    timeoutMs: clampInteger(options.timeoutMs, 1, 60_000, DEFAULT_TIMEOUT_MS),
    maxBytes: clampInteger(options.maxBytes, 1, 5 * 1024 * 1024, DEFAULT_MAX_BYTES),
    ...(options.allowedPorts ? { allowedPorts: options.allowedPorts } : {}),
    headers: {
      accept: 'text/html, text/plain;q=0.9',
      'user-agent': 'KaraKord link preview (safe reader)',
    },
  });

  if (!loaded.ok) {
    return { ok: false, url: redactUrlString(loaded.url, current), error: loaded.error ?? 'no se pudo leer el enlace' };
  }

  const contentType = loaded.contentType ?? '';
  if (!contentType || !ALLOWED_CONTENT_TYPES.has(contentType)) {
    return { ok: false, url: redactUrlString(loaded.url, current), error: 'content-type no permitido' };
  }
  if (!loaded.body || loaded.body.byteLength === 0) {
    return { ok: false, url: redactUrlString(loaded.url, current), error: 'respuesta vacia' };
  }

  const finalUrl = new URL(loaded.url);
  const preview = buildPreview(
    finalUrl,
    decodeBody(loaded.body, loaded.contentTypeHeader ?? ''),
    contentType,
  );
  // Se conserva la forma original cuando no hay redirecciones; al redirigir se
  // muestra la URL final ya normalizada.
  preview.url = loaded.redirected ? loaded.url : original;

  if (preview.image) {
    try {
      const imageCheck = await validatePublicUrl(new URL(preview.image), {
        protocols: ['https:'],
        lookup: options.lookup,
        ...(options.allowedPorts ? { allowedPorts: options.allowedPorts } : {}),
      });
      if (!imageCheck.ok) delete preview.image;
    } catch {
      delete preview.image;
    }
  }
  return preview;
}

/** Valida esquema, credenciales, puerto, host y todas las IPs resueltas por DNS. */
export async function validatePublicUrl(url: URL, policy: UrlPolicy = {}): Promise<UrlValidation> {
  const protocols = policy.protocols ?? ALLOWED_PROTOCOLS;
  if (!protocols.includes(url.protocol)) {
    return { ok: false, addresses: [], error: 'esquema no permitido' };
  }
  if (url.username || url.password) {
    return { ok: false, addresses: [], error: 'la url no puede llevar credenciales' };
  }
  if (!isAllowedPort(url, policy.allowedPorts)) {
    return { ok: false, addresses: [], error: 'puerto no permitido' };
  }

  const host = normalizeHostname(url.hostname);
  if (!host || isBlockedHostname(host)) {
    return { ok: false, addresses: [], error: 'destino no permitido' };
  }

  if (isIP(host) !== 0) {
    return isBlockedIp(host)
      ? { ok: false, addresses: [], error: 'direccion ip no permitida' }
      : { ok: true, addresses: [host] };
  }

  const lookup = policy.lookup ?? defaultLookup;
  const addresses = await resolveAddresses(host, lookup, lookup === defaultLookup);
  if (!addresses) {
    return { ok: false, addresses: [], error: 'no se pudo resolver el dominio' };
  }
  if (addresses.some((address) => isBlockedIp(address))) {
    return {
      ok: false,
      addresses,
      error: 'el dominio resuelve a una direccion no permitida',
    };
  }
  return { ok: true, addresses };
}

/**
 * Fetch endurecido contra SSRF: valida cada salto (incluida la URL inicial),
 * no delega redirecciones al cliente HTTP, aplica timeout y limite de bytes.
 */
export async function fetchPublicResource(
  input: string | URL,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const fetchImpl = options.fetchImpl;
  // Con `fetchImpl` se conserva el comportamiento historico (tests y llamadas
  // existentes). Sin el, se usa el conector nativo que fija la IP validada.
  const connect = options.connect ?? defaultConnect;
  const lookup = options.lookup ?? defaultLookup;
  const timeoutMs = clampInteger(options.timeoutMs, 1, 120_000, DEFAULT_TIMEOUT_MS);
  const maxBytes = clampInteger(options.maxBytes, 1, 64 * 1024 * 1024, DEFAULT_MAX_BYTES);
  const maxRedirects = clampInteger(options.maxRedirects, 0, 10, DEFAULT_MAX_REDIRECTS);
  const headers: Record<string, string> = {
    'user-agent': 'KaraKord safe fetch',
    ...options.headers,
  };

  let current: URL;
  try {
    current = typeof input === 'string' ? new URL(input.trim()) : new URL(input.toString());
  } catch {
    return {
      ok: false,
      status: 0,
      url: typeof input === 'string' ? input : '',
      redirected: false,
      error: 'url invalida',
    };
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeoutFailure());
    }, timeoutMs);
    timer.unref?.();
  });

  const task = (async (): Promise<SafeFetchResult> => {
    let redirected = false;
    for (let hop = 0; ; hop += 1) {
      const target = current;
      const validation = await validatePublicUrl(target, {
        protocols: options.protocols,
        allowedPorts: options.allowedPorts,
        lookup,
      });
      if (!validation.ok) {
        return {
          ok: false,
          status: 0,
          url: target.toString(),
          redirected,
          error: validation.error,
        };
      }

      // Se elige una IP ya validada y se conecta exactamente a ella; el conector
      // no vuelve a resolver el nombre (evita DNS rebinding / TOCTOU).
      const address = validation.addresses[0];

      let response: Response;
      try {
        if (fetchImpl) {
          // Con fetch inyectado (tests y llamadas existentes) se conserva el
          // comportamiento historico, incluido el fallback de hosts .test sin
          // direccion resuelta.
          response = await fetchImpl(target, {
            redirect: 'manual',
            signal: controller.signal,
            headers,
          });
        } else {
          if (!address) {
            return {
              ok: false,
              status: 0,
              url: target.toString(),
              redirected,
              error: 'no se pudo resolver el dominio',
            };
          }
          response = await connect({
            url: target,
            address,
            family: isIP(address) === 6 ? 6 : 4,
            headers,
            signal: controller.signal,
          });
        }
      } catch (error) {
        return {
          ok: false,
          status: 0,
          url: target.toString(),
          redirected,
          error: isTimeoutError(error) ? 'timeout' : describeError(error),
        };
      }

      const contentTypeHeader = response.headers.get('content-type') ?? '';
      const contentType = parseMediaType(contentTypeHeader);

      if (response.status >= 300 && response.status < 400) {
        await cancelBody(response);
        const location = response.headers.get('location');
        if (!location) {
          return {
            ok: false,
            status: response.status,
            url: target.toString(),
            redirected,
            headers: response.headers,
            contentType,
            contentTypeHeader,
            error: 'redireccion sin destino',
          };
        }
        if (hop >= maxRedirects) {
          return {
            ok: false,
            status: response.status,
            url: target.toString(),
            redirected,
            headers: response.headers,
            contentType,
            contentTypeHeader,
            error: 'demasiadas redirecciones',
          };
        }
        try {
          current = new URL(location, target);
        } catch {
          return {
            ok: false,
            status: response.status,
            url: target.toString(),
            redirected,
            headers: response.headers,
            contentType,
            contentTypeHeader,
            error: 'redireccion invalida',
          };
        }
        redirected = true;
        // La siguiente vuelta revalida esquema, host, DNS y puerto.
        continue;
      }

      if (!response.ok) {
        await cancelBody(response);
        return {
          ok: false,
          status: response.status,
          url: target.toString(),
          redirected,
          headers: response.headers,
          contentType,
          contentTypeHeader,
          error: `estado http ${response.status}`,
        };
      }

      let body: Uint8Array;
      try {
        body = await readBodyWithLimit(response, maxBytes);
      } catch (error) {
        return {
          ok: false,
          status: response.status,
          url: target.toString(),
          redirected,
          headers: response.headers,
          contentType,
          contentTypeHeader,
          error:
            error instanceof BodyTooLargeFailure
              ? 'respuesta demasiado grande'
              : isTimeoutError(error)
                ? 'timeout'
                : describeError(error),
        };
      }

      return {
        ok: true,
        status: response.status,
        url: target.toString(),
        redirected,
        headers: response.headers,
        contentType,
        contentTypeHeader,
        body,
      };
    }
  })();

  try {
    return await Promise.race([task, timeout]);
  } catch (error) {
    return {
      ok: false,
      status: 0,
      url: current.toString(),
      redirected: false,
      error: isTimeoutError(error) ? 'timeout' : describeError(error),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Conector nativo: abre la peticion contra `address` (ya validada) pero envia
 * `Host` y `servername` con el hostname original, de modo que el certificado
 * TLS se valida contra el nombre y nunca contra la IP. No se toca
 * `rejectUnauthorized`: queda en su valor por defecto (true).
 */
function defaultConnect(target: SafeConnectTarget): Promise<Response> {
  const { url, address, family, headers, signal } = target;
  const secure = url.protocol === 'https:';
  const hostname = normalizeHostname(url.hostname);
  const port = url.port ? Number(url.port) : secure ? 443 : 80;
  const path = `${url.pathname}${url.search}`;
  // El conector nativo no descomprime: se pide siempre el cuerpo sin comprimir.
  const requestHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'accept-encoding' && name.toLowerCase() !== 'host') {
      requestHeaders[name] = value;
    }
  }
  requestHeaders['accept-encoding'] = 'identity';
  requestHeaders.host = url.host;

  return new Promise<Response>((resolve, reject) => {
    const onResponse = (response: IncomingMessage): void => {
      try {
        resolve(toWebResponse(response));
      } catch (error) {
        response.destroy();
        reject(error);
      }
    };
    const options = {
      protocol: url.protocol,
      host: address,
      port,
      path,
      method: 'GET',
      headers: requestHeaders,
      family,
      signal,
    };
    // Solo los hosts con nombre llevan SNI/servername; una IP literal se
    // valida como IP, igual que haria un cliente normal.
    const request = secure
      ? httpsRequest({ ...options, servername: isIP(hostname) === 0 ? hostname : undefined }, onResponse)
      : httpRequest(options, onResponse);
    request.on('error', reject);
    request.end();
  });
}

/** Adapta `IncomingMessage` al contrato `Response` que usa el resto del modulo. */
function toWebResponse(response: IncomingMessage): Response {
  const status = response.statusCode ?? 0;
  if (!status) throw new Error('respuesta sin estado HTTP');

  const headers = new Headers();
  for (let index = 0; index < response.rawHeaders.length; index += 2) {
    const name = response.rawHeaders[index];
    const value = response.rawHeaders[index + 1];
    if (name && value !== undefined) headers.append(name, value);
  }

  // La spec de `Response` no admite cuerpo en estos estados.
  if (status === 204 || status === 205 || status === 304) {
    response.resume();
    return new Response(null, { status, headers });
  }
  const body = Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>;
  return new Response(body, { status, headers });
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // El cuerpo de una redireccion no importa; se descarta sin romper.
  }
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError' || error.name === 'TimeoutFailure')
  );
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    // Libera el stream/socket antes de rechazar por tamano declarado.
    await response.body?.cancel().catch(() => undefined);
    throw new BodyTooLargeFailure();
  }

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

async function resolveAddresses(
  hostname: string,
  lookup: LinkLookup,
  allowReservedFallback: boolean,
): Promise<string[] | null> {
  const reservedFallback = allowReservedFallback && isReservedTestHost(hostname);
  let result: LinkLookupResult;
  try {
    result = await lookup(hostname);
  } catch (error) {
    return reservedFallback && isNotFoundError(error) ? [] : null;
  }

  const list = Array.isArray(result) ? result : result ? [result] : [];
  if (list.length === 0) return reservedFallback ? [] : null;

  const addresses: string[] = [];
  for (const entry of list) {
    const raw = typeof entry === 'string' ? entry : entry?.address;
    const address = typeof raw === 'string' ? stripZone(raw.trim()) : '';
    if (!address || isIP(address) === 0) return null;
    addresses.push(address);
  }
  return addresses;
}

/**
 * `.test` y `.example` estan reservados por la RFC 6761 y no pueden delegarse
 * en DNS publico. Solo con el resolver por defecto, si confirma NXDOMAIN, se
 * deja pasar: el fetch real tambien fallara, y si /etc/hosts devolviera una IP,
 * esa IP se valida igual que cualquier otra. Un lookup inyectado que falla
 * siempre se considera no resuelto para que las pruebas SSRF fallen cerrado.
 */
function isReservedTestHost(hostname: string): boolean {
  return (
    hostname === 'test' ||
    hostname.endsWith('.test') ||
    hostname === 'example' ||
    hostname.endsWith('.example')
  );
}

function isNotFoundError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOTFOUND' || code === 'ENODATA';
}

/** Permite 80/443 y, solo si la configuracion lo declara, puertos extra. */
export function isAllowedPort(url: URL, extraPorts: readonly number[] = []): boolean {
  if (!url.port) return true;
  const port = Number(url.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return false;
  if (extraPorts.includes(port)) return true;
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

function redactUrlString(value: string, fallback: URL): string {
  try {
    return redactUrl(new URL(value));
  } catch {
    return redactUrl(fallback);
  }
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
    if (!isAllowedPort(resolved)) return undefined;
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
