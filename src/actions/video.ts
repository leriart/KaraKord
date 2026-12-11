import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatContentPart } from '../brain/types.js';
import { fetchPublicResource, type LinkLookup } from './links.js';

/** Máximo de fotogramas por mensaje: el modelo acepta 4 imágenes por turno. */
export const MAX_VIDEO_FRAMES = 4;
export const MAX_VIDEO_BYTES = 25 * 1024 * 1024;
const VIDEO_EXTENSION = /\.(mp4|mov|webm|mkv|m4v|avi)$/i;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 20_000;
const DEFAULT_FFMPEG_TIMEOUT_MS = 15_000;
/** Si ffprobe no responde se asume un clip corto-medio para repartir fotogramas. */
const FALLBACK_DURATION_SECONDS = 10;

export interface VideoAttachmentLike {
  name?: string | null;
  contentType?: string | null;
  size?: number;
  url: string;
}

export interface VideoMessageLike {
  attachments?: { values?: () => Iterable<VideoAttachmentLike> } | null;
  /** GIF de Tenor/Giphy: Discord los manda como embed `gifv` con un mp4. */
  embeds?: Array<{ type?: string | null; video?: { url?: string | null } | null; url?: string | null }> | null;
}

/** Ejecuta un binario y devuelve su salida estándar. Inyectable en pruebas. */
export type VideoRunner = (
  command: string,
  args: readonly string[],
  options: { timeout: number },
) => Promise<{ stdout?: string }>;

const defaultRunner: VideoRunner = (command, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      { timeout: options.timeout, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve({ stdout: String(stdout ?? '') });
      },
    );
  });

export interface CollectVideoPartsOptions {
  fetchImpl?: typeof fetch;
  lookup?: LinkLookup;
  /** Binario de ffmpeg; sin él no se procesa vídeo. */
  ffmpeg?: string;
  runner?: VideoRunner;
  /** Tope de fotogramas disponibles en este turno. */
  maxFrames?: number;
  maxBytes?: number;
  /** También abre los GIF adjuntos y los gifv de embeds como fotogramas. */
  includeGifs?: boolean;
  downloadTimeoutMs?: number;
  ffmpegTimeoutMs?: number;
}

export interface CollectVideoPartsResult {
  parts: ChatContentPart[];
  /** Una línea por vídeo para el texto del turno. */
  lines: string[];
  notes: string[];
  /** Nombres de los vídeos que sí se pudieron leer o intentar. */
  handled: Set<string>;
}

export function isGifAttachment(attachment: {
  name?: string | null;
  contentType?: string | null;
  url?: string;
}): boolean {
  const mime = (attachment.contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'image/gif') return true;
  const name = (attachment.name ?? attachment.url ?? '').split('?')[0] ?? '';
  return /\.gif$/i.test(name);
}

