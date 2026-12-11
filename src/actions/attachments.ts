import type { Message } from 'discord.js';
import type { ChatContentPart } from '../brain/types.js';
import { sha256 } from '../util/text.js';
import type { SttService } from '../voice/stt.js';
import { transcribeAttachment } from './reference.js';
import {
  base64Bytes,
  collectImageParts,
  limitParts,
  MAX_TOTAL_IMAGE_BYTES,
} from './vision.js';
import { collectExtraVisualParts } from './visuals.js';
import { collectVideoParts, isGifAttachment, isVideoAttachment } from './video.js';

export interface AttachmentDeps {
  stt?: SttService;
  ffmpeg?: string;
  fetchImpl?: typeof fetch;
}

export interface EnrichedMessage {
  /** Texto visible + descripcion de adjuntos + transcripciones. */
  text: string;
  /** Imagenes listas para el modelo multimodal. */
  parts: ChatContentPart[];
  notes: string[];
  hasImages: boolean;
}

const AUDIO_EXTENSION = /\.(ogg|mp3|wav|m4a|opus|webm|flac)$/i;
const cache = new Map<string, Promise<EnrichedMessage>>();
const MAX_CACHE = 300;

/** Extrae texto util de embeds, stickers y mensajes reenviados. */
export function describeRichContent(message: Message): string[] {
  const lines: string[] = [];
  const embeds = Array.isArray(message.embeds) ? message.embeds : [];
  for (const embed of embeds.slice(0, 3)) {
    const bits = [embed.title, embed.description, embed.url, embed.author?.name]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map((value) => value.trim());
    if (bits.length > 0) lines.push('[Embed] ' + bits.join(' | ').slice(0, 600));
  }
  const stickers = (message as unknown as { stickers?: { values?: () => Iterable<{ name: string }> } }).stickers;
  if (typeof stickers?.values === 'function') {
    for (const sticker of stickers.values()) lines.push('[Sticker] ' + sticker.name);
  }
  const reactions = (
    message as unknown as {
      reactions?: { cache?: { values?: () => Iterable<{ emoji: { name?: string | null }; count?: number }> } };
    }
  ).reactions;
  if (typeof reactions?.cache?.values === 'function') {
    const summary: string[] = [];
    for (const reaction of reactions.cache.values()) {
      const name = reaction.emoji?.name ?? '?';
      summary.push(name + (reaction.count ? ' x' + reaction.count : ''));
    }
    if (summary.length > 0) lines.push('[Reacciones] ' + summary.slice(0, 8).join(' '));
  }
  const snapshots = (message as unknown as { messageSnapshots?: { values(): Iterable<{ content?: string }> } })
    .messageSnapshots;
  if (snapshots && typeof snapshots.values === 'function') {
    for (const snapshot of snapshots.values()) {
      if (snapshot.content?.trim()) lines.push('[Reenviado] ' + snapshot.content.trim().slice(0, 600));
    }
  }
  const poll = (message as unknown as { poll?: { question?: { text?: string }; answers?: { values(): Iterable<{ text?: string }> } } }).poll;
  if (poll?.question?.text) {
    const answers = poll.answers ? [...poll.answers.values()].map((answer) => answer.text).filter(Boolean) : [];
    lines.push('[Encuesta] ' + [poll.question.text, ...answers].join(' / ').slice(0, 400));
  }
  return lines;
}

function attachmentList(message: Message): Array<{ name?: string; contentType?: string | null; size?: number; url: string }> {
  const collection = (message as unknown as { attachments?: { values?: () => Iterable<{ name?: string; contentType?: string | null; size?: number; url: string }> } }).attachments;
  if (typeof collection?.values !== 'function') return [];
  return [...collection.values()];
}

function audioAttachments(message: Message): Array<{ url: string; name: string }> {
  return attachmentList(message)
    .filter((attachment) => {
      if (isVideoAttachment(attachment)) return false;
      const mime = (attachment.contentType ?? '').toLowerCase();
      return mime.startsWith('audio/') || AUDIO_EXTENSION.test(attachment.name ?? '');
    })
    .slice(0, 2)
    .map((attachment) => ({ url: attachment.url, name: attachment.name ?? 'audio.ogg' }));
}

