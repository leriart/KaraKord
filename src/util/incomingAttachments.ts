import type { MessageAttachment } from '../memory/store.js';

interface AttachmentLike {
  url: string;
  name?: string | null;
  contentType?: string | null;
}
interface StickerLike {
  url?: string;
  name?: string;
}
interface EmbedLike {
  image?: { url?: string } | null;
  thumbnail?: { url?: string } | null;
  video?: { url?: string } | null;
  url?: string | null;
}
export interface IncomingMessageLike {
  attachments?: { values?: () => Iterable<AttachmentLike> } | null;
  stickers?: { values?: () => Iterable<StickerLike> } | null;
  embeds?: EmbedLike[] | null;
}

function kindOf(file: AttachmentLike): MessageAttachment['kind'] {
  const mime = (file.contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const name = (file.name ?? file.url.split('?')[0] ?? '').toLowerCase();
  if (mime === 'image/gif' || name.endsWith('.gif')) return 'gif';
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|avif)$/.test(name)) return 'image';
  if (mime.startsWith('video/') || /\.(mp4|mov|webm|mkv|m4v)$/.test(name)) return 'video';
  if (mime.startsWith('audio/') || /\.(ogg|mp3|wav|m4a|opus|flac)$/.test(name)) return 'audio';
  return 'file';
}

/**
 * Adjuntos de un mensaje entrante tal como se verían en Discord: archivos,
 * stickers y las imágenes o vídeos de los embeds (GIFs de Tenor, TikToks, etc.).
 * Sin esto el panel solo veía el texto de lo que le mandan al bot.
 */
export function incomingAttachments(message: IncomingMessageLike): MessageAttachment[] {
  const out: MessageAttachment[] = [];
  const seen = new Set<string>();
  const push = (item: MessageAttachment): void => {
    if (!item.url || seen.has(item.url) || out.length >= 8) return;
    seen.add(item.url);
    out.push(item);
  };
  try {
    const files = message.attachments?.values ? [...message.attachments.values()] : [];
    for (const file of files) {
      push({
        kind: kindOf(file),
        url: file.url,
        ...(file.name ? { name: file.name } : {}),
        ...(file.contentType ? { mime: file.contentType.split(';')[0]?.trim() ?? file.contentType } : {}),
      });
    }
    const stickers = message.stickers?.values ? [...message.stickers.values()] : [];
    for (const sticker of stickers) {
      if (sticker.url) push({ kind: 'sticker', url: sticker.url, ...(sticker.name ? { name: sticker.name } : {}) });
    }
    for (const embed of message.embeds ?? []) {
      const video = embed.video?.url;
      if (video) push({ kind: 'video', url: video, name: 'video' });
      const image = embed.image?.url ?? embed.thumbnail?.url;
      if (image) push({ kind: /\.gif(\?|$)/i.test(image) ? 'gif' : 'image', url: image, name: 'embed' });
    }
  } catch {
    // un adjunto raro no debe impedir guardar el mensaje
  }
  return out;
}
