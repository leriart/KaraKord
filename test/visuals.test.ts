import { writeFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import {
  collectExtraVisualParts,
  type CollectExtraVisualPartsResult,
  type VisualMessageLike,
  type VisualRunner,
} from '../src/actions/visuals.js';
import { toDataUrl } from '../src/actions/vision.js';

// Los dobles de fetch usan hosts sinteticos; el resolver real no debe
// condicionar las pruebas. Cada caso SSRF inyecta su propio lookup.
vi.mock('node:dns/promises', () => ({
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
const CONVERTED_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x03, 0x04, 0x05]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x00, 0x3b]);

function pngResponse(bytes: Uint8Array = PNG_BYTES): Response {
  return new Response(bytes.buffer as ArrayBuffer, {
    status: 200,
    headers: { 'content-type': 'image/png' },
  });
}

function gifResponse(bytes: Uint8Array = GIF_BYTES): Response {
  return new Response(bytes.buffer as ArrayBuffer, {
    status: 200,
    headers: { 'content-type': 'image/gif' },
  });
}

function recorder(handler: (url: string) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  urls: string[];
} {
  const urls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    return handler(url);
  }) as typeof fetch;
  return { fetchImpl, urls };
}

function conversionRunner(): {
  runner: VisualRunner;
  calls: Array<{ command: string; args: string[] }>;
} {
  const calls: Array<{ command: string; args: string[] }> = [];
  const runner: VisualRunner = async (command, args) => {
    calls.push({ command, args: [...args] });
    const output = args[args.length - 1];
    if (output) await writeFile(output, CONVERTED_PNG);
    return {};
  };
  return { runner, calls };
}

function imagePart(result: CollectExtraVisualPartsResult, index = 0) {
  const part = result.parts[index];
  if (!part || part.type !== 'image') throw new Error(`falta la imagen ${index}`);
  return part;
}

function stickerMap(stickers: Array<{ id: string; name: string; format: number; url?: string }>) {
  return new Map(stickers.map((sticker) => [sticker.id, sticker]));
}

describe('collectExtraVisualParts: stickers', () => {
  it('descarga un sticker PNG y lo devuelve como data URL base64', async () => {
    const url = 'https://cdn.discordapp.com/stickers/111111111111111111.png';
    const { fetchImpl, urls } = recorder(() => pngResponse());
    const message: VisualMessageLike = {
      stickers: stickerMap([{ id: '111111111111111111', name: 'pato', format: 1, url }]),
    };

    const result = await collectExtraVisualParts(message, { fetchImpl });

    expect(result.notes).toEqual([]);
    expect(urls).toEqual([url]);
    const part = imagePart(result);
    expect(part.mimeType).toBe('image/png');
    expect(toDataUrl(part.mimeType, part.data)).toBe(
      `data:image/png;base64,${Buffer.from(PNG_BYTES).toString('base64')}`,
    );
  });

  it('construye la URL CDN desde stickerItems cuando no hay url directa', async () => {
    const { fetchImpl, urls } = recorder(() => pngResponse());
    const result = await collectExtraVisualParts(
      { stickerItems: new Map([['222222222222222222', { id: '222222222222222222', name: 'gato', format: 1 }]]) },
      { fetchImpl },
    );

    expect(urls).toEqual(['https://cdn.discordapp.com/stickers/222222222222222222.png']);
    expect(result.parts).toHaveLength(1);
  });

  it('omite stickers Lottie con una nota clara y sin descargar JSON', async () => {
    const { fetchImpl, urls } = recorder(() => pngResponse());
    const result = await collectExtraVisualParts(
      { stickerItems: new Map([['333333333333333333', { id: '333333333333333333', name: 'animado', format: 3 }]]) },
      { fetchImpl },
    );

    expect(result.parts).toEqual([]);
    expect(urls).toEqual([]);
    expect(result.notes.join(' ')).toContain('Lottie');
    expect(result.notes.join(' ')).toContain('animado');
  });
});

