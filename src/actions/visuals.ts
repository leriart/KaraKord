import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  fetchPublicResource,
  isAllowedPort,
  isBlockedHostname,
  isBlockedIp,
  type LinkLookup,
} from './links.js';
import type { ChatContentPart } from '../brain/types.js';
import {
  DEFAULT_TIMEOUT_MS,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_TOTAL_IMAGE_BYTES,
  isSupportedImage,
  normalizeMime,
} from './vision.js';

const execFileAsync = promisify(execFile);

export const MAX_EXTRA_IMAGES = MAX_IMAGES;
export const MAX_EXTRA_IMAGE_BYTES = MAX_IMAGE_BYTES;
export const MAX_EXTRA_TOTAL_BYTES = MAX_TOTAL_IMAGE_BYTES;
export const DEFAULT_EXTRA_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;

const STICKER_FORMAT = {
  PNG: 1,
  APNG: 2,
  LOTTIE: 3,
  GIF: 4,
} as const;

type StickerFormat = 'png' | 'apng' | 'lottie' | 'gif' | 'unknown';

const CUSTOM_EMOJI_PATTERN = /<(a?):([A-Za-z0-9_]{2,32}):(\d{15,25})>/g;

/** Coleccion minima compatible con discord.js Collection y con arrays en tests. */
export interface VisualCollectionLike<T> {
  values(): Iterable<T>;
}

export interface VisualStickerLike {
  id?: string | null;
  name?: string | null;
  format?: number | string | null;
  url?: string | null;
}

export interface VisualStickerItemLike {
  id?: string | null;
  name?: string | null;
  format?: number | string | null;
}

export interface VisualEmbedAssetLike {
  url?: string | null;
  proxyURL?: string | null;
  thumbnail?: VisualEmbedAssetLike | null;
}

export interface VisualEmbedLike {
  image?: VisualEmbedAssetLike | null;
  thumbnail?: VisualEmbedAssetLike | null;
  video?: VisualEmbedAssetLike | null;
}

export interface VisualSnapshotLike {
  content?: string | null;
  embeds?: readonly VisualEmbedLike[] | null;
  stickers?: VisualCollectionLike<VisualStickerLike> | readonly VisualStickerLike[] | null;
  stickerItems?: VisualCollectionLike<VisualStickerItemLike> | readonly VisualStickerItemLike[] | null;
}

/**
 * Subconjunto estructural de Message. No depende de discord.js para que las
 * pruebas puedan usar objetos planos y para no acoplar la descarga al cliente.
 */
export interface VisualMessageLike {
  content?: string | null;
  stickers?: VisualCollectionLike<VisualStickerLike> | readonly VisualStickerLike[] | null;
  stickerItems?: VisualCollectionLike<VisualStickerItemLike> | readonly VisualStickerItemLike[] | null;
  embeds?: readonly VisualEmbedLike[] | null;
  messageSnapshots?: VisualCollectionLike<VisualSnapshotLike> | readonly VisualSnapshotLike[] | null;
}

export interface VisualRunnerOptions {
  /** Timeout en milisegundos para el proceso externo. */
  timeout: number;
}

export interface VisualRunnerResult {
  code?: number | string | null;
  stdout?: string | Uint8Array;
  stderr?: string | Uint8Array;
}

/** Runner inyectable para ffmpeg; por defecto usa execFile. */
export type VisualRunner = (
  command: string,
  args: readonly string[],
  options: VisualRunnerOptions,
) => Promise<VisualRunnerResult | void>;

export interface CollectExtraVisualPartsOptions {
  /** Inyectable para tests; por defecto usa fetch global. */
  fetchImpl?: typeof fetch;
  /** Resolver DNS inyectable; por defecto usa dns.lookup con todas las IPs. */
  lookup?: LinkLookup;
  /** Ruta o nombre del binario ffmpeg. Sin el no se intenta convertir. */
  ffmpeg?: string;
  /** Runner para ffmpeg; si se omite se usa execFile. */
  runner?: VisualRunner;
  timeoutMs?: number;
  maxImages?: number;
  maxBytes?: number;
  /** Presupuesto total; existe sobre todo para pruebas con datos pequenos. */
  maxTotalBytes?: number;
}

