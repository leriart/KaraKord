import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';
import { isIP } from 'node:net';
import { isBlockedHostname, isBlockedIp, fetchPublicResource, type LinkLookup } from './links.js';

/**
 * Busqueda de GIFs sin API key.
 *
 * Estrategia:
 * 1. Biblioteca local (`data/gifs`) con un `index.json` opcional.
 * 2. Openverse (`api.openverse.org`), que es open source y no pide clave.
 *
 * Nunca se lanza una excepcion hacia el llamador: si no hay biblioteca, la red
 * falla o el archivo no es un GIF valido, se devuelve `null` para que el bot
 * pueda seguir respondiendo solo con texto.
 */

const DEFAULT_LOCAL_DIR = 'data/gifs';
const DEFAULT_CACHE_DIR = 'data/gifs-cache';
const DEFAULT_TIMEOUT_MS = 4_000;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const HARD_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 10;
const MAX_QUERY_LENGTH = 80;
const MAX_TITLE_LENGTH = 160;
const MAX_RESULTS_TO_TRY = 3;
const OPENVERSE_ENDPOINT = 'https://api.openverse.org/v1/images/';
const USER_AGENT = 'KaraKord/0.3 (Discord bot; GIF search via Openverse)';

const GIF87A = Buffer.from('GIF87a', 'ascii');
const GIF89A = Buffer.from('GIF89a', 'ascii');
const SENSITIVE_WORDS = /\b(?:nsfw|mature|adult|adults|adulto|adultos|sexual|sex|explicit|porn)\b/i;

export interface GifIndexEntry {
  /** Ruta relativa dentro de `data/gifs`. */
  file: string;
  tags: string[];
  title?: string;
  attribution?: string;
  license?: string;
}

export interface LocalGifResult extends GifIndexEntry {
  /** Ruta absoluta al GIF local. */
  path: string;
  score: number;
}

export interface LocalGifLibraryOptions {
  dir?: string;
  /** Ruta al indice; por defecto `<dir>/index.json`. */
  indexFile?: string;
}

export interface OpenverseGif {
  url: string;
  thumbnail?: string;
  title: string;
  creator?: string;
  license?: string;
  landingUrl?: string;
  tags: string[];
  id?: string;
}

export interface OpenverseSearchOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  pageSize?: number;
  endpoint?: string;
}

export interface GifDownloadOptions {
  cacheDir?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  userAgent?: string;
  lookup?: LinkLookup;
}

export interface GifServiceOptions extends LocalGifLibraryOptions {
  local?: LocalGifLibrary;
  /** Alias de `dir` para integraciones que lo prefieren explicito. */
  localDir?: string;
  /** Alias de `indexFile`. */
  localIndexFile?: string;
  cacheDir?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  pageSize?: number;
  openverseEndpoint?: string;
  userAgent?: string;
  lookup?: LinkLookup;
  /** Cantidad maxima de candidatos remotos que se intentan descargar. */
  maxCandidates?: number;
}

export interface GifResult {
  path: string;
  title: string;
  source: 'local' | 'openverse';
  attribution?: string;
  license?: string;
  url?: string;
}

interface DownloadedGif {
  path: string;
  bytes: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeForSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value: string): string[] {
  const normalized = normalizeForSearch(value);
  if (!normalized) return [];
  return [...new Set(normalized.split(' ').filter((token) => token.length > 0))];
}

function cleanText(value: unknown, max = MAX_TITLE_LENGTH): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return undefined;
  const points = Array.from(clean);
  return points.length > max ? points.slice(0, max).join('').trim() : clean;
}

function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of value) {
    const raw =
      typeof item === 'string'
        ? item
        : isRecord(item) && typeof item.name === 'string'
          ? item.name
          : '';
    const tag = cleanText(raw, 48);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= 12) break;
  }
  return tags;
}

