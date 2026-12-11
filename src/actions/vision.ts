import type { Message } from 'discord.js';
import type { ChatContentPart } from '../brain/types.js';
import { fetchPublicResource, type LinkLookup } from './links.js';

export const SUPPORTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Presupuesto total para no exceder el limite de payload del proveedor. */
export const MAX_TOTAL_IMAGE_BYTES = 12 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 15_000;

export interface CollectImagePartsOptions {
  /** Inyectable para tests; por defecto usa fetch global. */
  fetchImpl?: typeof fetch;
  /** Resolver DNS inyectable; por defecto usa dns.lookup con todas las IPs. */
  lookup?: LinkLookup;
  timeoutMs?: number;
  maxImages?: number;
  maxBytes?: number;
}

export interface CollectImagePartsResult {
  parts: ChatContentPart[];
  notes: string[];
}

/** Subconjunto de Attachment de discord.js que necesita la descarga. */
export interface ImageAttachmentLike {
  name?: string;
  contentType?: string | null;
  size?: number;
  url: string;
  /** CDN alternativo de Discord (media.discordapp.net). */
  proxyURL?: string;
}

export function normalizeMime(contentType?: string | null): string {
  if (typeof contentType !== 'string') return '';
  return contentType.split(';')[0]?.trim().toLowerCase() ?? '';
}

export function isSupportedImage(contentType?: string | null): boolean {
  const mime = normalizeMime(contentType);
  return (SUPPORTED_IMAGE_TYPES as readonly string[]).includes(mime);
}

export function toDataUrl(mimeType: string, data: string): string {
  return `data:${mimeType};base64,${data}`;
}

/** Recorta la lista a un maximo de imagenes conservando el resto de partes. */
export function limitParts(parts: ChatContentPart[], maxImages: number = MAX_IMAGES): ChatContentPart[] {
  const capped = Math.max(0, maxImages);
  const result: ChatContentPart[] = [];
  let images = 0;
  for (const part of parts) {
    if (part.type === 'image') {
      if (images >= capped) continue;
      images += 1;
    }
    result.push(part);
  }
  return result;
}

/** Tamano aproximado en bytes de un base64 (sin decodificar). */
export function base64Bytes(base64: string): number {
  const clean = base64.replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}

/** Firma real del archivo: el content-type de Discord no siempre es fiable. */
function sniffImageMime(buffer: Buffer): string {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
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
    buffer[3] === 0x38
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

function errorLabel(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
    return error.name || 'error';
  }
  return 'error';
}

/**
 * Descarga hasta 4 imagenes adjuntas de un mensaje de Discord y las devuelve
 * como partes multimodales. Nunca lanza por un adjunto defectuoso: anota el
 * fallo y continua con el resto.
 *
 * Stickers, avatares y adjuntos que no sean imagen se ignoran.
 */
