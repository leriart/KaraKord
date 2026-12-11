import { describe, expect, it, vi } from 'vitest';
import type { Message } from 'discord.js';
import {
  MAX_IMAGES,
  base64Bytes,
  collectImageParts,
  isSupportedImage,
  limitParts,
  normalizeMime,
  toDataUrl,
} from '../src/actions/vision.js';
import { toAnthropicContent } from '../src/brain/anthropic.js';
import {
  MAX_IMAGE_PARTS_PER_MESSAGE,
  OpenClawBrain,
  imageBytes,
  serializeMessageContent,
  serializeMessages,
} from '../src/brain/openclaw.js';
import type { ChatContentPart, ChatMessage } from '../src/brain/types.js';

// Hosts sinteticos para los dobles de fetch; los casos SSRF inyectan su lookup.
vi.mock('node:dns/promises', () => ({
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

interface FakeAttachment {
  name: string;
  contentType: string | null;
  size: number;
  url: string;
  proxyURL?: string;
}

function fakeMessage(attachments: FakeAttachment[]): Message {
  const map = new Map(attachments.map((attachment, index) => [String(index), attachment]));
  return { attachments: map } as unknown as Message;
}

function okResponse(bytes: Uint8Array, mime = 'image/png'): Response {
  return new Response(bytes.buffer as ArrayBuffer, { status: 200, headers: { 'content-type': mime } });
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

function imagePart(data: string, mimeType = 'image/png'): ChatContentPart {
  return { type: 'image', mimeType, data };
}

describe('isSupportedImage / normalizeMime', () => {
  it('acepta los mime permitidos, con parametros y mayusculas', () => {
    for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
      expect(isSupportedImage(mime)).toBe(true);
    }
    expect(isSupportedImage('IMAGE/PNG')).toBe(true);
    expect(isSupportedImage('image/jpeg; charset=binary')).toBe(true);
    expect(normalizeMime('IMAGE/PNG; q=1')).toBe('image/png');
  });

  it('rechaza no-imagenes, svg y valores vacios', () => {
    expect(isSupportedImage('image/svg+xml')).toBe(false);
    expect(isSupportedImage('application/pdf')).toBe(false);
    expect(isSupportedImage('text/plain')).toBe(false);
    expect(isSupportedImage('')).toBe(false);
    expect(isSupportedImage(null)).toBe(false);
    expect(isSupportedImage(undefined)).toBe(false);
  });
});

describe('toDataUrl / base64Bytes', () => {
  it('construye un data URL base64', () => {
    expect(toDataUrl('image/png', 'QUJD')).toBe('data:image/png;base64,QUJD');
  });

  it('estima bytes de base64 con y sin padding', () => {
    expect(base64Bytes('')).toBe(0);
    expect(base64Bytes('QUJD')).toBe(3);
    expect(base64Bytes('QUI=')).toBe(2);
    expect(base64Bytes('QQ==')).toBe(1);
    expect(base64Bytes('QUJD\nQUJD')).toBe(6);
  });
});

describe('limitParts', () => {
  it('conserva el texto y recorta las imagenes al maximo', () => {
    const parts = limitParts([{ type: 'text', text: 'hola' }, imagePart('a'), imagePart('b'), imagePart('c')], 2);
    expect(parts).toHaveLength(3);
    expect(parts[0]).toEqual({ type: 'text', text: 'hola' });
    expect(parts.filter((part) => part.type === 'image')).toHaveLength(2);
  });

  it('con maximo 0 elimina todas las imagenes', () => {
    expect(limitParts([imagePart('a')], 0)).toEqual([]);
  });
});

describe('collectImageParts', () => {
  it('descarga adjuntos de imagen y devuelve base64', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      return url.includes('b.jpg')
        ? okResponse(JPEG_BYTES, 'image/jpeg')
        : okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const message = fakeMessage([
      { name: 'a.png', contentType: 'image/png', size: PNG_BYTES.byteLength, url: 'https://cdn.test/a.png' },
      { name: 'b.jpg', contentType: 'image/jpeg; charset=binary', size: 3, url: 'https://cdn.test/b.jpg' },
    ]);
    const result = await collectImageParts(message, { fetchImpl });
    expect(result.notes).toEqual([]);
    expect(result.parts).toHaveLength(2);
    expect(result.parts[0]).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: Buffer.from(PNG_BYTES).toString('base64'),
    });
    expect(result.parts[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    expect(urls).toEqual(['https://cdn.test/a.png', 'https://cdn.test/b.jpg']);
  });

  it('ignora stickers, avatares y adjuntos que no son imagen', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const message = fakeMessage([
      { name: 'doc.pdf', contentType: 'application/pdf', size: 10, url: 'https://cdn.test/doc.pdf' },
      { name: 'anim.svg', contentType: 'image/svg+xml', size: 10, url: 'https://cdn.test/anim.svg' },
      { name: 'sin-tipo', contentType: null, size: 10, url: 'https://cdn.test/none' },
      { name: 'ok.png', contentType: 'image/png', size: PNG_BYTES.byteLength, url: 'https://cdn.test/ok.png' },
    ]);
    const result = await collectImageParts(message, { fetchImpl });
    // `sin-tipo` ya no se descarta por el content-type: se baja y se decide
    // por la firma real, así que también entra como imagen.
    expect(result.parts).toHaveLength(2);
    expect(result.notes.some((note) => note.includes('ignorado'))).toBe(true);
    expect(calls).toBe(2);
  });

  it('prueba el proxy de Discord si la URL principal expira', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('cdn.test')) throw new DOMException('boom', 'TimeoutError');
      return okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const message = fakeMessage([
      {
        name: 'proxy.png',
        contentType: 'image/png',
        size: PNG_BYTES.byteLength,
        url: 'https://cdn.test/proxy.png',
        proxyURL: 'https://media.test/proxy.png',
      },
    ]);
    const result = await collectImageParts(message, { fetchImpl, timeoutMs: 1_000 });
    expect(result.parts).toHaveLength(1);
    expect(result.notes).toEqual([]);
    expect(urls[0]).toContain('cdn.test');
    expect(urls[1]).toContain('media.test');
  });

  it('acepta una imagen aunque el content-type no sea de imagen', async () => {
    const fetchImpl = (async () =>
      new Response(PNG_BYTES.buffer as ArrayBuffer, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      })) as unknown as typeof fetch;
    const message = fakeMessage([
      { name: 'rara', contentType: null, size: PNG_BYTES.byteLength, url: 'https://cdn.test/rara' },
    ]);
    const result = await collectImageParts(message, { fetchImpl });
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
  });

  it('omite imagenes declaradas demasiado grandes sin descargarlas', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const message = fakeMessage([
      { name: 'grande.png', contentType: 'image/png', size: 9 * 1024 * 1024, url: 'https://cdn.test/big.png' },
      { name: 'ok.png', contentType: 'image/png', size: PNG_BYTES.byteLength, url: 'https://cdn.test/ok.png' },
    ]);
    const result = await collectImageParts(message, { fetchImpl });
    expect(result.parts).toHaveLength(1);
    expect(calls).toBe(1);
    expect(result.notes.join(' ')).toContain('limite');
  });

  it('reintenta una vez si la descarga expira y conserva la imagen', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) throw new DOMException('boom', 'TimeoutError');
      return okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const message = fakeMessage([
      { name: 'lenta.png', contentType: 'image/png', size: PNG_BYTES.byteLength, url: 'https://cdn.test/lenta.png' },
    ]);
    const result = await collectImageParts(message, { fetchImpl });
    expect(result.parts).toHaveLength(1);
    expect(result.notes).toEqual([]);
    expect(calls).toBe(2);
  });

  it('anota fallos de red, HTTP y tipo de respuesta invalido y continua', async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('timeout')) throw new DOMException('boom', 'TimeoutError');
      if (url.includes('404')) return new Response('nope', { status: 404 });
      if (url.includes('html')) return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
      return okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const message = fakeMessage([
      { name: 'timeout.png', contentType: 'image/png', size: 10, url: 'https://cdn.test/timeout' },
      { name: '404.png', contentType: 'image/png', size: 10, url: 'https://cdn.test/404' },
      { name: 'html.png', contentType: 'image/png', size: 10, url: 'https://cdn.test/html' },
      { name: 'ok.png', contentType: 'image/png', size: PNG_BYTES.byteLength, url: 'https://cdn.test/ok' },
    ]);
    const result = await collectImageParts(message, { fetchImpl });
    expect(result.parts).toHaveLength(1);
    expect(result.notes).toHaveLength(3);
    expect(result.notes.join(' ')).toContain('timeout');
    expect(result.notes.join(' ')).toContain('HTTP 404');
    expect(result.notes.join(' ')).toContain('no soportado');
  });

  it('procesa como maximo 4 imagenes', async () => {
    const fetchImpl = (async () => okResponse(PNG_BYTES)) as unknown as typeof fetch;
    const message = fakeMessage(
      Array.from({ length: 6 }, (_value, index) => ({
        name: `img-${index}.png`,
        contentType: 'image/png',
        size: PNG_BYTES.byteLength,
        url: `https://cdn.test/img-${index}.png`,
      })),
    );
    const result = await collectImageParts(message, { fetchImpl });
    expect(result.parts).toHaveLength(MAX_IMAGES);
    expect(result.notes.join(' ')).toContain('Solo se procesan');
  });

  it('respeta maxImages y maxBytes inyectados', async () => {
    const fetchImpl = (async () => okResponse(PNG_BYTES)) as unknown as typeof fetch;
    const message = fakeMessage([
      { name: 'a.png', contentType: 'image/png', size: 4, url: 'https://cdn.test/a.png' },
      { name: 'b.png', contentType: 'image/png', size: 4, url: 'https://cdn.test/b.png' },
    ]);
    const limited = await collectImageParts(message, { fetchImpl, maxImages: 1 });
    expect(limited.parts).toHaveLength(1);
    const zero = await collectImageParts(message, { fetchImpl, maxImages: 0 });
    expect(zero.parts).toHaveLength(0);
    const tiny = await collectImageParts(message, { fetchImpl, maxBytes: 4 });
    expect(tiny.parts).toHaveLength(0);
  });
});