function titleFromFile(file: string): string {
  const stem = basename(file, extname(file))
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stem) return 'GIF';
  return stem.charAt(0).toUpperCase() + stem.slice(1);
}

function safeRelativeFile(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const file = value.trim().replace(/\\/g, '/');
  if (!file || file.startsWith('/') || file.includes('\0')) return null;
  if (!/\.gif$/i.test(file)) return null;
  const parts = file.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  return file;
}

function resolveInside(base: string, file: string): string | null {
  const root = resolve(base);
  const target = resolve(root, file);
  if (target !== root && !target.startsWith(root + sep)) return null;
  return target;
}

async function isUsableFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function listGifFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && /\.gif$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/**
 * Biblioteca local de GIFs. Si `index.json` no existe o no es valido, se usa
 * cada archivo `.gif` como una entrada cuyos tags salen del nombre.
 */
export class LocalGifLibrary {
  readonly dir: string;
  readonly indexFile: string;

  constructor(options: LocalGifLibraryOptions = {}) {
    this.dir = resolve(options.dir ?? DEFAULT_LOCAL_DIR);
    this.indexFile = resolve(options.indexFile ?? join(this.dir, 'index.json'));
  }

  /** Lista el repertorio disponible, ya filtrado a archivos existentes. */
  async list(): Promise<GifIndexEntry[]> {
    const indexed = await this.readIndex();
    const entries = indexed.length > 0 ? indexed : await this.fromFiles();
    const seen = new Set<string>();
    const result: GifIndexEntry[] = [];
    for (const entry of entries) {
      if (seen.has(entry.file.toLowerCase())) continue;
      const path = resolveInside(this.dir, entry.file);
      if (!path || !(await isUsableFile(path))) continue;
      seen.add(entry.file.toLowerCase());
      result.push(entry);
    }
    return result;
  }

  /**
   * Puntua las entradas por coincidencia exacta/parcial de tag y nombre.
   * Devuelve la mejor coincidencia o `null`.
   */
  async search(query: string): Promise<LocalGifResult | null> {
    if (typeof query !== 'string') return null;
    const clean = cleanText(query, MAX_QUERY_LENGTH);
    if (!clean) return null;
    const queryNormalized = normalizeForSearch(clean);
    if (!queryNormalized) return null;
    const queryTokens = tokenize(clean);
    if (queryTokens.length === 0) return null;

    let best: LocalGifResult | null = null;
    for (const entry of await this.list()) {
      const tags = entry.tags.map(normalizeForSearch).filter(Boolean);
      const file = normalizeForSearch(entry.file);
      const stem = normalizeForSearch(basename(entry.file, extname(entry.file)));
      const title = normalizeForSearch(entry.title ?? '');
      let score = 0;

      if (stem === queryNormalized) score += 8;
      if (title === queryNormalized) score += 8;
      if (tags.includes(queryNormalized)) score += 8;
      if (file.includes(queryNormalized)) score += 3;

      for (const token of queryTokens) {
        if (tags.includes(token)) score += 5;
        else if (tags.some((tag) => tag.startsWith(token))) score += 3;
        else if (tags.some((tag) => tag.includes(token))) score += 2;
        if (title.split(' ').includes(token)) score += 2;
        if (stem.split(' ').includes(token)) score += 2;
        else if (file.includes(token)) score += 1;
      }

      if (score <= 0) continue;
      if (
        !best ||
        score > best.score ||
        (score === best.score && entry.file.localeCompare(best.file) < 0)
      ) {
        const path = resolveInside(this.dir, entry.file);
        if (!path) continue;
        best = { ...entry, path, score };
      }
    }
    return best;
  }