export async function collectImageParts(
  message: Message,
  options: CollectImagePartsOptions = {},
): Promise<CollectImagePartsResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxImages = Math.max(0, options.maxImages ?? MAX_IMAGES);
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const notes: string[] = [];
  const parts: ChatContentPart[] = [];
  let totalBytes = 0;
  if (maxImages === 0) return { parts, notes };

  // Un tipo desconocido o ausente no es motivo para rendirse: algunos
  // adjuntos reenviados llegan como application/octet-stream. Se intenta la
  // descarga y se decide por la firma real del archivo.
  const attachments = [...message.attachments.values()].filter((attachment) => {
    const mime = normalizeMime(attachment.contentType);
    if (!mime) return true;
    if (isSupportedImage(mime)) return true;
    return mime === 'application/octet-stream' || mime === 'binary/octet-stream';
  });
  const skipped = message.attachments.size - attachments.length;
  if (skipped > 0) {
    notes.push(`${skipped} adjunto(s) ignorado(s): no son imagenes compatibles.`);
  }

  for (const attachment of attachments) {
    if (parts.length >= maxImages) {
      notes.push(`Solo se procesan ${maxImages} imagenes; el resto se ignora.`);
      break;
    }
    const label = attachment.name || 'imagen';
    if (typeof attachment.size === 'number' && attachment.size > maxBytes) {
      notes.push(`${label}: excede el limite de ${Math.round(maxBytes / (1024 * 1024))} MB.`);
      continue;
    }
    const mimeType = normalizeMime(attachment.contentType);
    try {
      const load = (url: string, waitMs: number) =>
        fetchPublicResource(url, {
          fetchImpl,
          lookup: options.lookup,
          timeoutMs: waitMs,
          maxBytes,
          protocols: ['https:'],
          headers: { accept: 'image/*' },
        });
      // El CDN de Discord falla de vez en cuando por un timeout puntual.
      // Se prueban la URL normal, el proxy de Discord y una espera mayor antes
      // de rendirse: perder la imagen por un fallo pasajero rompe la charla.
      const attempts: Array<{ url: string; waitMs: number }> = [];
      const push = (url: string | undefined, waitMs: number): void => {
        if (!url) return;
        if (attempts.some((attempt) => attempt.url === url && attempt.waitMs === waitMs)) return;
        attempts.push({ url, waitMs });
      };
      push(attachment.url, timeoutMs);
      push(
        (attachment as { proxyURL?: string }).proxyURL,
        timeoutMs,
      );
      push(attachment.url, Math.min(60_000, timeoutMs * 2));
      let loaded = await load(attempts[0]!.url, attempts[0]!.waitMs);
      const retryable = (): boolean =>
        !loaded.ok &&
        (loaded.error === 'timeout' || loaded.status === 429 || loaded.status >= 500);
      for (let index = 1; index < attempts.length && retryable(); index += 1) {
        // Pequeña espera entre intentos; el CDN suele recuperarse solo. Un
        // 404, una redirección bloqueada o un archivo enorme no se reintentan.
        await new Promise((resolve) => setTimeout(resolve, 300));
        loaded = await load(attempts[index]!.url, attempts[index]!.waitMs);
      }
      if (!loaded.ok) {
        if (loaded.status >= 400) {
          notes.push(`${label}: descarga fallida (HTTP ${loaded.status}).`);
        } else if (loaded.error === 'respuesta demasiado grande') {
          notes.push(`${label}: excede el limite de ${Math.round(maxBytes / (1024 * 1024))} MB.`);
        } else {
          notes.push(`${label}: no se pudo abrir la imagen (${loaded.error ?? 'error'}).`);
        }
        continue;
      }
      const buffer = Buffer.from(loaded.body ?? new Uint8Array());
      const headerMime = normalizeMime(loaded.headers?.get('content-type'));
      const sniffed = sniffImageMime(buffer);
      const finalMime = sniffed || headerMime || mimeType;
      if (!isSupportedImage(finalMime)) {
        notes.push(`${label}: tipo de contenido no soportado (${finalMime || 'desconocido'}).`);
        continue;
      }
      if (buffer.byteLength === 0) {
        notes.push(`${label}: archivo vacio.`);
        continue;
      }
      if (buffer.byteLength > maxBytes) {
        notes.push(`${label}: excede el limite de ${Math.round(maxBytes / (1024 * 1024))} MB.`);
        continue;
      }
      if (totalBytes + buffer.byteLength > MAX_TOTAL_IMAGE_BYTES) {
        notes.push(`${label}: se omite para no exceder el peso total de imagenes.`);
        break;
      }
      totalBytes += buffer.byteLength;
      const data = buffer.toString('base64');
      parts.push({ type: 'image', mimeType: finalMime, data });
    } catch (error) {
      notes.push(`${label}: no se pudo descargar (${errorLabel(error)}).`);
    }
  }

  return { parts: limitParts(parts, maxImages), notes };
}