describe('collectExtraVisualParts: emojis personalizados', () => {
  it('descarga emoji estatico y convierte el GIF animado a PNG', async () => {
    const staticId = '123456789012345678';
    const animatedId = '987654321098765432';
    const { fetchImpl, urls } = recorder((url) =>
      url.includes('.gif') ? gifResponse() : pngResponse(),
    );
    const { runner, calls } = conversionRunner();

    const result = await collectExtraVisualParts(
      { content: `<:feliz:${staticId}> y <a:baile:${animatedId}>` },
      { fetchImpl, ffmpeg: 'ffmpeg-fake', runner },
    );

    expect(urls).toEqual([
      `https://cdn.discordapp.com/emojis/${staticId}.png?size=128&quality=lossless`,
      `https://cdn.discordapp.com/emojis/${animatedId}.gif?size=128&quality=lossless`,
    ]);
    expect(result.parts).toHaveLength(2);
    expect(imagePart(result, 0).mimeType).toBe('image/png');
    expect(imagePart(result, 0).data).toBe(Buffer.from(PNG_BYTES).toString('base64'));
    expect(imagePart(result, 1).mimeType).toBe('image/png');
    expect(imagePart(result, 1).data).toBe(Buffer.from(CONVERTED_PNG).toString('base64'));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('ffmpeg-fake');
  });
});

describe('collectExtraVisualParts: embeds y reenvios', () => {
  it('convierte el GIF de un embed de Tenor al primer frame PNG', async () => {
    const { fetchImpl, urls } = recorder(() => gifResponse());
    const { runner, calls } = conversionRunner();
    const result = await collectExtraVisualParts(
      { embeds: [{ image: { url: 'https://media.tenor.com/abc/tenor.gif' } }] },
      { fetchImpl, ffmpeg: 'ffmpeg', runner },
    );

    expect(urls).toEqual(['https://media.tenor.com/abc/tenor.gif']);
    expect(result.parts).toHaveLength(1);
    expect(imagePart(result).mimeType).toBe('image/png');
    expect(imagePart(result).data).toBe(Buffer.from(CONVERTED_PNG).toString('base64'));
    expect(calls).toHaveLength(1);
  });

  it('acepta un embed sin extension si responde con image/gif', async () => {
    const { fetchImpl, urls } = recorder(() => gifResponse());
    const { runner } = conversionRunner();
    const result = await collectExtraVisualParts(
      { embeds: [{ video: { url: 'https://media.tenor.com/abc/view' } }] },
      { fetchImpl, ffmpeg: 'ffmpeg', runner },
    );

    expect(urls).toEqual(['https://media.tenor.com/abc/view']);
    expect(imagePart(result).mimeType).toBe('image/png');
  });

  it('recolecta stickers, emojis y embeds de un mensaje reenviado', async () => {
    const emojiId = '555555555555555555';
    const { fetchImpl } = recorder((url) =>
      url.endsWith('.gif') ? gifResponse() : pngResponse(),
    );
    const { runner } = conversionRunner();
    const result = await collectExtraVisualParts(
      {
        messageSnapshots: new Map([
          [
            'snapshot-1',
            {
              content: `mira <:snap:${emojiId}>`,
              stickers: stickerMap([
                {
                  id: '444444444444444444',
                  name: 'reenviado',
                  format: 1,
                  url: 'https://cdn.discordapp.com/stickers/444444444444444444.png',
                },
              ]),
              embeds: [{ image: { url: 'https://media.tenor.com/abc/snapshot.gif' } }],
            },
          ],
        ]),
      },
      { fetchImpl, ffmpeg: 'ffmpeg', runner },
    );

    expect(result.parts).toHaveLength(3);
    expect(result.parts.map((part) => (part.type === 'image' ? part.mimeType : part.type))).toEqual([
      'image/png',
      'image/png',
      'image/png',
    ]);
    expect(result.notes).toEqual([]);
  });
});

