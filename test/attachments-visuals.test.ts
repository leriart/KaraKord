import { describe, expect, it } from 'vitest';
import type { Message } from 'discord.js';
import { collectRecentImageParts, enrichMessage } from '../src/actions/attachments.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function response(): Response {
  return new Response(PNG.buffer as ArrayBuffer, {
    status: 200,
    headers: { 'content-type': 'image/png' },
  });
}

describe('enriquecimiento visual de mensajes', () => {
  it('convierte un emoji personalizado en una imagen que el modelo puede ver', async () => {
    const message = {
      id: 'visual-1',
      content: 'mira <:pog:123456789012345678>',
      attachments: new Map(),
      embeds: [],
      stickers: new Map(),
      stickerItems: new Map(),
      messageSnapshots: new Map(),
    } as unknown as Message;
    const fetchImpl = (async () => response()) as unknown as typeof fetch;
    const result = await enrichMessage(message, { fetchImpl });
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(result.text).toContain('adjunto');
  });

  it('recupera la imagen reciente cuando el turno no trae adjunto', async () => {
    const older = {
      id: 'older-image',
      createdTimestamp: Date.now() - 2_000,
      author: { id: 'user-1' },
      attachments: new Map([
        [
          'attachment-1',
          {
            name: 'image.png',
            contentType: 'image/png',
            size: PNG.length,
            url: 'https://cdn.test/image.png',
          },
        ],
      ]),
    } as unknown as Message;
    const current = {
      id: 'current-message',
      createdTimestamp: Date.now(),
      author: { id: 'user-1' },
      client: { user: { id: 'bot-1' } },
      channel: {
        messages: {
          fetch: async () => ({ values: () => [older].values() }),
        },
      },
    } as unknown as Message;
    const fetchImpl = (async () => response()) as unknown as typeof fetch;
    const result = await collectRecentImageParts(current, { fetchImpl });
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(result.note).toContain('imagen');
  });

  it('lee el primer frame de un sticker GIF si ffmpeg está disponible', async () => {
    const message = {
      id: 'visual-2',
      content: '',
      attachments: new Map(),
      embeds: [],
      stickers: new Map([
        ['1', { id: '1', name: 'party', format: 4, url: 'https://cdn.test/party.gif' }],
      ]),
      stickerItems: new Map(),
      messageSnapshots: new Map(),
    } as unknown as Message;
    const fetchImpl = (async () =>
      new Response(new Uint8Array([0x47, 0x49, 0x46, 0x38]).buffer as ArrayBuffer, {
        status: 200,
        headers: { 'content-type': 'image/gif' },
      })) as unknown as typeof fetch;
    const result = await enrichMessage(message, { fetchImpl });
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]).toMatchObject({ type: 'image', mimeType: 'image/gif' });
  });
});
