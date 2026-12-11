import type { Message } from 'discord.js';
import type { ChatContentPart } from '../brain/types.js';
import { fetchPublicResource, type LinkLookup } from './links.js';

export const SUPPORTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Presupuesto total para no exceder el limite de payload del proveedor. */
export const MAX_TOTAL_IMAGE_BYTES = 12 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 8_000;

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

  const attachments = [...message.attachments.values()].filter((attachment) =>
    isSupportedImage(attachment.contentType),
  );
  const skipped = message.attachments.size - attachments.length;
  if (skipped > 0 && attachments.length > 0) {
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
      const load = () =>
        fetchPublicResource(attachment.url, {
          fetchImpl,
          lookup: options.lookup,
          timeoutMs,
          maxBytes,
          protocols: ['https:'],
          headers: { accept: 'image/*' },
        });
      // Los CDN de Discord fallan de vez en cuando por un timeout puntual.
      // Un segundo intento evita perder la imagen y que el modelo responda
      // "no me llegó el adjunto" por un fallo pasajero.
      let loaded = await load();
      if (!loaded.ok && loaded.error === 'timeout') loaded = await load();
      if (!loaded.ok) {
        if (loaded.status >= 400) {
          notes.push(`${label}: descarga fallida (HTTP ${loaded.status}).`);
        } else if (loaded.error === 'respuesta demasiado grande') {
          notes.push(`${label}: excede el limite de ${Math.round(maxBytes / (1024 * 1024))} MB.`);
        } else {
          notes.push(`${label}: no se pudo descargar (${loaded.error ?? 'error'}).`);
        }
        continue;
      }
      const headerMime = normalizeMime(loaded.headers?.get('content-type'));
      if (headerMime && !isSupportedImage(headerMime)) {
        notes.push(`${label}: tipo de contenido no soportado (${headerMime}).`);
        continue;
      }
      const buffer = Buffer.from(loaded.body ?? new Uint8Array());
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
      parts.push({ type: 'image', mimeType, data });
    } catch (error) {
      notes.push(`${label}: no se pudo descargar (${errorLabel(error)}).`);
    }
  }

  return { parts: limitParts(parts, maxImages), notes };
}