async function enrichInner(message: Message, deps: AttachmentDeps): Promise<EnrichedMessage> {
  const notes: string[] = [];
  let parts: ChatContentPart[] = [];
  try {
    const images = await collectImageParts(message, { fetchImpl: deps.fetchImpl });
    parts = images.parts;
    notes.push(...images.notes);
    const usedBytes = parts
      .filter((part) => part.type === 'image')
      .reduce((sum, part) => sum + base64Bytes(part.data), 0);
    const extra = await collectExtraVisualParts(message, {
      fetchImpl: deps.fetchImpl,
      ffmpeg: deps.ffmpeg,
      maxImages: Math.max(0, 4 - parts.length),
      maxTotalBytes: Math.max(0, MAX_TOTAL_IMAGE_BYTES - usedBytes),
    });
    parts = limitParts([...parts, ...extra.parts], 4);
    notes.push(...extra.notes);
  } catch (error) {
    notes.push('no se pudieron leer las imagenes: ' + (error instanceof Error ? error.message : 'error'));
  }

  // Videos adjuntos: se reparten en fotogramas segun la duracion con lo que
  // quede de cupo (el modelo acepta 4 imagenes por turno).
  const videoLines: string[] = [];
  let videoHandled = new Set<string>();
  try {
    // Un GIF adjunto ya entró como imagen (un solo fotograma, sin animación).
    // Con ffmpeg se sustituye por fotogramas repartidos; si falla, se conserva.
    const hasGif = attachmentList(message).some((file) => isGifAttachment(file));
    const gifParts = hasGif && deps.ffmpeg ? parts.filter((part) => part.type === 'image' && part.mimeType === 'image/gif') : [];
    if (gifParts.length > 0) parts = parts.filter((part) => !gifParts.includes(part));
    const video = await collectVideoParts(message, {
      fetchImpl: deps.fetchImpl,
      ffmpeg: deps.ffmpeg,
      includeGifs: true,
      maxFrames: Math.max(0, 4 - parts.length),
    });
    if (gifParts.length > 0 && video.parts.length === 0) parts = [...gifParts, ...parts];
    parts = limitParts([...parts, ...video.parts], 4);
    videoLines.push(...video.lines);
    notes.push(...video.notes);
    videoHandled = video.handled;
  } catch (error) {
    notes.push('no se pudo leer el video: ' + (error instanceof Error ? error.message : 'error'));
  }

  const lines: string[] = [];
  const base = message.content?.trim() ?? '';
  if (base) lines.push(base);

  if (parts.length > 0) {
    lines.push('[El autor adjunto ' + parts.length + (parts.length === 1 ? ' imagen' : ' imagenes') + ' y las estas viendo.]');
  }
  lines.push(...videoLines);
  for (const note of notes) lines.push('[Aviso de adjunto] ' + note);

  for (const audio of audioAttachments(message)) {
    const transcript = await transcribeAttachment(audio.url, audio.name, {
      stt: deps.stt,
      ffmpeg: deps.ffmpeg,
      fetchImpl: deps.fetchImpl,
    });
    lines.push(transcript ? '[Nota de voz transcrita]: ' + transcript : '[Nota de voz sin transcripcion disponible]');
  }

  const otherFiles = attachmentList(message)
    .filter((attachment) => {
      const mime = (attachment.contentType ?? '').toLowerCase();
      const isImage = mime.startsWith('image/');
      const isVideo = isVideoAttachment(attachment) || isGifAttachment(attachment);
      const isAudio = !isVideo && (mime.startsWith('audio/') || AUDIO_EXTENSION.test(attachment.name ?? ''));
      if (isVideo && videoHandled.has(attachment.name ?? attachment.url)) return false;
      return !isImage && !isAudio;
    })
    .slice(0, 5)
    .map((attachment) => (attachment.name ?? 'archivo') + (attachment.contentType ? ' (' + attachment.contentType + ')' : ''));
  if (otherFiles.length > 0) lines.push('[Archivos adjuntos no legibles]: ' + otherFiles.join(', '));

  lines.push(...describeRichContent(message));

  if (lines.length === 0 && parts.length === 0) lines.push('[mensaje sin texto]');

  return { text: lines.join('\n'), parts, notes, hasImages: parts.length > 0 };
}

/**
 * Enriquece un mensaje una sola vez por id: imagenes para el modelo, audio
 * transcrito y texto de embeds/stickers/reenvios. El resultado se memoiza para
 * que el juez y el respondedor no dupliquen descargas ni transcripciones.
 */