describe('collectExtraVisualParts: presupuesto y deduplicacion', () => {
  it('procesa como maximo 4 imagenes extra', async () => {
    const content = Array.from(
      { length: 6 },
      (_value, index) => `<:e${index}:${(123456789012345678n + BigInt(index)).toString()}>`,
    ).join(' ');
    const { fetchImpl, urls } = recorder(() => pngResponse());

    const result = await collectExtraVisualParts({ content }, { fetchImpl });

    expect(result.parts).toHaveLength(4);
    expect(urls).toHaveLength(4);
    expect(result.notes.join(' ')).toContain('Solo se procesan 4');
  });

  it('deduplica emojis por id y embeds por URL sin descargar dos veces', async () => {
    const emojiId = '777777777777777777';
    const gifUrl = 'https://media.tenor.com/abc/repetido.gif';
    const { fetchImpl, urls } = recorder((url) =>
      url.endsWith('.gif') ? gifResponse() : pngResponse(),
    );
    const { runner } = conversionRunner();

    const result = await collectExtraVisualParts(
      {
        content: `<:uno:${emojiId}> <:dos:${emojiId}>`,
        embeds: [{ image: { url: gifUrl }, thumbnail: { url: gifUrl } }],
      },
      { fetchImpl, ffmpeg: 'ffmpeg', runner },
    );

    expect(urls).toHaveLength(2);
    expect(result.parts).toHaveLength(2);
  });

  it('respeta maxTotalBytes y anota el exceso de peso', async () => {
    const content = `<:aa:111111111111111111> <:bb:222222222222222222>`;
    const { fetchImpl, urls } = recorder(() => pngResponse());

    const result = await collectExtraVisualParts(
      { content },
      { fetchImpl, maxTotalBytes: PNG_BYTES.byteLength + 2 },
    );

    expect(urls).toHaveLength(2);
    expect(result.parts).toHaveLength(1);
    expect(result.notes.join(' ')).toContain('peso total');
  });
});

describe('collectExtraVisualParts: fallos sin excepciones', () => {
  it('anota HTTP, timeout y tamano excedido y continua con las demas', async () => {
    const big = new Uint8Array(PNG_BYTES.byteLength + 1);
    big.set(PNG_BYTES);
    big[PNG_BYTES.byteLength] = 0x09;
    const { fetchImpl } = recorder((url) => {
      if (url.includes('timeout')) throw new DOMException('tarde', 'TimeoutError');
      if (url.includes('404')) return new Response('no', { status: 404 });
      if (url.includes('grande')) return pngResponse(big);
      return pngResponse();
    });

    const result = await collectExtraVisualParts(
      {
        stickers: stickerMap([
          { id: '100000000000000001', name: 'timeout', format: 1, url: 'https://cdn.test/timeout.png' },
          { id: '100000000000000002', name: '404', format: 1, url: 'https://cdn.test/404.png' },
          { id: '100000000000000003', name: 'grande', format: 1, url: 'https://cdn.test/grande.png' },
          { id: '100000000000000004', name: 'ok', format: 1, url: 'https://cdn.test/ok.png' },
        ]),
      },
      { fetchImpl, maxBytes: PNG_BYTES.byteLength },
    );

    expect(result.parts).toHaveLength(1);
    const notes = result.notes.join(' ');
    expect(notes).toContain('timeout');
    expect(notes).toContain('HTTP 404');
    expect(notes).toContain('limite');
  });

  it('usa la imagen original si el runner de conversion falla', async () => {
    const { fetchImpl } = recorder(() => gifResponse());
    const failingRunner: VisualRunner = async () => {
      throw new Error('ffmpeg roto');
    };

    const result = await collectExtraVisualParts(
      { embeds: [{ image: { url: 'https://media.tenor.com/abc/falla.gif' } }] },
      { fetchImpl, ffmpeg: 'ffmpeg', runner: failingRunner },
    );

    expect(result.parts).toHaveLength(1);
    expect(imagePart(result).mimeType).toBe('image/gif');
    expect(imagePart(result).data).toBe(Buffer.from(GIF_BYTES).toString('base64'));
    expect(result.notes.join(' ')).toContain('no se pudo convertir');
  });

  it('ignora los adjuntos normales del mensaje', async () => {
    const { fetchImpl, urls } = recorder(() => pngResponse());
    const message = {
      attachments: new Map([
        ['a', { name: 'foto.png', contentType: 'image/png', url: 'https://cdn.test/foto.png' }],
      ]),
    } as unknown as VisualMessageLike;

    const result = await collectExtraVisualParts(message, { fetchImpl });

    expect(result.parts).toEqual([]);
    expect(urls).toEqual([]);
  });

  it('no descarga imágenes de embeds que apuntan a la red privada', async () => {
    const { fetchImpl, urls } = recorder(() => pngResponse());
    const result = await collectExtraVisualParts(
      {
        embeds: [
          { image: { url: 'http://127.0.0.1/privado.png' } },
          { image: { url: 'http://169.254.169.254/latest/meta-data.png' } },
        ],
      },
      { fetchImpl },
    );
    expect(result.parts).toEqual([]);
    expect(urls).toEqual([]);
  });
});