export interface CollectExtraVisualPartsResult {
  parts: ChatContentPart[];
  notes: string[];
}

interface VisualSource {
  /** Clave estable para deduplicar por id (sticker/emoji) o URL. */
  key: string;
  url: string;
  label: string;
  /** APNG/GIF de sticker: intentar el primer frame aunque el MIME sea PNG. */
  convertFrame: boolean;
}

const defaultVisualRunner: VisualRunner = async (command, args, options) => {
  await execFileAsync(command, [...args], { timeout: options.timeout, maxBuffer: 32 * 1024 * 1024 });
};

function collectionValues<T>(
  source: VisualCollectionLike<T> | readonly T[] | null | undefined,
): T[] {
  if (!source) return [];
  if (Array.isArray(source)) return source.slice() as T[];
  if (typeof (source as { values?: unknown }).values === 'function') {
    try {
      return [...(source as VisualCollectionLike<T>).values()];
    } catch {
      return [];
    }
  }
  try {
    return [...(source as Iterable<T>)];
  } catch {
    return [];
  }
}

function normalizeId(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function numericId(value: string): boolean {
  return /^\d{1,25}$/.test(value);
}

/**
 * Filtro sincrono para imagenes remotas: solo HTTPS, sin credenciales ni
 * puertos raros y sin hosts internos evidentes. La resolucion DNS y las
 * redirecciones se validan despues en `fetchPublicResource`.
 */
function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  if (!clean) return null;
  try {
    const url = new URL(clean);
    if (url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (!isAllowedPort(url)) return null;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isBlockedHostname(host)) return null;
    if (isIP(host) !== 0 && isBlockedIp(host)) return null;
    return url.href;
  } catch {
    return null;
  }
}