describe('serializacion OpenAI', () => {
  it('sin parts conserva exactamente el content string', () => {
    const message: ChatMessage = { role: 'user', content: 'solo texto' };
    expect(serializeMessageContent(message)).toBe('solo texto');
    expect(serializeMessages([message])).toEqual([{ role: 'user', content: 'solo texto' }]);
  });

  it('con imagen produce array OpenAI con data URL', () => {
    const content = serializeMessageContent({
      role: 'user',
      content: 'mira esto',
      parts: [imagePart('QUJD')],
    });
    expect(content).toEqual([
      { type: 'text', text: 'mira esto' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
    ]);
  });

  it('mezcla partes de texto extra y descarta mime no soportado', () => {
    const content = serializeMessageContent({
      role: 'user',
      content: 'base',
      parts: [{ type: 'text', text: 'extra' }, imagePart('QUJD', 'image/svg+xml'), imagePart('QUJD')],
    });
    expect(content).toEqual([
      { type: 'text', text: 'base\nextra' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
    ]);
  });

  it('recorta a MAX_IMAGE_PARTS_PER_MESSAGE imagenes', () => {
    const parts = Array.from({ length: 6 }, (_value, index) => imagePart(`QUJD${index}`));
    const content = serializeMessageContent({ role: 'user', content: 'varias', parts });
    expect(Array.isArray(content)).toBe(true);
    expect(content as unknown[]).toHaveLength(1 + MAX_IMAGE_PARTS_PER_MESSAGE);
  });

  it('imageBytes detecta el limite de 8 MB', () => {
    expect(imageBytes('QUJD')).toBe(3);
    const big = 'A'.repeat(Math.ceil((8 * 1024 * 1024 * 4) / 3) + 8);
    const content = serializeMessageContent({ role: 'user', content: 'x', parts: [imagePart(big)] });
    expect(content).toBe('x');
  });
});

describe('payload del cerebro', () => {
  function brainWith(fetchImpl: typeof fetch): OpenClawBrain {
    return new OpenClawBrain({
      baseUrl: 'https://api.deepseek.com',
      token: 'test-token',
      agentId: 'karakord',
      model: 'deepseek-flash',
      maxRetries: 0,
      fetchImpl,
    });
  }

  function captureBodies(bodies: Array<Record<string, unknown>>): typeof fetch {
    return (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'ok' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
  }

  const messages: ChatMessage[] = [
    { role: 'user', content: 'mira esto', parts: [imagePart('QUJD')] },
  ];

  it('envia content multimodal en chat()', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    await brainWith(captureBodies(bodies)).chat({ sessionKey: 'karakord:test', messages });
    const sent = bodies[0]?.messages as Array<{ content: unknown }>;
    expect(sent[0]?.content).toEqual([
      { type: 'text', text: 'mira esto' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
    ]);
  });

  it('envia content multimodal tambien en stream()', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const reply = await brainWith(captureBodies(bodies)).stream(
      { sessionKey: 'karakord:test', messages },
      () => undefined,
    );
    expect(reply.text).toBe('ok');
    const sent = bodies[0]?.messages as Array<{ content: unknown }>;
    expect(Array.isArray(sent[0]?.content)).toBe(true);
    expect(bodies[0]?.stream).toBe(true);
  });
});

describe('serializacion Anthropic', () => {
  it('convierte imagenes a bloques base64', () => {
    const content = toAnthropicContent({
      role: 'user',
      content: 'mira',
      parts: [imagePart('QUJD'), imagePart('QUJD', 'image/svg+xml')],
    });
    expect(content).toEqual([
      { type: 'text', text: 'mira' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
    ]);
  });

  it('mantiene string cuando solo hay texto', () => {
    expect(toAnthropicContent({ role: 'user', content: 'hola' })).toBe('hola');
  });
});

describe('collectImageParts: proteccion SSRF', () => {
  it('no descarga adjuntos con IP literal privada, metadata ni esquemas locales', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const message = fakeMessage([
      { name: 'loop.png', contentType: 'image/png', size: 10, url: 'https://127.0.0.1/privado.png' },
      { name: 'meta.png', contentType: 'image/png', size: 10, url: 'https://169.254.169.254/latest/meta-data.png' },
      { name: 'file.png', contentType: 'image/png', size: 10, url: 'file:///etc/passwd' },
      { name: 'data.png', contentType: 'image/png', size: 10, url: 'data:image/png;base64,AAAA' },
      { name: 'http.png', contentType: 'image/png', size: 10, url: 'http://cdn.test/a.png' },
      { name: 'puerto.png', contentType: 'image/png', size: 10, url: 'https://cdn.test:8080/a.png' },
    ]);
    const result = await collectImageParts(message, { fetchImpl });

    expect(calls).toBe(0);
    expect(result.parts).toEqual([]);
  });

  it('bloquea hosts que resuelven a una IP privada', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const lookup = async () => [{ address: '192.168.1.20', family: 4 }];
    const message = fakeMessage([
      { name: 'interno.png', contentType: 'image/png', size: 10, url: 'https://interno.example/foto.png' },
    ]);
    const result = await collectImageParts(message, { fetchImpl, lookup });

    expect(calls).toBe(0);
    expect(result.parts).toEqual([]);
    expect(result.notes.join(' ')).toContain('resuelve');
  });

  it('no sigue redirecciones hacia metadata y solo pide el primer salto', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(null, {
        status: 302,
        headers: { location: 'https://169.254.169.254/latest/meta-data/' },
      });
    }) as unknown as typeof fetch;
    const message = fakeMessage([
      { name: 'redirige.png', contentType: 'image/png', size: 10, url: 'https://cdn.test/redirige.png' },
    ]);
    const result = await collectImageParts(message, { fetchImpl });

    expect(urls).toEqual(['https://cdn.test/redirige.png']);
    expect(result.parts).toEqual([]);
    expect(result.notes.join(' ')).toContain('no permitida');
  });

  it('sigue redirecciones publicas y descarga la imagen final', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/viejo.png')) {
        return new Response(null, {
          status: 301,
          headers: { location: 'https://cdn.test/nuevo.png' },
        });
      }
      return okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const message = fakeMessage([
      { name: 'viejo.png', contentType: 'image/png', size: 10, url: 'https://cdn.test/viejo.png' },
    ]);
    const result = await collectImageParts(message, { fetchImpl });

    expect(urls).toEqual(['https://cdn.test/viejo.png', 'https://cdn.test/nuevo.png']);
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
  });

  it('falla cerrado si el DNS no resuelve el adjunto', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return okResponse(PNG_BYTES);
    }) as unknown as typeof fetch;
    const lookup = async () => {
      throw new Error('ENOTFOUND');
    };
    const message = fakeMessage([
      { name: 'raro.png', contentType: 'image/png', size: 10, url: 'https://raro.example/a.png' },
    ]);
    const result = await collectImageParts(message, { fetchImpl, lookup });

    expect(calls).toBe(0);
    expect(result.parts).toEqual([]);
    expect(result.notes.join(' ')).toContain('resolver');
  });
});
