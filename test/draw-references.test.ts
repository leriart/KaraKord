import { describe, expect, it, vi } from 'vitest';
import type { Message } from 'discord.js';
import { collectDrawReferenceParts } from '../src/handlers/messageCreate.js';

// Host sintético para `fetchPublicResource`; el fetch real está doblado.
vi.mock('node:dns/promises', () => ({
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_B64 = Buffer.from(PNG_BYTES).toString('base64');
const OTHER_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

interface FakeAttachment {
  name: string;
  contentType: string | null;
  size: number;
  url: string;
  proxyURL?: string;
}

function attachment(name = 'foto.png'): FakeAttachment {
  return {
    name,
    contentType: 'image/png',
    size: PNG_BYTES.byteLength,
    url: `https://cdn.test/${name}`,
    proxyURL: `https://media.test/${name}`,
  };
}

function fakeMessage(options: {
  id: string;
  channel: unknown;
  authorId?: string;
  bot?: boolean;
  attachments?: FakeAttachment[];
  reference?: { messageId: string } | null;
}): Message {
  const attachments = new Map(
    (options.attachments ?? []).map((file, index) => [String(index), file]),
  );
  return {
    id: options.id,
    author: { id: options.authorId ?? 'u1', bot: options.bot === true },
    attachments,
    reference: options.reference ?? null,
    channel: options.channel,
  } as unknown as Message;
}

function fakeChannel(messages: Message[] = []) {
  return {
    messages: {
      fetch: async (arg: unknown) => {
        if (typeof arg === 'string') {
          const found = messages.find((message) => message.id === arg);
          if (!found) throw new Error('sin mensaje');
          return found;
        }
        return { values: () => messages };
      },
    },
  };
}

function okResponse(bytes: Uint8Array): Response {
  return new Response(bytes.buffer as ArrayBuffer, {
    status: 200,
    headers: { 'content-type': 'image/png' },
  });
}

const deps = { fetchImpl: (async () => okResponse(PNG_BYTES)) as unknown as typeof fetch };

describe('referencias de un pedido de dibujo', () => {
  it('usa la imagen adjunta al mensaje actual', async () => {
    const channel = fakeChannel();
    const message = fakeMessage({ id: 'm1', channel, attachments: [attachment()] });
    const parts = await collectDrawReferenceParts(message, deps);
    expect(parts).toEqual([{ mime: 'image/png', base64: PNG_B64 }]);
  });

  it('si el mensaje cita otro con imagen, la usa como referencia', async () => {
    const quoted = fakeMessage({ id: 'm0', channel: null, attachments: [attachment('citada.jpg')] });
    const channel = fakeChannel([quoted]);
    const message = fakeMessage({
      id: 'm1',
      channel,
      reference: { messageId: 'm0' },
    });
    const parts = await collectDrawReferenceParts(message, deps);
    expect(parts).toHaveLength(1);
    expect(parts[0]?.mime).toBe('image/png');
  });

  it('sin adjuntos, toma la última imagen que mandó la persona al canal', async () => {
    const recent = fakeMessage({
      id: 'm0',
      channel: null,
      authorId: 'u1',
      attachments: [attachment('anterior.png')],
    });
    const fromBot = fakeMessage({
      id: 'm2',
      channel: null,
      authorId: 'bot',
      bot: true,
      attachments: [attachment('bot.png')],
    });
    const channel = fakeChannel([fromBot, recent]);
    const message = fakeMessage({ id: 'm1', channel });
    const parts = await collectDrawReferenceParts(message, deps);
    expect(parts).toHaveLength(1);
    expect(parts[0]?.base64).toBe(PNG_B64);
  });

  it('puede desactivar el historial para un pedido explícito', async () => {
    const recent = fakeMessage({
      id: 'm0',
      channel: null,
      authorId: 'u1',
      attachments: [attachment('anterior.png')],
    });
    const channel = fakeChannel([recent]);
    const message = fakeMessage({ id: 'm1', channel });
    const parts = await collectDrawReferenceParts(message, deps, { recentFallback: false });
    expect(parts).toEqual([]);
  });

  it('ignora imágenes de otras personas en el historial', async () => {
    const other = fakeMessage({
      id: 'm0',
      channel: null,
      authorId: 'u2',
      attachments: [attachment('ajena.png')],
    });
    const channel = fakeChannel([other]);
    const message = fakeMessage({ id: 'm1', channel });
    const parts = await collectDrawReferenceParts(message, deps);
    expect(parts).toEqual([]);
  });

  it('no repite la misma imagen si llega por dos fuentes', async () => {
    const quoted = fakeMessage({ id: 'm0', channel: null, attachments: [attachment()] });
    const channel = fakeChannel([quoted]);
    const message = fakeMessage({
      id: 'm1',
      channel,
      attachments: [attachment()],
      reference: { messageId: 'm0' },
    });
    const parts = await collectDrawReferenceParts(message, deps);
    expect(parts).toHaveLength(1);
  });

  it('si una fuente no se puede leer, sigue con la otra sin lanzar', async () => {
    const quoted = fakeMessage({ id: 'm0', channel: null, attachments: [attachment()] });
    const channel = fakeChannel([quoted]);
    const message = fakeMessage({
      id: 'm1',
      channel,
      reference: { messageId: 'm0' },
      attachments: [
        { ...attachment('rota.png'), url: 'https://cdn.test/rota.png', proxyURL: undefined },
      ],
    });
    const fetchImpl = (async (input: RequestInfo | URL) => {
      if (String(input).includes('rota.png')) {
        return new Response(null, { status: 404 });
      }
      return okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const parts = await collectDrawReferenceParts(message, { fetchImpl });
    expect(parts).toHaveLength(1);
    expect(parts[0]?.base64).toBe(PNG_B64);
  });

  it('convierte una imagen jpeg sin content-type en parte válida', async () => {
    const channel = fakeChannel();
    const message = fakeMessage({
      id: 'm1',
      channel,
      attachments: [
        { name: 'rara', contentType: null, size: OTHER_BYTES.byteLength, url: 'https://cdn.test/rara' },
      ],
    });
    const fetchImpl = (async () =>
      new Response(OTHER_BYTES.buffer as ArrayBuffer, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      })) as unknown as typeof fetch;
    const parts = await collectDrawReferenceParts(message, { fetchImpl });
    expect(parts).toEqual([
      { mime: 'image/jpeg', base64: Buffer.from(OTHER_BYTES).toString('base64') },
    ]);
  });
});