export function isVideoAttachment(attachment: {
  name?: string | null;
  contentType?: string | null;
}): boolean {
  const mime = (attachment.contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return mime.startsWith('video/') || VIDEO_EXTENSION.test(attachment.name ?? '');
}

/**
 * Cuántos fotogramas pedir según la duración: un clip de dos segundos se ve en
 * dos tomas; uno largo se reparte en cuatro, que es lo que cabe en un turno.
 */
export function framesForDuration(seconds: number, maxFrames = MAX_VIDEO_FRAMES): number {
  const cap = Math.max(0, Math.min(MAX_VIDEO_FRAMES, Math.floor(maxFrames)));
  if (cap === 0) return 0;
  if (!Number.isFinite(seconds) || seconds <= 0) return Math.min(cap, 2);
  const wanted = Math.ceil(seconds / 6) + 1;
  return Math.max(Math.min(2, cap), Math.min(cap, wanted));
}

/** Instantes (s) repartidos al centro de tramos iguales, sin tocar el borde. */
export function frameTimestamps(seconds: number, count: number): number[] {
  if (count <= 0) return [];
  const duration = Number.isFinite(seconds) && seconds > 0 ? seconds : FALLBACK_DURATION_SECONDS;
  return Array.from({ length: count }, (_, index) => {
    const at = ((index + 0.5) / count) * duration;
    return Math.round(Math.min(at, Math.max(0, duration - 0.05)) * 100) / 100;
  });
}

function probeBinary(ffmpeg: string): string {
  return ffmpeg.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1');
}

async function probeDuration(
  ffmpeg: string,
  input: string,
  runner: VideoRunner,
  timeout: number,
): Promise<number | null> {
  try {
    const { stdout } = await runner(
      probeBinary(ffmpeg),
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', input],
      { timeout },
    );
    const value = Number.parseFloat((stdout ?? '').trim().split('\n')[0] ?? '');
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function clock(seconds: number): string {
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, '0')}s`;
}

/**
 * Descarga los vídeos adjuntos de un mensaje y los convierte en fotogramas
 * repartidos según la duración, para que el modelo pueda verlos y reaccionar.
 * Nunca lanza: anota el motivo y sigue.
 */
export async function collectVideoParts(
  message: VideoMessageLike,
  options: CollectVideoPartsOptions = {},
): Promise<CollectVideoPartsResult> {
  const result: CollectVideoPartsResult = { parts: [], lines: [], notes: [], handled: new Set() };
  const ffmpeg = options.ffmpeg?.trim();
  const collection = message.attachments;
  const files =
    collection && typeof collection.values === 'function' ? [...collection.values()] : [];
  const videos: Array<VideoAttachmentLike & { animated?: boolean }> = files
    .filter((file) => isVideoAttachment(file) || (options.includeGifs === true && isGifAttachment(file)))
    .map((file) => ({ ...file, animated: isGifAttachment(file) }));
  if (options.includeGifs) {
    for (const embed of message.embeds ?? []) {
      const url = embed.video?.url;
      if (embed.type === 'gifv' && url && !videos.some((video) => video.url === url)) {
        videos.push({ name: 'gif.mp4', contentType: 'video/mp4', url, animated: true });
      }
    }
  }
  videos.splice(2);
  if (videos.length === 0) return result;

  for (const video of videos) result.handled.add(video.name ?? video.url);
  if (!ffmpeg) {
    result.notes.push('hay un video o GIF, pero no hay ffmpeg para leerlo.');
    return result;
  }

  const runner = options.runner ?? defaultRunner;
  const maxBytes = options.maxBytes ?? MAX_VIDEO_BYTES;
  let budget = Math.max(0, Math.min(MAX_VIDEO_FRAMES, options.maxFrames ?? MAX_VIDEO_FRAMES));

  for (const [index, video] of videos.entries()) {
    const label = video.name || `video ${index + 1}`;
    if (budget <= 0) {
      result.notes.push(`${label}: no cabe en este turno; solo se ven los primeros videos.`);
      continue;
    }
    if (typeof video.size === 'number' && video.size > maxBytes) {
      result.notes.push(`${label}: pesa demasiado para abrirlo (${Math.round(video.size / 1048576)} MB).`);
      continue;
    }

    let dir: string | undefined;
    try {
      const loaded = await fetchPublicResource(video.url, {
        fetchImpl: options.fetchImpl,
        lookup: options.lookup,
        timeoutMs: options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS,
        maxBytes,
        protocols: ['https:'],
        headers: { accept: 'video/*' },
      });
      if (!loaded.ok || !loaded.body || loaded.body.length === 0) {
        result.notes.push(`${label}: no se pudo descargar (${loaded.error ?? `HTTP ${loaded.status}`}).`);
        continue;
      }

      dir = await mkdtemp(join(tmpdir(), 'karakord-video-'));
      const input = join(dir, 'input.bin');
      await writeFile(input, loaded.body);
      const timeout = options.ffmpegTimeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS;
      const duration = await probeDuration(ffmpeg, input, runner, timeout);
      const count = framesForDuration(duration ?? FALLBACK_DURATION_SECONDS, budget);
      const stamps = frameTimestamps(duration ?? FALLBACK_DURATION_SECONDS, count);

      const taken: number[] = [];
      for (const [position, at] of stamps.entries()) {
        const output = join(dir, `frame-${index}-${position}.jpg`);
        try {
          await runner(
            ffmpeg,
            [
              '-y', '-loglevel', 'error',
              '-ss', String(at),
              '-i', input,
              '-frames:v', '1',
              '-vf', "scale='min(768,iw)':-2",
              '-q:v', '4',
              output,
            ],
            { timeout },
          );
          const data = await readFile(output);
          if (data.length === 0) continue;
          result.parts.push({ type: 'image', mimeType: 'image/jpeg', data: data.toString('base64') });
          taken.push(at);
        } catch {
          // un fotograma fallido no tumba el resto
        }
      }

      if (taken.length === 0) {
        result.notes.push(`${label}: no se pudieron sacar fotogramas.`);
        continue;
      }
      budget -= taken.length;
      const length = duration ? ` de ${clock(duration)}` : '';
      const noun = video.animated ? 'GIF' : 'Video';
      result.lines.push(
        `[${noun} «${label}»${length}: te llegan ${taken.length} fotograma${taken.length === 1 ? '' : 's'}, ` +
          `en ${taken.map(clock).join(', ')}, en orden. Reacciona a lo que pasa en ellos como si lo hubieras visto; ` +
          (video.animated ? 'es una animación en bucle.]' : 'no tienes el audio.]'),
      );
    } catch (error) {
      result.notes.push(`${label}: no se pudo leer (${error instanceof Error ? error.name : 'error'}).`);
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  return result;
}