describe('collectExtraVisualParts: proteccion SSRF', () => {
  it('bloquea hosts que resuelven a la red privada antes de descargar', async () => {
    const { fetchImpl, urls } = recorder(() => pngResponse());
    const lookup = async () => [{ address: '10.0.0.5', family: 4 }];
    const result = await collectExtraVisualParts(
      { embeds: [{ image: { url: 'https://interno.example/foto.png' } }] },
      { fetchImpl, lookup },
    );

    expect(urls).toEqual([]);
    expect(result.parts).toEqual([]);
    expect(result.notes.join(' ')).toContain('resuelve');
  });

  it('no sigue redirecciones hacia metadata', async () => {
    const { fetchImpl, urls } = recorder((url) =>
      url.endsWith('/redirige.png')
        ? new Response(null, {
            status: 302,
            headers: { location: 'https://169.254.169.254/latest/meta-data/' },
          })
        : pngResponse(),
    );
    const result = await collectExtraVisualParts(
      { embeds: [{ image: { url: 'https://cdn.test/redirige.png' } }] },
      { fetchImpl },
    );

    expect(urls).toEqual(['https://cdn.test/redirige.png']);
    expect(result.parts).toEqual([]);
    expect(result.notes.join(' ')).toContain('no permitida');
  });

  it('sigue redirecciones publicas y descarga la imagen final', async () => {
    const { fetchImpl, urls } = recorder((url) =>
      url.endsWith('/viejo.png')
        ? new Response(null, {
            status: 301,
            headers: { location: 'https://cdn.test/nuevo.png' },
          })
        : pngResponse(),
    );
    const result = await collectExtraVisualParts(
      { embeds: [{ image: { url: 'https://cdn.test/viejo.png' } }] },
      { fetchImpl },
    );

    expect(urls).toEqual(['https://cdn.test/viejo.png', 'https://cdn.test/nuevo.png']);
    expect(result.parts).toHaveLength(1);
    expect(imagePart(result).mimeType).toBe('image/png');
  });

  it('ignora esquemas file/data, http y puertos no estandar', async () => {
    const { fetchImpl, urls } = recorder(() => pngResponse());
    const result = await collectExtraVisualParts(
      {
        embeds: [
          { image: { url: 'file:///etc/passwd' } },
          { image: { url: 'data:image/png;base64,AAAA' } },
          { image: { url: 'http://cdn.test/imagen.png' } },
          { image: { url: 'https://cdn.test:8443/imagen.png' } },
        ],
      },
      { fetchImpl },
    );

    expect(urls).toEqual([]);
    expect(result.parts).toEqual([]);
  });

  it('falla cerrado si el DNS del visual no resuelve', async () => {
    const { fetchImpl, urls } = recorder(() => pngResponse());
    const lookup = async () => {
      throw new Error('ENOTFOUND');
    };
    const result = await collectExtraVisualParts(
      { embeds: [{ image: { url: 'https://raro.example/foto.png' } }] },
      { fetchImpl, lookup },
    );

    expect(urls).toEqual([]);
    expect(result.parts).toEqual([]);
    expect(result.notes.join(' ')).toContain('resolver');
  });
});