  private async readIndex(): Promise<GifIndexEntry[]> {
    let raw: string;
    try {
      raw = await readFile(this.indexFile, 'utf8');
    } catch {
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    const list = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.gifs)
        ? parsed.gifs
        : [];
    const entries: GifIndexEntry[] = [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const file = safeRelativeFile(item.file);
      if (!file) continue;
      const entry: GifIndexEntry = { file, tags: cleanTags(item.tags) };
      const title = cleanText(item.title);
      const attribution = cleanText(item.attribution, 200);
      const license = cleanText(item.license, 80);
      if (title) entry.title = title;
      if (attribution) entry.attribution = attribution;
      if (license) entry.license = license;
      entries.push(entry);
    }
    return entries;
  }

  private async fromFiles(): Promise<GifIndexEntry[]> {
    const files = await listGifFiles(this.dir);
    return files.map((file) => {
      const stem = basename(file, extname(file));
      const tags = tokenize(stem.replace(/[-_]+/g, ' '));
      return {
        file,
        tags: tags.length > 0 ? tags : [stem.toLowerCase()].filter(Boolean),
        title: titleFromFile(file),
      };
    });
  }
}

/** Atajo para listar el repertorio local de GIFs. */
export async function listLocalGifs(options: LocalGifLibraryOptions = {}): Promise<GifIndexEntry[]> {
  return new LocalGifLibrary(options).list();
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (isBlockedHostname(host)) return true;
  if (isIP(host) !== 0) return isBlockedIp(host);
  return false;
}

function isSafeDownloadUrl(value: unknown): value is string {
  if (!isHttpsUrl(value)) return false;
  try {
    return !isPrivateHostname(new URL(value).hostname);
  } catch {
    return false;
  }
}

function looksLikeGif(record: Record<string, unknown>, url: string): boolean {
  try {
    if (new URL(url).pathname.toLowerCase().endsWith('.gif')) return true;
  } catch {
    return false;
  }
  const signals = [
    record.filetype,
    record.file_type,
    record.format,
    record.extension,
    record.mime,
    record.content_type,
    record.media_type,
  ];
  return signals.some(
    (value) => typeof value === 'string' && value.toLowerCase().includes('gif'),
  );
}

function isSensitive(record: Record<string, unknown>, title: string, tags: string[], creator?: string): boolean {
  for (const key of ['mature', 'nsfw', 'adult', 'sexual', 'explicit']) {
    const value = record[key];
    if (value === true || value === 1 || value === 'true' || value === '1') return true;
  }
  const description = cleanText(record.description, 400) ?? '';
  const haystack = [title, creator ?? '', ...tags, description].join(' ');
  return SENSITIVE_WORDS.test(haystack);
}

/**
 * Consulta Openverse y devuelve solo GIFs https no sensibles, sin duplicados.
 * Nunca lanza: ante cualquier fallo devuelve una lista vacia.
 */