function urlExtension(url: string): string {
  try {
    const path = new URL(url).pathname.toLowerCase();
    const dot = path.lastIndexOf('.');
    return dot >= 0 ? path.slice(dot + 1) : '';
  } catch {
    const clean = url.toLowerCase().split(/[?#]/, 1)[0] ?? '';
    const dot = clean.lastIndexOf('.');
    return dot >= 0 ? clean.slice(dot + 1) : '';
  }
}

function looksLikeGifUrl(url: string): boolean {
  if (urlExtension(url) === 'gif') return true;
  try {
    return new URL(url).searchParams.get('format')?.toLowerCase() === 'gif';
  } catch {
    return false;
  }
}

function isClearlyNotImage(url: string): boolean {
  const ext = urlExtension(url);
  return ['mp4', 'webm', 'mov', 'm4v', 'json', 'lottie', 'txt', 'html', 'htm', 'pdf'].includes(ext);
}

function resolveStickerFormat(format: unknown, url: string): StickerFormat {
  const asNumber =
    typeof format === 'number'
      ? format
      : typeof format === 'string' && /^\d+$/.test(format.trim())
        ? Number(format)
        : Number.NaN;
  if (asNumber === STICKER_FORMAT.PNG) return 'png';
  if (asNumber === STICKER_FORMAT.APNG) return 'apng';
  if (asNumber === STICKER_FORMAT.LOTTIE) return 'lottie';
  if (asNumber === STICKER_FORMAT.GIF) return 'gif';

  if (typeof format === 'string') {
    const named = format.trim().toLowerCase();
    if (named === 'png' || named === 'apng' || named === 'lottie' || named === 'gif') return named;
  }

  const ext = urlExtension(url);
  if (ext === 'json' || ext === 'lottie') return 'lottie';
  if (ext === 'gif') return 'gif';
  if (ext === 'apng') return 'apng';
  if (ext === 'png') return 'png';
  return 'unknown';
}

function stickerCdnUrl(id: string, format: StickerFormat): string {
  const extension = format === 'gif' ? 'gif' : format === 'lottie' ? 'json' : 'png';
  return `https://cdn.discordapp.com/stickers/${id}.${extension}`;
}

function emojiCdnUrl(id: string, animated: boolean): string {
  const extension = animated ? 'gif' : 'png';
  return `https://cdn.discordapp.com/emojis/${id}.${extension}?size=128&quality=lossless`;
}

function addSource(
  sources: VisualSource[],
  seenKeys: Set<string>,
  seenUrls: Set<string>,
  source: VisualSource,
): void {
  if (seenKeys.has(source.key) || seenUrls.has(source.url)) return;
  seenKeys.add(source.key);
  seenUrls.add(source.url);
  sources.push(source);
}

function addStickerSource(
  sticker: VisualStickerLike,
  scope: string,
  sources: VisualSource[],
  seenKeys: Set<string>,
  seenUrls: Set<string>,
  notes: string[],
): void {
  const id = normalizeId(sticker.id);
  const rawUrl = typeof sticker.url === 'string' ? sticker.url.trim() : '';
  const format = resolveStickerFormat(sticker.format, rawUrl);
  const name = typeof sticker.name === 'string' && sticker.name.trim() ? sticker.name.trim() : id || 'sin nombre';
  const label = `${scope} "${name}"`;

  if (format === 'lottie') {
    notes.push(`${label}: formato Lottie (JSON) no se puede ver; se omite.`);
    return;
  }

  const url = safeHttpUrl(rawUrl) ?? (numericId(id) ? stickerCdnUrl(id, format) : null);
  if (!url) {
    notes.push(`${label}: sin URL de sticker utilizable.`);
    return;
  }

  addSource(sources, seenKeys, seenUrls, {
    key: id ? `sticker:${id}` : `url:${url}`,
    url,
    label,
    convertFrame: format === 'apng' || format === 'gif',
  });
}

function addStickerItems(
  items: VisualCollectionLike<VisualStickerItemLike> | readonly VisualStickerItemLike[] | null | undefined,
  scope: string,
  sources: VisualSource[],
  seenKeys: Set<string>,
  seenUrls: Set<string>,
  notes: string[],
): void {
  for (const item of collectionValues(items)) {
    addStickerSource(item, scope, sources, seenKeys, seenUrls, notes);
  }
}

function addStickers(
  stickers: VisualCollectionLike<VisualStickerLike> | readonly VisualStickerLike[] | null | undefined,
  scope: string,
  sources: VisualSource[],
  seenKeys: Set<string>,
  seenUrls: Set<string>,
  notes: string[],
): void {
  for (const sticker of collectionValues(stickers)) {
    addStickerSource(sticker, scope, sources, seenKeys, seenUrls, notes);
  }
}

function addEmojiSources(
  content: string | null | undefined,
  scope: string,
  sources: VisualSource[],
  seenKeys: Set<string>,
  seenUrls: Set<string>,
): void {
  if (typeof content !== 'string' || content.length === 0) return;
  for (const match of content.matchAll(CUSTOM_EMOJI_PATTERN)) {
    const animated = match[1] === 'a';
    const name = match[2] ?? 'emoji';
    const id = match[3] ?? '';
    if (!id) continue;
    addSource(sources, seenKeys, seenUrls, {
      key: `emoji:${id}`,
      url: emojiCdnUrl(id, animated),
      label: `${scope} :${name}:`,
      convertFrame: animated,
    });
  }
}

function addEmbedSources(
  embed: VisualEmbedLike,
  scope: string,
  index: number,
  sources: VisualSource[],
  seenKeys: Set<string>,
  seenUrls: Set<string>,
): void {
  const candidates: Array<[string, VisualEmbedAssetLike | null | undefined]> = [
    ['imagen', embed.image],
    ['miniatura', embed.thumbnail],
    ['video', embed.video],
    ['miniatura del video', embed.video?.thumbnail],
  ];

  for (const [role, asset] of candidates) {
    if (!asset) continue;
    const raw =
      typeof asset.url === 'string' && asset.url.trim()
        ? asset.url.trim()
        : typeof asset.proxyURL === 'string'
          ? asset.proxyURL.trim()
          : '';
    if (!raw) continue;
    const url = safeHttpUrl(raw);
    if (!url || isClearlyNotImage(url)) continue;
    addSource(sources, seenKeys, seenUrls, {
      key: `url:${url}`,
      url,
      label: `${scope} ${index + 1} (${role})`,
      convertFrame: looksLikeGifUrl(url),
    });
  }
}

function addEmbeds(
  embeds: readonly VisualEmbedLike[] | null | undefined,
  scope: string,
  sources: VisualSource[],
  seenKeys: Set<string>,
  seenUrls: Set<string>,
): void {
  if (!Array.isArray(embeds)) return;
  embeds.forEach((embed, index) => {
    if (embed && typeof embed === 'object') {
      addEmbedSources(embed, scope, index, sources, seenKeys, seenUrls);
    }
  });
}

/** Recolecta las fuentes visuales en orden: mensaje directo y luego reenvios. */
function gatherSources(message: VisualMessageLike, notes: string[]): VisualSource[] {
  const sources: VisualSource[] = [];
  const seenKeys = new Set<string>();
  const seenUrls = new Set<string>();

  addStickers(message.stickers, 'sticker', sources, seenKeys, seenUrls, notes);
  addStickerItems(message.stickerItems, 'sticker', sources, seenKeys, seenUrls, notes);
  addEmojiSources(message.content, 'emoji', sources, seenKeys, seenUrls);
  addEmbeds(message.embeds, 'embed', sources, seenKeys, seenUrls);

  for (const snapshot of collectionValues(message.messageSnapshots)) {
    if (!snapshot || typeof snapshot !== 'object') continue;
    addStickers(snapshot.stickers, 'sticker reenviado', sources, seenKeys, seenUrls, notes);
    addStickerItems(snapshot.stickerItems, 'sticker reenviado', sources, seenKeys, seenUrls, notes);
    addEmojiSources(snapshot.content, 'emoji reenviado', sources, seenKeys, seenUrls);
    addEmbeds(snapshot.embeds, 'embed reenviado', sources, seenKeys, seenUrls);
  }

  return sources;
}

function sniffImageMime(buffer: Buffer): string {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 6 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }
  return '';
}

function mimeFromUrl(url: string): string {
  switch (urlExtension(url)) {
    case 'png':
    case 'apng':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    default:
      return '';
  }
}

function resolveImageMime(headerMime: string, buffer: Buffer, url: string): string {
  const sniffed = sniffImageMime(buffer);
  if (sniffed) return sniffed;
  const normalized = normalizeMime(headerMime);
  if (isSupportedImage(normalized)) return normalized;
  if (normalized && normalized !== 'application/octet-stream' && normalized !== 'binary/octet-stream') {
    return normalized;
  }
  return mimeFromUrl(url) || normalized;
}

function extensionForMime(mime: string): string {
  switch (normalizeMime(mime)) {
    case 'image/gif':
      return 'gif';
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    default:
      return 'bin';
  }
}

async function extractFirstFramePng(
  bytes: Buffer,
  mime: string,
  options: { ffmpeg?: string; runner?: VisualRunner; timeoutMs: number },
): Promise<Buffer | null> {
  const ffmpeg = options.ffmpeg?.trim();
  if (!ffmpeg) return null;
  const runner = options.runner ?? defaultVisualRunner;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'karakord-visual-'));
    const input = join(dir, `input.${extensionForMime(mime)}`);
    const output = join(dir, 'frame.png');
    await writeFile(input, bytes);
    const result = await runner(
      ffmpeg,
      ['-y', '-loglevel', 'error', '-i', input, '-frames:v', '1', output],
      { timeout: options.timeoutMs },
    );
    if (
      result &&
      result.code !== undefined &&
      result.code !== null &&
      Number(result.code) !== 0
    ) {
      return null;
    }
    const frame = await readFile(output);
    return frame.length > 0 ? frame : null;
  } catch {
    return null;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function errorLabel(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
    return error.name || 'error';
  }
  return 'error';
}

function bytesLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.max(0, Math.round(bytes))} B`;
}

/**
 * Descarga los visuales "extra" de un mensaje: stickers, emojis personalizados,
 * imagenes/GIFs de embeds y el contenido visual de mensajes reenviados.
 *
 * No toca `message.attachments`; esos los procesa `collectImageParts`. Los
 * APNG/GIF se convierten al primer frame PNG cuando hay ffmpeg y runner. Nunca
 * lanza por un fallo de red, formato, tamano o conversion: anota y continua.
 */
export async function collectExtraVisualParts(
  message: VisualMessageLike,
  options: CollectExtraVisualPartsOptions = {},
): Promise<CollectExtraVisualPartsResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_EXTRA_TIMEOUT_MS);
  const maxImages = Math.max(0, options.maxImages ?? MAX_EXTRA_IMAGES);
  const maxBytes = Math.max(0, options.maxBytes ?? MAX_EXTRA_IMAGE_BYTES);
  const maxTotalBytes = Math.max(0, options.maxTotalBytes ?? MAX_EXTRA_TOTAL_BYTES);
  const notes: string[] = [];
  const parts: ChatContentPart[] = [];

  if (maxImages === 0) return { parts, notes };

  const sources = gatherSources(message, notes);
  let totalBytes = 0;

  for (const source of sources) {
    if (parts.length >= maxImages) {
      notes.push(`Solo se procesan ${maxImages} imagenes extra; el resto se ignora.`);
      break;
    }

    try {
      const loaded = await fetchPublicResource(source.url, {
        fetchImpl,
        lookup: options.lookup,
        timeoutMs,
        maxBytes,
        protocols: ['https:'],
        headers: { accept: 'image/*' },
      });
      if (!loaded.ok) {
        if (loaded.status >= 400) {
          notes.push(`${source.label}: descarga fallida (HTTP ${loaded.status}).`);
        } else if (loaded.error === 'respuesta demasiado grande') {
          notes.push(`${source.label}: excede el limite de ${bytesLabel(maxBytes)}.`);
        } else {
          notes.push(`${source.label}: no se pudo descargar (${loaded.error ?? 'error'}).`);
        }
        continue;
      }

      const buffer = Buffer.from(loaded.body ?? new Uint8Array());
      if (buffer.length === 0) {
        notes.push(`${source.label}: archivo vacio.`);
        continue;
      }
      if (buffer.length > maxBytes) {
        notes.push(`${source.label}: excede el limite de ${bytesLabel(maxBytes)}.`);
        continue;
      }

      const headerMime = normalizeMime(loaded.headers?.get('content-type'));
      const mime = resolveImageMime(headerMime, buffer, source.url);
      if (!isSupportedImage(mime)) {
        notes.push(
          `${source.label}: tipo de contenido no soportado${mime ? ` (${mime})` : ''}.`,
        );
        continue;
      }

      let finalMime: string = mime;
      let finalBuffer: Buffer = buffer;
      const wantsFirstFrame = source.convertFrame || mime === 'image/gif';
      if (wantsFirstFrame && options.ffmpeg) {
        const frame = await extractFirstFramePng(buffer, mime, {
          ffmpeg: options.ffmpeg,
          runner: options.runner,
          timeoutMs,
        });
        if (frame) {
          finalMime = 'image/png';
          finalBuffer = frame;
        } else {
          notes.push(
            `${source.label}: no se pudo convertir el primer frame; se usa la imagen original.`,
          );
        }
      }

      if (finalBuffer.length > maxBytes) {
        notes.push(`${source.label}: excede el limite de ${bytesLabel(maxBytes)}.`);
        continue;
      }
      if (totalBytes + finalBuffer.length > maxTotalBytes) {
        notes.push(`${source.label}: se omite para no exceder el peso total de imagenes.`);
        break;
      }

      totalBytes += finalBuffer.length;
      parts.push({
        type: 'image',
        mimeType: finalMime,
        data: finalBuffer.toString('base64'),
      });
    } catch (error) {
      notes.push(`${source.label}: no se pudo descargar (${errorLabel(error)}).`);
    }
  }

  return { parts, notes };
}
