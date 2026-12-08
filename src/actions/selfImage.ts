import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatContentPart } from '../brain/types.js';

/**
 * Reconocimiento de la propia foto de perfil.
 *
 * Discord entrega las imagenes como bytes; para comparar el avatar usamos un
 * dHash perceptual de 64 bits calculado con ffmpeg. Es barato, no agrega
 * dependencias nativas y tolera recompresion/redimensionado. Cuando el hash no
 * alcanza (por ejemplo, una captura que contiene el avatar), el respondedor
 * puede adjuntar el avatar como imagen de referencia al modelo.
 */

export const DEFAULT_AVATAR_THRESHOLD = 10;
const MAX_AVATAR_BYTES = 8 * 1024 * 1024;
const MAX_SNAPSHOT_CACHE = 8;
const HASH_WIDTH = 9;
const HASH_HEIGHT = 8;
const HASH_PIXELS = HASH_WIDTH * HASH_HEIGHT;

export interface ImageHash {
  dhash: string;
  ahash: string;
}

export type ImageHasher = (buffer: Buffer, mimeType: string) => Promise<ImageHash | null>;

export interface AvatarSnapshot {
  part: Extract<ChatContentPart, { type: 'image' }>;
  hash: ImageHash | null;
}

export interface AvatarRecognizerOptions {
  avatarUrl?: string;
  ffmpeg?: string;
  fetchImpl?: typeof fetch;
  hashImage?: ImageHasher;
  threshold?: number;
}

export interface AvatarMatch {
  matched: boolean;
  distance: number;
  snapshot: AvatarSnapshot;
}

function mimeToExtension(mimeType: string): string {
  const mime = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/gif') return '.gif';
  return '.jpg';
}

function normalizeMime(mimeType: string | null | undefined): string {
  if (typeof mimeType !== 'string') return '';
  return mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
}

function bitsToHex(bits: number[]): string {
  let hex = '';
  for (let index = 0; index < bits.length; index += 4) {
    const nibble =
      ((bits[index] ?? 0) << 3) |
      ((bits[index + 1] ?? 0) << 2) |
      ((bits[index + 2] ?? 0) << 1) |
      (bits[index + 3] ?? 0);
    hex += nibble.toString(16);
  }
  return hex;
}

/** Convierte 72 bytes grises (9x8) en dHash y aHash perceptuales. */
export function hashRawGray(raw: Uint8Array): ImageHash | null {
  if (raw.length < HASH_PIXELS) return null;
  const pixels = raw.subarray(0, HASH_PIXELS);
  const dhashBits: number[] = [];
  for (let y = 0; y < HASH_HEIGHT; y += 1) {
    for (let x = 0; x < HASH_WIDTH - 1; x += 1) {
      const left = pixels[y * HASH_WIDTH + x] ?? 0;
      const right = pixels[y * HASH_WIDTH + x + 1] ?? 0;
      dhashBits.push(left > right ? 1 : 0);
    }
  }

  let sum = 0;
  for (let index = 0; index < 64; index += 1) sum += pixels[index] ?? 0;
  const average = sum / 64;
  const ahashBits: number[] = [];
  for (let index = 0; index < 64; index += 1) {
    ahashBits.push((pixels[index] ?? 0) > average ? 1 : 0);
  }
  return { dhash: bitsToHex(dhashBits), ahash: bitsToHex(ahashBits) };
}

function runFfmpegRaw(
  binary: string,
  args: string[],
  timeoutMs = 8_000,
): Promise<Buffer | null> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (value: Buffer | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      finish(null);
      return;
    }
    const chunks: Buffer[] = [];
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(null);
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    child.on('error', () => finish(null));
    child.on('close', (code) => finish(code === 0 ? Buffer.concat(chunks) : null));
  });
}