export async function searchOpenverseGifs(
  query: string,
  options: OpenverseSearchOptions = {},
): Promise<OpenverseGif[]> {
  try {
    const cleanQuery = cleanText(query, MAX_QUERY_LENGTH);
    if (!cleanQuery || cleanQuery.length < 2) return [];
    const fetchImpl = options.fetchImpl ?? fetch;
    const timeoutMs = clampInteger(options.timeoutMs, 1, 30_000, DEFAULT_TIMEOUT_MS);
    const pageSize = clampInteger(options.pageSize, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE);
    const endpoint = new URL(options.endpoint ?? OPENVERSE_ENDPOINT);
    endpoint.searchParams.set('q', cleanQuery);
    endpoint.searchParams.set('extension', 'gif');
    endpoint.searchParams.set('page_size', String(pageSize));
    endpoint.searchParams.set('license_type', 'all-cc');

    const response = await fetchImpl(endpoint, {
      headers: {
        accept: 'application/json',
        'user-agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return [];
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/html')) return [];

    const data = (await response.json()) as unknown;
    if (!isRecord(data) || !Array.isArray(data.results)) return [];

    const results: OpenverseGif[] = [];
    const seen = new Set<string>();
    for (const raw of data.results) {
      if (!isRecord(raw)) continue;
      const url = raw.url;
      if (!isSafeDownloadUrl(url)) continue;
      if (!looksLikeGif(raw, url)) continue;

      const title = cleanText(raw.title) ?? 'GIF';
      const creator = cleanText(raw.creator, 120);
      const tags = cleanTags(raw.tags);
      if (isSensitive(raw, title, tags, creator)) continue;

      const key = url.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      const item: OpenverseGif = { url, title, tags };
      const thumbnail = raw.thumbnail;
      if (isHttpsUrl(thumbnail)) item.thumbnail = thumbnail;
      if (creator) item.creator = creator;
      const license = cleanText(raw.license, 80);
      if (license) item.license = license;
      const landing = raw.foreign_landing_url;
      if (isHttpsUrl(landing)) item.landingUrl = landing;
      const id = raw.id;
      if (typeof id === 'string' || typeof id === 'number') item.id = String(id);
      results.push(item);
      if (results.length >= pageSize) break;
    }
    return results;
  } catch {
    return [];
  }
}

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function gifMagic(buffer: Buffer): boolean {
  if (buffer.byteLength < 6) return false;
  const header = buffer.subarray(0, 6);
  return header.equals(GIF87A) || header.equals(GIF89A);
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Buffer | null> {
  const declaredHeader = response.headers.get('content-length');
  if (declaredHeader !== null) {
    const declared = Number(declaredHeader);
    if (Number.isFinite(declared) && declared > maxBytes) return null;
  }

  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    return buffer.byteLength > maxBytes ? null : buffer;
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  }
  return Buffer.concat(chunks, total);
}

/**
 * Descarga un GIF a la cache, valida tamano, content-type y magic bytes.
 * Devuelve la ruta local o `null`. Nunca lanza.
 */
export async function downloadGif(
  url: string,
  options: GifDownloadOptions = {},
): Promise<DownloadedGif | null> {
  try {
    if (!isSafeDownloadUrl(url)) return null;
    const fetchImpl = options.fetchImpl ?? fetch;
    const cacheDir = resolve(options.cacheDir ?? DEFAULT_CACHE_DIR);
    const timeoutMs = clampInteger(options.timeoutMs, 1, 30_000, DEFAULT_TIMEOUT_MS);
    const maxBytes = clampInteger(options.maxBytes, 1, HARD_MAX_BYTES, DEFAULT_MAX_BYTES);

    await mkdir(cacheDir, { recursive: true });
    const key = createHash('sha256').update(url).digest('hex').slice(0, 40);
    const target = join(cacheDir, `${key}.gif`);
    if (await isUsableFile(target)) {
      return { path: target, bytes: (await stat(target)).size };
    }

    const response = await fetchPublicResource(url, {
      protocols: ['https:'],
      fetchImpl,
      timeoutMs,
      maxBytes,
      ...(options.lookup ? { lookup: options.lookup } : {}),
      headers: {
        accept: 'image/gif',
        'user-agent': options.userAgent ?? USER_AGENT,
      },
    });
    if (!response.ok || !response.body) return null;

    const contentType = (response.contentType ?? '').toLowerCase();
    if (contentType && contentType !== 'image/gif') return null;

    const buffer = Buffer.from(response.body);
    if (buffer.byteLength === 0) return null;
    if (!gifMagic(buffer)) return null;

    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(temp, buffer);
      await rename(temp, target);
    } catch {
      await unlink(temp).catch(() => undefined);
      return null;
    }
    return { path: target, bytes: buffer.byteLength };
  } catch {
    return null;
  }
}

/**
 * Servicio local-first con respaldo en Openverse. Mantiene una cache de
 * resultados y de descargas para no repetir trabajo con la misma consulta.
 */
export class GifService {
  private readonly local: LocalGifLibrary;
  private readonly cacheDir: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly pageSize: number;
  private readonly endpoint: string;
  private readonly userAgent: string;
  private readonly lookup?: LinkLookup;
  private readonly maxCandidates: number;
  private readonly inFlight = new Map<string, Promise<GifResult | null>>();
  private readonly results = new Map<string, GifResult>();

  constructor(options: GifServiceOptions = {}) {
    this.local =
      options.local ??
      new LocalGifLibrary({
        dir: options.localDir ?? options.dir,
        indexFile: options.localIndexFile ?? options.indexFile,
      });
    this.cacheDir = resolve(options.cacheDir ?? DEFAULT_CACHE_DIR);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = clampInteger(options.timeoutMs, 1, 30_000, DEFAULT_TIMEOUT_MS);
    this.maxBytes = clampInteger(options.maxBytes, 1, HARD_MAX_BYTES, DEFAULT_MAX_BYTES);
    this.pageSize = clampInteger(options.pageSize, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE);
    this.endpoint = options.openverseEndpoint ?? OPENVERSE_ENDPOINT;
    this.userAgent = options.userAgent ?? USER_AGENT;
    this.lookup = options.lookup;
    this.maxCandidates = clampInteger(options.maxCandidates, 1, MAX_PAGE_SIZE, MAX_RESULTS_TO_TRY);
  }

  /** Busca un GIF: primero local, luego Openverse. Nunca lanza. */
  async find(query: string): Promise<GifResult | null> {
    try {
      const clean = cleanText(query, MAX_QUERY_LENGTH);
      if (!clean) return null;
      const key = normalizeForSearch(clean);
      if (!key) return null;
      const cached = this.results.get(key);
      if (cached) return cached;
      const running = this.inFlight.get(key);
      if (running) return running;

      const task = this.findInner(clean, key).finally(() => {
        this.inFlight.delete(key);
      });
      this.inFlight.set(key, task);
      return task;
    } catch {
      return null;
    }
  }

  /** Alias explicito para integraciones que prefieren el nombre completo. */
  async findGif(query: string): Promise<GifResult | null> {
    return this.find(query);
  }

  /** Alias de busqueda, equivalente a `find`. */
  async search(query: string): Promise<GifResult | null> {
    return this.find(query);
  }

  /** Limpia la cache de resultados (las descargas permanecen en disco). */
  clearCache(): void {
    this.results.clear();
    this.inFlight.clear();
  }

  private async findInner(query: string, key: string): Promise<GifResult | null> {
    try {
      const local = await this.local.search(query);
      if (local) {
        const result: GifResult = {
          path: local.path,
          title: local.title ?? titleFromFile(local.file),
          source: 'local',
        };
        if (local.attribution) result.attribution = local.attribution;
        if (local.license) result.license = local.license;
        this.results.set(key, result);
        return result;
      }
    } catch {
      // Se continua con la fuente remota.
    }

    try {
      const candidates = await searchOpenverseGifs(query, {
        fetchImpl: this.fetchImpl,
        timeoutMs: this.timeoutMs,
        pageSize: this.pageSize,
        endpoint: this.endpoint,
      });
      for (const candidate of candidates.slice(0, this.maxCandidates)) {
        const downloaded = await downloadGif(candidate.url, {
          cacheDir: this.cacheDir,
          fetchImpl: this.fetchImpl,
          timeoutMs: this.timeoutMs,
          maxBytes: this.maxBytes,
          userAgent: this.userAgent,
          ...(this.lookup ? { lookup: this.lookup } : {}),
        });
        if (!downloaded) continue;
        const result: GifResult = {
          path: downloaded.path,
          title: candidate.title,
          source: 'openverse',
          url: candidate.url,
        };
        if (candidate.creator) result.attribution = candidate.creator;
        if (candidate.license) result.license = candidate.license;
        this.results.set(key, result);
        return result;
      }
    } catch {
      return null;
    }
    return null;
  }
}

/** Atajo de una sola llamada: `await findGif('baile feliz')`. */
export async function findGif(
  query: string,
  options: GifServiceOptions = {},
): Promise<GifResult | null> {
  return new GifService(options).find(query);
}
