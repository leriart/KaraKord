import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ImageProviderError,
  buildReplicateInput,
  generateCloudImage,
  imageApiStyleFor,
  imageStyleAcceptsReferences,
  type CloudImageTarget,
  type ReplicateInputSchema,
} from '../src/actions/imageProviders.js';
import { ImageGenerationService } from '../src/actions/imageGeneration.js';
import type { ImageConfig } from '../src/config.js';
import type { Logger } from '../src/logger.js';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
]);
const PNG_B64 = PNG_BYTES.toString('base64');
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`;

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'karakord-images-'));
  tempDirs.push(dir);
  return dir;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function captureFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { calls: Array<{ url: string; init?: RequestInit }>; fetchImpl: typeof fetch } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, ...(init ? { init } : {}) });
    return handler(url, init);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>;
}

function silentLogger(): Logger {
  const noop = (): void => undefined;
  return {
    trace: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => silentLogger(),
  } as unknown as Logger;
}

function imageConfig(overrides: Partial<ImageConfig> = {}): ImageConfig {
  return {
    enabled: false,
    apiUrl: 'https://classic.example/v1/chat/completions',
    model: 'classic-model',
    fallbackModels: [],
    styleReferences: [],
    outputDir: '/tmp/no-usado',
    maxCorrections: 3,
    timeoutMs: 1_000,
    localEnabled: false,
    localConcurrency: 1,
    visionPrompts: false,
    ...overrides,
  } as unknown as ImageConfig;
}

const openAiTarget: CloudImageTarget = {
  providerId: 'openai',
  baseUrl: 'https://api.example/v1',
  apiKey: 'sk-secret',
  model: 'gpt-image-1',
};

describe('imageApiStyleFor', () => {
  it('asigna chat a OpenRouter y native/propietario a Google', () => {
    expect(imageApiStyleFor('openai', 'gpt-image-1')).toBe('openai-images');
    expect(imageApiStyleFor('xai', 'grok-2-image')).toBe('openai-images');
    expect(imageApiStyleFor('together', 'flux-schnell')).toBe('openai-images');
    expect(imageApiStyleFor('google', 'gemini-2.5-flash-image')).toBe('gemini');
    expect(imageApiStyleFor('OpenRouter', 'google/gemini-2.5-flash-image')).toBe(
      'openrouter-chat',
    );
  });

  it('solo admite referencias donde la API real las acepta', () => {
    expect(imageStyleAcceptsReferences('openai-images', 'gpt-image-1')).toBe(false);
    expect(imageStyleAcceptsReferences('gemini', 'gemini-2.5-flash-image')).toBe(true);
    expect(imageStyleAcceptsReferences('gemini', 'models/imagen-4.0-generate-001')).toBe(false);
    expect(imageStyleAcceptsReferences('openrouter-chat')).toBe(true);
  });
});

describe('generateCloudImage · openai-images', () => {
  it('arma /images/generations y decodifica data[0].b64_json', async () => {
    const { calls, fetchImpl } = captureFetch(() => jsonResponse({ data: [{ b64_json: PNG_B64 }] }));

    const result = await generateCloudImage(openAiTarget, {
      prompt: 'un gato',
      size: '1024x1024',
      fetchImpl,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://api.example/v1/images/generations');
    expect(calls[0]?.url).not.toContain('sk-secret');
    expect(headersOf(calls[0]?.init).authorization).toBe('Bearer sk-secret');
    expect(bodyOf(calls[0]?.init)).toEqual({
      model: 'gpt-image-1',
      prompt: 'un gato',
      n: 1,
      size: '1024x1024',
    });
    expect(result.model).toBe('gpt-image-1');
    expect(result.mime).toBe('image/png');
    expect(result.data.equals(PNG_BYTES)).toBe(true);
  });

  it('acepta data[0].url cuando es una data URL', async () => {
    const { fetchImpl } = captureFetch(() => jsonResponse({ data: [{ url: PNG_DATA_URL }] }));
    const result = await generateCloudImage(openAiTarget, { prompt: 'x', fetchImpl });
    expect(result.mime).toBe('image/png');
    expect(result.data.equals(PNG_BYTES)).toBe(true);
  });
});

describe('generateCloudImage · gemini', () => {
  it('usa generateContent nativo con clave en cabecera e inlineData', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      jsonResponse({
        candidates: [
          {
            content: {
              parts: [{ text: 'aquí está' }, { inlineData: { mimeType: 'image/png', data: PNG_B64 } }],
            },
          },
        ],
      }),
    );

    const result = await generateCloudImage(
      {
        providerId: 'google',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: 'g-key',
        model: 'gemini-2.5-flash-image',
      },
      {
        prompt: 'un paisaje',
        references: [{ mime: 'image/jpeg', base64: 'Zm9v' }],
        fetchImpl,
      },
    );

    expect(calls[0]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent',
    );
    const headers = headersOf(calls[0]?.init);
    expect(headers['x-goog-api-key']).toBe('g-key');
    expect(headers.authorization).toBeUndefined();
    expect(calls[0]?.url).not.toContain('g-key');

    const body = bodyOf(calls[0]?.init);
    expect(body.generationConfig).toEqual({ responseModalities: ['TEXT', 'IMAGE'] });
    expect(body.contents).toEqual([
      {
        role: 'user',
        parts: [
          { text: 'un paisaje' },
          { inlineData: { mimeType: 'image/jpeg', data: 'Zm9v' } },
        ],
      },
    ]);
    expect(result.mime).toBe('image/png');
  });

  it('usa :predict para modelos Imagen', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      jsonResponse({ predictions: [{ bytesBase64Encoded: PNG_B64, mimeType: 'image/png' }] }),
    );

    const result = await generateCloudImage(
      {
        providerId: 'google',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'g-key',
        model: 'imagen-4.0-generate-001',
      },
      { prompt: 'una casa', fetchImpl },
    );

    expect(calls[0]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict',
    );
    expect(bodyOf(calls[0]?.init)).toEqual({
      instances: [{ prompt: 'una casa' }],
      parameters: { sampleCount: 1 },
    });
    expect(result.mime).toBe('image/png');
  });
});

describe('generateCloudImage · openrouter-chat', () => {
  const target: CloudImageTarget = {
    providerId: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: 'or-key',
    model: 'google/gemini-2.5-flash-image',
  };

  it('pide modalities image+text y lee message.images', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      jsonResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'listo',
              images: [{ type: 'image_url', image_url: { url: PNG_DATA_URL } }],
            },
          },
        ],
      }),
    );

    const result = await generateCloudImage(target, { prompt: 'un sol', fetchImpl });

    expect(calls[0]?.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(headersOf(calls[0]?.init).authorization).toBe('Bearer or-key');
    expect(bodyOf(calls[0]?.init)).toMatchObject({
      model: target.model,
      modalities: ['image', 'text'],
      messages: [{ role: 'user', content: 'un sol' }],
    });
    expect(result.mime).toBe('image/png');
    expect(result.data.equals(PNG_BYTES)).toBe(true);
  });

  it('incluye las referencias como image_url', async () => {
    const { calls, fetchImpl } = captureFetch(() =>
      jsonResponse({
        choices: [{ message: { images: [{ image_url: { url: PNG_DATA_URL } }] } }],
      }),
    );

    await generateCloudImage(target, {
      prompt: 'mezcla',
      references: [{ mime: 'image/png', base64: 'Zm9v' }],
      fetchImpl,
    });

    expect(bodyOf(calls[0]?.init).messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'mezcla' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,Zm9v' } },
        ],
      },
    ]);
  });
});

describe('generateCloudImage · errores', () => {
  it('rechaza respuestas que no son una imagen real', async () => {
    const { fetchImpl } = captureFetch(() =>
      jsonResponse({ data: [{ b64_json: Buffer.from('hola').toString('base64') }] }),
    );

    const error = await generateCloudImage(openAiTarget, { prompt: 'x', fetchImpl }).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ImageProviderError);
    expect((error as Error).message).toMatch(/no es una imagen/);
  });

  it.each([
    [401, false],
    [429, true],
    [500, true],
  ])('marca %i como retryable=%s y oculta la clave', async (status, retryable) => {
    const { fetchImpl } = captureFetch(() =>
      jsonResponse({ error: `clave sk-secret inválida (${status})` }, status),
    );

    const error = await generateCloudImage(openAiTarget, { prompt: 'x', fetchImpl }).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ImageProviderError);
    const providerError = error as ImageProviderError;
    expect(providerError.status).toBe(status);
    expect(providerError.retryable).toBe(retryable);
    expect(providerError.message).not.toContain('sk-secret');
    expect(providerError.message).toContain('[redactado]');
  });

  it('convierte el timeout en un error reintentable', async () => {
    const fetchImpl = ((_input: unknown, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const abort = (): void => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
      })) as typeof fetch;

    const error = await generateCloudImage(openAiTarget, {
      prompt: 'x',
      timeoutMs: 15,
      fetchImpl,
    }).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ImageProviderError);
    expect((error as ImageProviderError).retryable).toBe(true);
    expect((error as Error).message).toMatch(/tiempo de espera/);
  });
});

describe('ImageGenerationService · elección de proveedor', () => {
  it('usa el destino elegido cuando no hay backend clásico', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = captureFetch(() =>
      jsonResponse({ data: [{ b64_json: PNG_B64 }] }),
    );
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: () => ({
        providerId: 'openai',
        baseUrl: 'https://elegido.example/v1',
        apiKey: 'elegida-key',
        model: 'gpt-image-elegido',
      }),
    });

    const result = await service.generate({ prompt: 'una luna', channelId: 'c1', userId: 'u1' });

    expect(calls.map((call) => call.url)).toEqual([
      'https://elegido.example/v1/images/generations',
    ]);
    expect(result.model).toBe('gpt-image-elegido');
    expect(result.providerId).toBe('openai');
    expect((await readFile(result.path)).equals(PNG_BYTES)).toBe(true);
  });

  it('sin resolveCloudTarget conserva el camino remoto clásico', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = captureFetch(() =>
      jsonResponse({
        choices: [{ message: { images: [{ image_url: { url: PNG_DATA_URL } }] } }],
      }),
    );
    const service = new ImageGenerationService({
      getConfig: () =>
        imageConfig({
          outputDir,
          enabled: true,
          apiKey: 'classic-key',
          apiUrl: 'https://classic.example/v1/chat/completions',
        }),
      logger: silentLogger(),
      fetchImpl,
    });

    const result = await service.generate({ prompt: 'una luna', channelId: 'c1', userId: 'u1' });

    expect(calls.map((call) => call.url)).toEqual([
      'https://classic.example/v1/chat/completions',
    ]);
    expect(result.model).toBe('classic-model');
    expect(result.providerId).toBeUndefined();
  });

  it('ante un fallo reintentable cae al backend remoto clásico configurado', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = captureFetch((url) => {
      if (url.includes('elegido.example')) {
        return jsonResponse({ error: 'proveedor caído' }, 503);
      }
      return jsonResponse({
        choices: [{ message: { images: [{ image_url: { url: PNG_DATA_URL } }] } }],
      });
    });
    const service = new ImageGenerationService({
      getConfig: () =>
        imageConfig({
          outputDir,
          enabled: true,
          apiKey: 'classic-key',
          apiUrl: 'https://classic.example/v1/chat/completions',
        }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: () => ({
        providerId: 'together',
        baseUrl: 'https://elegido.example/v1',
        apiKey: 'elegida-key',
        model: 'flux-elegido',
      }),
    });

    const result = await service.generate({ prompt: 'una luna', channelId: 'c1', userId: 'u1' });

    expect(calls.map((call) => call.url)).toEqual([
      'https://elegido.example/v1/images/generations',
      'https://classic.example/v1/chat/completions',
    ]);
    expect(result.model).toBe('classic-model');
    expect(result.providerId).toBeUndefined();
  });

  it('ante un error no reintentable no cae al backend clásico', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = captureFetch((url) => {
      if (url.includes('elegido.example')) return jsonResponse({ error: 'no autorizado' }, 401);
      return jsonResponse({
        choices: [{ message: { images: [{ image_url: { url: PNG_DATA_URL } }] } }],
      });
    });
    const service = new ImageGenerationService({
      getConfig: () =>
        imageConfig({
          outputDir,
          enabled: true,
          apiKey: 'classic-key',
          apiUrl: 'https://classic.example/v1/chat/completions',
        }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: () => ({
        providerId: 'openai',
        baseUrl: 'https://elegido.example/v1',
        apiKey: 'elegida-key',
        model: 'gpt-image-elegido',
      }),
    });

    await expect(
      service.generate({ prompt: 'una luna', channelId: 'c1', userId: 'u1' }),
    ).rejects.toBeInstanceOf(ImageProviderError);
    expect(calls).toHaveLength(1);
  });
});

describe('proveedor con cabeceras dinámicas (GitHub Copilot)', () => {
  it('usa las cabeceras resueltas en lugar de la clave fija', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const seen: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(url),
        headers: { ...(init?.headers as Record<string, string>) },
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const result = await generateCloudImage(
      {
        providerId: 'copilot',
        baseUrl: 'https://api.githubcopilot.com',
        apiKey: 'token-oauth-de-prueba',
        model: 'gpt-image-2.5-flare',
        resolveAuth: async () => ({
          headers: { authorization: 'Bearer token-corto', 'editor-version': 'vscode/1.0' },
          baseUrl: 'https://api.individual.githubcopilot.com',
        }),
      },
      { prompt: 'un círculo rojo', fetchImpl },
    );

    expect(result.mime).toBe('image/png');
    expect(seen[0]?.url).toBe('https://api.individual.githubcopilot.com/v1/images/generations');
    expect(seen[0]?.headers.authorization).toBe('Bearer token-corto');
    expect(seen[0]?.headers['editor-version']).toBe('vscode/1.0');
    expect(JSON.stringify(seen[0])).not.toContain('token-oauth-de-prueba');
    expect(seen[0]?.body).toMatchObject({ model: 'gpt-image-2.5-flare', prompt: 'un círculo rojo' });
  });
});

describe('Abacus (RouteLLM)', () => {
  it('pide la imagen por chat con el formato del backend clásico', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    let seenUrl = '';
    let seenBody: Record<string, unknown> = {};
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                images: [{ image_url: { url: `data:image/png;base64,${png.toString('base64')}` } }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    expect(imageApiStyleFor('abacus', 'flux2_pro')).toBe('openrouter-chat');
    const result = await generateCloudImage(
      {
        providerId: 'abacus',
        baseUrl: 'https://routellm.abacus.ai/v1',
        apiKey: 'clave-de-prueba',
        model: 'flux2_pro',
      },
      { prompt: 'un gato', fetchImpl },
    );
    expect(result.mime).toBe('image/png');
    expect(seenUrl).toBe('https://routellm.abacus.ai/v1/chat/completions');
    expect(seenBody).toMatchObject({
      model: 'flux2_pro',
      modalities: ['image'],
      image_config: { num_images: 1, rewrite_prompt: false },
    });
  });
});

describe('GitHub Copilot: ruta de imágenes', () => {
  it('cae a la ruta sin versión si /v1 responde 404', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const urls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      urls.push(String(url));
      if (String(url).includes('/v1/')) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const result = await generateCloudImage(
      {
        providerId: 'copilot',
        baseUrl: 'https://api.githubcopilot.com',
        model: 'gpt-image-2.5-flare',
        resolveAuth: async () => ({ headers: { authorization: 'Bearer t' } }),
      },
      { prompt: 'x', fetchImpl },
    );
    expect(result.mime).toBe('image/png');
    expect(urls).toEqual([
      'https://api.githubcopilot.com/v1/images/generations',
      'https://api.githubcopilot.com/images/generations',
    ]);
  });
});

describe('imágenes de referencia', () => {
  const reference = { mime: 'image/png', base64: PNG_B64 };

  it('Copilot manda las referencias a /v1/images/edits en JSON', async () => {
    const { calls, fetchImpl } = captureFetch(() => jsonResponse({ data: [{ b64_json: PNG_B64 }] }));
    await generateCloudImage(
      {
        providerId: 'copilot',
        baseUrl: 'https://api.githubcopilot.com',
        model: 'gpt-image-2.5-flare',
        resolveAuth: async () => ({ headers: { authorization: 'Bearer t' } }),
      },
      { prompt: 'ella en un balcón', references: [reference], fetchImpl },
    );
    expect(calls[0]?.url).toBe('https://api.githubcopilot.com/v1/images/edits');
    const body = bodyOf(calls[0]?.init);
    expect(body.model).toBe('gpt-image-2.5-flare');
    expect(body.images).toEqual([{ image_url: PNG_DATA_URL }]);
  });

  it('OpenAI manda las referencias como multipart a /images/edits', async () => {
    const { calls, fetchImpl } = captureFetch(() => jsonResponse({ data: [{ b64_json: PNG_B64 }] }));
    await generateCloudImage(
      { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-prueba', model: 'gpt-image-2.5-flare' },
      { prompt: 'retrato', references: [reference, reference], fetchImpl },
    );
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/images/edits');
    const form = calls[0]?.init?.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('model')).toBe('gpt-image-2.5-flare');
    expect(form.getAll('image[]')).toHaveLength(2);
    expect(headersOf(calls[0]?.init)['content-type']).toBeUndefined();
    expect(headersOf(calls[0]?.init).authorization).toBe('Bearer sk-prueba');
  });

  it('sin referencias, o con un proveedor que no las admite, usa generations', async () => {
    const { calls, fetchImpl } = captureFetch(() => jsonResponse({ data: [{ b64_json: PNG_B64 }] }));
    await generateCloudImage(
      { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'm' },
      { prompt: 'x', fetchImpl },
    );
    await generateCloudImage(
      { providerId: 'xai', baseUrl: 'https://api.x.ai/v1', apiKey: 'k', model: 'm' },
      { prompt: 'x', references: [reference], fetchImpl },
    );
    expect(calls.map((call) => call.url)).toEqual([
      'https://api.openai.com/v1/images/generations',
      'https://api.x.ai/v1/images/generations',
    ]);
    expect(imageStyleAcceptsReferences('openai-images', 'm', 'copilot')).toBe(true);
    expect(imageStyleAcceptsReferences('openai-images', 'm', 'together')).toBe(false);
  });

  it('guarda, lista y quita referencias fijas, y las usa al dibujar', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = captureFetch(() => jsonResponse({ data: [{ b64_json: PNG_B64 }] }));
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: () => ({
        providerId: 'copilot',
        baseUrl: 'https://api.githubcopilot.com',
        model: 'gpt-image-2.5-flare',
        resolveAuth: async () => ({ headers: { authorization: 'Bearer t' } }),
      }),
    });

    await expect(service.addReferenceImage({ name: 'nota', data: Buffer.from('no soy una imagen') })).rejects.toThrow(
      /PNG, JPEG o WEBP/,
    );
    const saved = await service.addReferenceImage({ name: 'Apariencia <script>', data: PNG_BYTES });
    expect(saved.mime).toBe('image/png');
    expect(saved.name).not.toContain('<');
    expect(await service.listReferenceImages()).toHaveLength(1);
    expect((await service.readReferenceImage(saved.id))?.data.equals(PNG_BYTES)).toBe(true);

    await service.generate({ prompt: 'un dibujo de ti misma', channelId: 'c1', userId: 'u1' });
    expect(calls[0]?.url).toBe('https://api.githubcopilot.com/v1/images/edits');
    expect((bodyOf(calls[0]?.init).images as unknown[]).length).toBe(1);

    expect(await service.removeReferenceImage(saved.id)).toBe(true);
    expect(await service.removeReferenceImage(saved.id)).toBe(false);
    expect(await service.listReferenceImages()).toHaveLength(0);
  });
});

describe('ImageGenerationService · contenido adulto', () => {
  it('deja el filtro al modelo: no bloquea por palabras adultas', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = captureFetch(() => jsonResponse({ data: [{ b64_json: PNG_B64 }] }));
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: () => ({
        providerId: 'openai',
        baseUrl: 'https://x.example/v1',
        apiKey: 'k',
        model: 'm',
      }),
    });
    const result = await service.generate({
      prompt: 'mujer desnuda con lenceria',
      channelId: 'c1',
      userId: 'u1',
    });
    expect(result.id).toBeTruthy();
    expect(calls).toHaveLength(1);
  });
});

describe('Replicate · buildReplicateInput', () => {
  const refs = [PNG_DATA_URL, 'data:image/jpeg;base64,Zm9v'];

  it('usa todas las referencias en una propiedad array y la relación del enum', () => {
    const schema: ReplicateInputSchema = {
      prompt: { type: 'string' },
      image_input: { type: 'array', items: { type: 'string' } },
      aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16', '4:3', '3:4'] },
    };

    expect(
      buildReplicateInput({
        model: 'google/nano-banana-2',
        prompt: 'ella en la playa',
        size: '1920x1080',
        dataUrls: refs,
        schema,
      }),
    ).toEqual({
      prompt: 'ella en la playa',
      image_input: refs,
      aspect_ratio: '16:9',
    });
  });

  it('en FLUX 3.1 elige modo quality y resolución 4MP cuando el esquema lo permite', () => {
    const schema: ReplicateInputSchema = {
      prompt: { type: 'string' },
      images: { type: 'array', items: { type: 'string' } },
      mode: { type: 'string', enum: ['quality', 'fast'] },
      resolution: { type: 'string', enum: ['1MP', '2MP', '4MP', '8MP'] },
      safety_tolerance: { type: 'integer', minimum: 0, maximum: 4 },
      aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16'] },
    };
    expect(
      buildReplicateInput({
        model: 'black-forest-labs/flux-3.1-image',
        prompt: 'ella en un tejado',
        size: '1024x1536',
        dataUrls: refs,
        schema,
      }),
    ).toEqual({
      prompt: 'ella en un tejado',
      images: refs,
      aspect_ratio: '9:16',
      mode: 'quality',
      resolution: '4MP',
      safety_tolerance: 4,
    });
  });

  it('en un modelo con tamaño por niveles usa 2K en vez de un WxH inválido', () => {
    const schema: ReplicateInputSchema = {
      prompt: { type: 'string' },
      aspect_ratio: { type: 'string', enum: ['1:1', '16:9'] },
      size: { type: 'string', enum: ['2K', '4K', 'custom'] },
    };
    expect(
      buildReplicateInput({ model: 'bytedance/seedream-4.5', prompt: 'un faro', size: '1024x1024', schema }),
    ).toEqual({ prompt: 'un faro', aspect_ratio: '1:1' });
  });

  it('usa width/height numéricos cuando no hay aspect_ratio', () => {
    const schema: ReplicateInputSchema = {
      prompt: { type: 'string' },
      width: { type: 'integer' },
      height: { type: 'integer' },
    };

    expect(
      buildReplicateInput({ model: 'acme/modelo', prompt: 'un faro', size: '768x1024', schema }),
    ).toEqual({ prompt: 'un faro', width: 768, height: 1024 });
  });

  it('envía solo la primera referencia si la propiedad es escalar', () => {
    const schema: ReplicateInputSchema = {
      prompt: { type: 'string' },
      input_image: { type: 'string' },
    };

    expect(
      buildReplicateInput({ model: 'acme/modelo', prompt: 'x', dataUrls: refs, schema }),
    ).toEqual({ prompt: 'x', input_image: refs[0] });
  });

  it('sin esquema y fuera de las familias conocidas no inventa claves de referencia', () => {
    expect(
      buildReplicateInput({ model: 'acme/estilo', prompt: 'x', size: '768x768', dataUrls: refs }),
    ).toEqual({ prompt: 'x', num_outputs: 1, width: 768, height: 768 });

    const nano = buildReplicateInput({ model: 'google/nano-banana', prompt: 'x', dataUrls: refs });
    expect(nano).toEqual({ prompt: 'x', output_format: 'png', image_input: refs });

    const flux3 = buildReplicateInput({
      model: 'black-forest-labs/flux-3.1-image',
      prompt: 'x',
      dataUrls: refs,
    });
    expect(flux3).toEqual({ prompt: 'x', num_outputs: 1, input_image: refs[0] });
  });

  it('respeta el enum de output_format y solo pone la cantidad si el esquema la admite', () => {
    const withPng: ReplicateInputSchema = {
      prompt: { type: 'string' },
      output_format: { type: 'string', enum: ['webp', 'png'] },
      num_outputs: { type: 'integer' },
    };
    expect(buildReplicateInput({ model: 'acme/modelo', prompt: 'x', schema: withPng })).toEqual({
      prompt: 'x',
      num_outputs: 1,
      output_format: 'png',
    });

    const noPng: ReplicateInputSchema = {
      prompt: { type: 'string' },
      output_format: { type: 'string', enum: ['jpg', 'webp'] },
    };
    expect(
      buildReplicateInput({ model: 'acme/modelo', prompt: 'x', schema: noPng }).output_format,
    ).toBe('jpg');

    const noCount: ReplicateInputSchema = { prompt: { type: 'string' } };
    expect(buildReplicateInput({ model: 'acme/modelo', prompt: 'x', schema: noCount })).not.toHaveProperty(
      'num_outputs',
    );

    const defaultFour: ReplicateInputSchema = {
      prompt: { type: 'string' },
      num_outputs: { type: 'integer', default: 4 },
    };
    expect(
      buildReplicateInput({ model: 'acme/modelo', prompt: 'x', schema: defaultFour }),
    ).not.toHaveProperty('num_outputs');
  });

  it('solo desactiva el filtro si nsfw y el modelo expone el interruptor', () => {
    const toggle: ReplicateInputSchema = {
      prompt: { type: 'string' },
      disable_safety_checker: { type: 'boolean' },
    };
    expect(
      buildReplicateInput({ model: 'acme/modelo', prompt: 'x', nsfw: true, schema: toggle }),
    ).toEqual({ prompt: 'x', disable_safety_checker: true });

    const plain: ReplicateInputSchema = { prompt: { type: 'string' } };
    expect(
      buildReplicateInput({ model: 'acme/modelo', prompt: 'x', nsfw: true, schema: plain }),
    ).toEqual({ prompt: 'x' });
  });

  it('desactiva siempre el filtro de Seedream 4.5, aunque la petición no sea nsfw', () => {
    const schema: ReplicateInputSchema = {
      prompt: { type: 'string' },
      disable_safety_checker: { type: 'boolean' },
    };
    expect(
      buildReplicateInput({ model: 'bytedance/seedream-4.5', prompt: 'ella en la playa', schema }),
    ).toEqual({ prompt: 'ella en la playa', disable_safety_checker: true });
  });
});

describe('Replicate · esquema devuelto por models.get', () => {
  const openapi = (properties: ReplicateInputSchema) => ({
    components: { schemas: { Input: { properties } } },
  });

  it('genera con un modelo nuevo y reutiliza versión y esquema desde la caché', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const { calls, fetchImpl } = captureFetch((url, init) => {
      if (url.endsWith('/models/bytedance/seedream-5') && init?.method !== 'POST') {
        return jsonResponse({
          latest_version: {
            id: 'ver-seedream-5',
            openapi_schema: openapi({
              prompt: { type: 'string' },
              image_input: { type: 'array', items: { type: 'string' } },
              aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '9:16'] },
            }),
          },
        });
      }
      if (url.endsWith('/predictions') && init?.method === 'POST') {
        bodies.push(bodyOf(init));
        return jsonResponse({ status: 'succeeded', output: [PNG_DATA_URL] });
      }
      return jsonResponse({ detail: 'no esperado' }, 404);
    });

    const target: CloudImageTarget = {
      providerId: 'replicate',
      baseUrl: 'https://api.replicate.com/v1',
      apiKey: 'r8-clave-de-prueba',
      model: 'bytedance/seedream-5',
    };
    const request = {
      prompt: 'un tigre al amanecer',
      size: '1280x720',
      references: [{ mime: 'image/png', base64: PNG_B64 }],
      fetchImpl,
      timeoutMs: 5_000,
    };

    const first = await generateCloudImage(target, request);
    const second = await generateCloudImage(target, request);

    expect(first.mime).toBe('image/png');
    expect(first.data.equals(PNG_BYTES)).toBe(true);
    expect(second.mime).toBe('image/png');
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual({
      version: 'ver-seedream-5',
      input: { prompt: 'un tigre al amanecer', image_input: [PNG_DATA_URL], aspect_ratio: '16:9' },
    });
    expect(bodies[1]).toEqual(bodies[0]);
    // El esquema se consulta una sola vez: la caché sirve la segunda generación.
    expect(calls.filter((call) => call.url.endsWith('/models/bytedance/seedream-5'))).toHaveLength(1);
    expect(JSON.stringify(calls.map((call) => call.url))).not.toContain('r8-clave-de-prueba');
  });

  it('obtiene el esquema de una versión explícita owner/modelo:version', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const { calls, fetchImpl } = captureFetch((url, init) => {
      if (url.endsWith('/models/acme/estilo/versions/ver-9')) {
        return jsonResponse({
          openapi_schema: openapi({
            prompt: { type: 'string' },
            aspect_ratio: { type: 'string', enum: ['1:1', '16:9'] },
          }),
        });
      }
      if (url.endsWith('/predictions') && init?.method === 'POST') {
        bodies.push(bodyOf(init));
        return jsonResponse({ status: 'succeeded', output: [PNG_DATA_URL] });
      }
      return jsonResponse({ detail: 'no esperado' }, 404);
    });

    await generateCloudImage(
      {
        providerId: 'replicate',
        baseUrl: 'https://api.replicate.com/v1',
        apiKey: 'clave-de-prueba',
        model: 'acme/estilo:ver-9',
      },
      { prompt: 'x', size: '1600x900', fetchImpl, timeoutMs: 5_000 },
    );

    expect(calls.map((call) => call.url)).toContain(
      'https://api.replicate.com/v1/models/acme/estilo/versions/ver-9',
    );
    expect(bodies[0]).toEqual({ version: 'ver-9', input: { prompt: 'x', aspect_ratio: '16:9' } });
  });
});

describe('rechazo de imagen de entrada en Replicate', () => {
  it('marca el error con code input_sensitive aunque el mensaje se trunque', async () => {
    const longError =
      'Prediction failed: Async prediction failed: ModelError: The input or output was flagged as sensitive. ' +
      'Please try again with different inputs. (E005) (uIJ6l3ruRD): Failed to generate image: ' +
      '{"error":{"code":"InputImageSensitiveContentDetected","message":"The request failed because the input image may contain sensitive information. Request id: 021797038204988a4c6d1552d81c7895c46a24cfcfdd88739c8cc","param":"","type":""}}';

    const { fetchImpl } = captureFetch((url) => {
      if (url.endsWith('/models/bytedance/seedream-4.5')) {
        return jsonResponse({
          openapi_schema: {
            components: {
              schemas: {
                Input: {
                  properties: {
                    prompt: { type: 'string' },
                    image_input: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
        });
      }
      if (url.endsWith('/predictions')) {
        return jsonResponse({ status: 'failed', error: longError });
      }
      return jsonResponse({ detail: 'no esperado' }, 404);
    });

    let caught: unknown;
    try {
      await generateCloudImage(
        {
          providerId: 'replicate',
          baseUrl: 'https://api.replicate.com/v1',
          apiKey: 'clave',
          model: 'bytedance/seedream-4.5',
        },
        { prompt: 'x', references: [{ mime: 'image/png', base64: PNG_B64 }], fetchImpl, timeoutMs: 2_000 },
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ImageProviderError);
    const err = caught as ImageProviderError;
    // El texto queda cortado, pero el código sobrevive al truncado.
    expect(err.message.length).toBeLessThanOrEqual(400);
    expect(err.code).toBe('input_sensitive');
  });

  it('rechaza una referencia adulta antes de dibujar', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = captureFetch(() => jsonResponse({ data: [{ b64_json: PNG_B64 }] }));
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: () => ({
        providerId: 'openai',
        baseUrl: 'https://x.example/v1',
        apiKey: 'k',
        model: 'm',
      }),
      screenNsfw: async () => true,
      isOwner: () => false,
    });
    await expect(
      service.generate({
        prompt: 'algo',
        channelId: 'c1',
        userId: 'u1',
        references: [{ mime: 'image/png', base64: PNG_B64 }],
      }),
    ).rejects.toThrow(/adulto/);
    expect(calls).toHaveLength(0);
  });

  it('deja pasar una referencia normal', async () => {
    const outputDir = await tempDir();
    const { fetchImpl } = captureFetch(() => jsonResponse({ data: [{ b64_json: PNG_B64 }] }));
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: () => ({
        providerId: 'openai',
        baseUrl: 'https://x.example/v1',
        apiKey: 'k',
        model: 'm',
      }),
      screenNsfw: async () => false,
      isOwner: () => false,
    });
    const result = await service.generate({
      prompt: 'algo',
      channelId: 'c1',
      userId: 'u1',
      references: [{ mime: 'image/png', base64: PNG_B64 }],
    });
    expect(result.id).toBeTruthy();
  });
});
