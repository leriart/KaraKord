import { describe, expect, it } from 'vitest';
import { recentAttachmentUrls } from '../src/agent/service.js';

/** Canal falso: devuelve los mensajes que le digamos, como hace discord.js. */
function channel(messages: Array<{ author: { id: string; bot?: boolean }; files: Array<{ url: string; contentType?: string }> }>) {
  return {
    messages: {
      fetch: async () => ({
        values: () =>
          messages.map((m) => ({
            author: m.author,
            attachments: {
              values: () => m.files.map((f) => ({ url: f.url, contentType: f.contentType ?? 'image/png' })),
            },
          })),
      }),
    },
  } as never;
}

describe('referencias desde el historial del canal', () => {
  it('toma la última imagen que mandó la persona', async () => {
    const ch = channel([
      { author: { id: 'u1' }, files: [{ url: 'https://cdn/a.png', contentType: 'image/png' }] },
      { author: { id: 'u1' }, files: [{ url: 'https://cdn/b.jpg', contentType: 'image/jpeg' }] },
    ]);
    const urls = await recentAttachmentUrls(ch, 'u1', 10);
    expect(urls).toEqual(['https://cdn/a.png', 'https://cdn/b.jpg']);
  });

  it('ignora adjuntos del bot y de otras personas', async () => {
    const ch = channel([
      { author: { id: 'bot', bot: true }, files: [{ url: 'https://cdn/bot.png' }] },
      { author: { id: 'u2' }, files: [{ url: 'https://cdn/otro.png' }] },
      { author: { id: 'u1' }, files: [{ url: 'https://cdn/mio.png' }] },
    ]);
    expect(await recentAttachmentUrls(ch, 'u1', 10)).toEqual(['https://cdn/mio.png']);
  });

  it('descarta lo que no es imagen', async () => {
    const ch = channel([
      { author: { id: 'u1' }, files: [{ url: 'https://cdn/doc.pdf', contentType: 'application/pdf' }] },
      { author: { id: 'u1' }, files: [{ url: 'https://cdn/foto.webp', contentType: 'image/webp' }] },
    ]);
    expect(await recentAttachmentUrls(ch, 'u1', 10)).toEqual(['https://cdn/foto.webp']);
  });

  it('sin canal o sin usuario no revienta', async () => {
    expect(await recentAttachmentUrls(null, 'u1', 10)).toEqual([]);
    expect(await recentAttachmentUrls(channel([]), undefined, 10)).toEqual([]);
  });
});