/** Hash perceptual por defecto, usando ffmpeg. Nunca lanza. */
export async function hashImageWithFfmpeg(
  buffer: Buffer,
  mimeType: string,
  ffmpeg = 'ffmpeg',
): Promise<ImageHash | null> {
  let dir: string | undefined;
  try {
    if (buffer.byteLength === 0) return null;
    dir = await mkdtemp(join(tmpdir(), 'karakord-self-'));
    const input = join(dir, `avatar${mimeToExtension(mimeType)}`);
    await writeFile(input, buffer);
    const raw = await runFfmpegRaw(ffmpeg, [
      '-v',
      'error',
      '-i',
      input,
      '-frames:v',
      '1',
      '-vf',
      `scale=${HASH_WIDTH}:${HASH_HEIGHT}:flags=area,format=gray`,
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    if (!raw || raw.byteLength < HASH_PIXELS) return null;
    return hashRawGray(raw.subarray(0, HASH_PIXELS));
  } catch {
    return null;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function hammingDistanceHex(left: string, right: string): number {
  if (left.length !== right.length) return Number.POSITIVE_INFINITY;
  let distance = 0;
  for (let index = 0; index < left.length; index += 1) {
    const value = Number.parseInt(left[index] ?? '0', 16) ^ Number.parseInt(right[index] ?? '0', 16);
    distance +=
      (value & 1) +
      ((value >> 1) & 1) +
      ((value >> 2) & 1) +
      ((value >> 3) & 1);
  }
  return distance;
}

/** Distancia combinada: dHash manda; aHash solo ayuda en casos cercanos. */
export function hashDistance(left: ImageHash, right: ImageHash): number {
  const dhash = hammingDistanceHex(left.dhash, right.dhash);
  const ahash = hammingDistanceHex(left.ahash, right.ahash);
  if (dhash <= DEFAULT_AVATAR_THRESHOLD) return dhash;
  if (ahash <= 6 && dhash <= 20) return dhash;
  return Math.min(dhash, ahash + 2);
}

export function isSameImage(
  left: ImageHash,
  right: ImageHash,
  threshold = DEFAULT_AVATAR_THRESHOLD,
): boolean {
  return hashDistance(left, right) <= threshold;
}

const SELF_IMAGE_CUES = [
  /\beres\s+t[uú](?=\s|[.,!?]|$)/iu,
  /\besa\s+eres\s+t[uú](?=\s|[.,!?]|$)/iu,
  /\bs[ií]\s+eres\s+t[uú](?=\s|[.,!?]|$)/iu,
  /\bno\s+eres\s+t[uú](?=\s|[.,!?]|$)/iu,
  /\b(tu|tus)\s+(foto|avatar|imagen|pfp|fotito|carita|cara)\b/iu,
  /\bla\s+de\s+la\s+foto\b/iu,
  /\bla\s+foto\s+eres\s+t[uú](?=\s|[.,!?]|$)/iu,
  /\bte\s+pareces\b/iu,
  /\besa\s+cara\b/iu,
  /\bese\s+eres\s+t[uú](?=\s|[.,!?]|$)/iu,
];

/** True si el texto sugiere que la imagen puede ser el propio avatar. */
export function avatarRecognitionCues(text: string): boolean {
  return typeof text === 'string' && SELF_IMAGE_CUES.some((pattern) => pattern.test(text));
}

const snapshotCache = new Map<string, Promise<AvatarSnapshot | null>>();

async function loadAvatarSnapshot(
  avatarUrl: string,
  options: AvatarRecognizerOptions,
): Promise<AvatarSnapshot | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(avatarUrl, { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) return null;
  const mimeType = normalizeMime(response.headers.get('content-type'));
  if (!mimeType.startsWith('image/')) return null;
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_AVATAR_BYTES) return null;
  const hashImage = options.hashImage ?? ((data: Buffer, mime: string) => hashImageWithFfmpeg(data, mime, options.ffmpeg));
  const hash = await hashImage(buffer, mimeType).catch(() => null);
  return {
    part: { type: 'image', mimeType, data: buffer.toString('base64') },
    hash,
  };
}

/** Descarga y cachea el avatar propio por URL. */
export function getAvatarSnapshot(
  avatarUrl: string | undefined,
  options: AvatarRecognizerOptions = {},
): Promise<AvatarSnapshot | null> {
  if (!avatarUrl) return Promise.resolve(null);
  const cached = snapshotCache.get(avatarUrl);
  if (cached) return cached;
  const promise = loadAvatarSnapshot(avatarUrl, options).catch(() => null);
  snapshotCache.set(avatarUrl, promise);
  if (snapshotCache.size > MAX_SNAPSHOT_CACHE) {
    const oldest = snapshotCache.keys().next().value;
    if (oldest) snapshotCache.delete(oldest);
  }
  return promise;
}

/** Compara una imagen adjunta con el avatar propio. */
export async function matchImageToAvatar(
  part: ChatContentPart,
  avatarUrl: string | undefined,
  options: AvatarRecognizerOptions = {},
): Promise<AvatarMatch | null> {
  if (!avatarUrl || part.type !== 'image') return null;
  const snapshot = await getAvatarSnapshot(avatarUrl, options);
  if (!snapshot?.hash) return null;
  const buffer = Buffer.from(part.data, 'base64');
  if (buffer.byteLength === 0) return null;
  const hashImage = options.hashImage ?? ((data: Buffer, mime: string) => hashImageWithFfmpeg(data, mime, options.ffmpeg));
  const hash = await hashImage(buffer, part.mimeType).catch(() => null);
  if (!hash) return null;
  const distance = hashDistance(hash, snapshot.hash);
  return {
    matched: distance <= (options.threshold ?? DEFAULT_AVATAR_THRESHOLD),
    distance,
    snapshot,
  };
}