export function enrichMessage(message: Message, deps: AttachmentDeps = {}): Promise<EnrichedMessage> {
  // El id solo no basta: en tests y reintentos puede repetirse con otro
  // contenido. La clave incluye texto y primer adjunto para no servir datos
  // de un mensaje distinto.
  const firstAttachment = message.attachments?.first?.()?.url ?? '';
  const key =
    message.id + ':' + sha256(message.content ?? '') + ':' + firstAttachment;
  const cached = cache.get(key);
  if (cached) return cached;
  const promise = enrichInner(message, deps).catch((error: unknown) => {
    notesFallback(error);
    return {
      text: message.content?.trim() || '[mensaje sin texto]',
      parts: [] as ChatContentPart[],
      notes: ['fallo al enriquecer adjuntos'],
      hasImages: false,
    };
  });
  cache.set(key, promise);
  if (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  void promise.finally(() => {
    const timer = setTimeout(() => cache.delete(key), 60_000);
    timer.unref?.();
  });
  return promise;
}

function notesFallback(_error: unknown): void {
  // el error se refleja en notes; no se propaga para no bloquear el turno
}

export interface QuotedImages {
  parts: ChatContentPart[];
  note?: string;
}

/** Imagenes del mensaje citado, para responder "que es esto?" con contexto. */
export async function collectQuotedImageParts(
  message: Message,
  deps: AttachmentDeps = {},
): Promise<QuotedImages> {
  if (!message.reference?.messageId) return { parts: [] };
  const referenced = await message.fetchReference().catch(() => null);
  if (!referenced) return { parts: [] };
  try {
    const result = await collectImageParts(referenced, { fetchImpl: deps.fetchImpl });
    const usedBytes = result.parts
      .filter((part) => part.type === 'image')
      .reduce((sum, part) => sum + base64Bytes(part.data), 0);
    const extra = await collectExtraVisualParts(referenced, {
      fetchImpl: deps.fetchImpl,
      ffmpeg: deps.ffmpeg,
      maxImages: Math.max(0, 4 - result.parts.length),
      maxTotalBytes: Math.max(0, MAX_TOTAL_IMAGE_BYTES - usedBytes),
    });
    const parts = limitParts([...result.parts, ...extra.parts], 4);
    if (parts.length === 0) return { parts: [] };
    return {
      parts,
      note: '[Tambien ves la imagen del mensaje citado (' + parts.length + ').]',
    };
  } catch {
    return { parts: [] };
  }
}

/**
 * Recupera imagenes de mensajes recientes del mismo canal. Sirve para turnos
 * como "pues eres tu" que llegan sin adjunto pero se refieren a una imagen
 * enviada segundos antes. Nunca lanza.
 */
export async function collectRecentImageParts(
  message: Message,
  deps: AttachmentDeps = {},
  options: { limit?: number; maxAgeMs?: number; maxImages?: number } = {},
): Promise<QuotedImages> {
  const channel = message.channel as unknown as {
    messages?: {
      fetch?: (options: { limit: number; before: string }) => Promise<{
        values: () => Iterable<Message>;
      }>;
    };
  };
  if (typeof channel.messages?.fetch !== 'function') return { parts: [] };
  const fetched = await channel.messages
    .fetch({ limit: Math.max(1, options.limit ?? 15), before: message.id })
    .catch(() => null);
  if (!fetched) return { parts: [] };

  const maxAgeMs = Math.max(0, options.maxAgeMs ?? 10 * 60_000);
  const maxImages = Math.max(1, options.maxImages ?? 2);
  const parts: ChatContentPart[] = [];
  for (const candidate of fetched.values()) {
    if (Date.now() - candidate.createdTimestamp > maxAgeMs) continue;
    if (candidate.author.id === message.client.user?.id) continue;
    const result = await collectImageParts(candidate, { fetchImpl: deps.fetchImpl });
    if (result.parts.length === 0) continue;
    parts.push(...result.parts.slice(0, Math.max(0, maxImages - parts.length)));
    if (parts.length >= maxImages) break;
  }
  if (parts.length === 0) return { parts: [] };
  return {
    parts,
    note: 'La imagen que se comenta es la que se envió hace un momento en este canal; la incluyo de nuevo para que la veas.',
  };
}

export function clearEnrichmentCache(): void {
  cache.clear();
}
