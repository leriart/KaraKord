import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ImageGenerationService } from '../src/actions/imageGeneration.js';
import {
  composeImagePrompt,
  describeReferenceAppearance,
} from '../src/actions/imagePrompt.js';
import type { ImageConfig } from '../src/config.js';
import type { Logger } from '../src/logger.js';

// PNG mínimo con firma válida: el servicio solo comprueba el encabezado.
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
]);
const PNG_DATA_URL = `data:image/png;base64,${PNG_BYTES.toString('base64')}`;
const USER_REFERENCE = { mime: 'image/jpeg', base64: 'dXNlci1yZWY=' };

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'karakord-fallback-'));
  tempDirs.push(dir);
  return dir;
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

function replicateTarget() {
  return {
    providerId: 'replicate',
    baseUrl: 'https://api.replicate.com/v1',
    apiKey: 'r8-prueba',
    model: 'bytedance/seedream-4.5',
  };
}

const MODEL_INFO = {
  latest_version: {
    id: 'version-1',
    openapi_schema: {
      components: {
        schemas: {
          Input: {
            properties: {
              prompt: { type: 'string' },
              image_input: { type: 'array', items: { type: 'string' } },
              disable_safety_checker: { type: 'boolean' },
            },
          },
        },
      },
    },
  },
};

interface CapturedCall {
  url: string;
  body?: Record<string, unknown>;
}

/**
 * Fetch falso de Replicate: el primer POST a /predictions se rechaza con el
 * error de imagen sensible y los siguientes responden con una imagen.
 */
function replicateFetch(options: { rejections: number }): {
  calls: CapturedCall[];
  fetchImpl: typeof fetch;
} {
  const calls: CapturedCall[] = [];
  let creations = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/models/bytedance/seedream-4.5')) {
      return new Response(JSON.stringify(MODEL_INFO), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/predictions')) {
      creations += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      calls.push({ url, body });
      if (creations <= options.rejections) {
        return new Response(
          JSON.stringify({
            detail:
              'InputImageSensitiveContentDetected: input image may contain sensitive content.',
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ id: 'pred-1', status: 'succeeded', output: [PNG_DATA_URL] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error(`fetch inesperado: ${url}`);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function inputOf(call: CapturedCall | undefined): Record<string, unknown> {
  return (call?.body?.input ?? {}) as Record<string, unknown>;
}

describe('referencias rechazadas por el proveedor', () => {
  it('con foto de la persona, se manda su foto y una de estilo', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = replicateFetch({ rejections: 0 });
    const describeReferences = vi.fn(async () => 'no debería usarse');
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: replicateTarget,
      describeReferences,
    });
    // El panel existe, pero su influencia va en el prompt, no como imagen.
    await service.addReferenceImage({ name: 'panel', data: PNG_BYTES });

    const result = await service.generate({
      prompt: 'la misma chica, ahora con un micro bikini',
      channelId: 'dm-1',
      userId: 'u1',
      references: [USER_REFERENCE],
      nsfw: true,
    });

    expect(result.id).toBeTruthy();
    expect(calls).toHaveLength(1);
    const images = inputOf(calls[0]).image_input as string[];
    // Su foto + una de estilo para el trazo.
    expect(images).toHaveLength(2);
    expect(images[0]).toBe(`data:image/jpeg;base64,${USER_REFERENCE.base64}`);
    expect(describeReferences).not.toHaveBeenCalled();
  });

  it('si la foto de la persona también se rechaza, describe su apariencia y dibuja solo con texto', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = replicateFetch({ rejections: 2 });
    const describeReferences = vi.fn(async () =>
      'adult woman with long red hair, green eyes, glasses, seated, three-quarter framing',
    );
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: replicateTarget,
      describeReferences,
    });
    await service.addReferenceImage({ name: 'panel', data: PNG_BYTES });

    const result = await service.generate({
      prompt: 'la misma chica, ahora con un micro bikini',
      channelId: 'dm-1',
      userId: 'u1',
      references: [USER_REFERENCE],
      nsfw: true,
    });

    expect(result.id).toBeTruthy();
    // Primer intento con su foto y una de estilo; el estilo se cae y se
    // reintenta con su foto sola; si también la rechazan, se describe y se
    // dibuja sin imágenes.
    expect(calls.length).toBeGreaterThanOrEqual(2);
    const firstImages = inputOf(calls[0]).image_input as string[];
    expect(firstImages[0]).toBe(`data:image/jpeg;base64,${USER_REFERENCE.base64}`);
    const lastCall = calls[calls.length - 1];
    const prompt = String(inputOf(lastCall).prompt ?? '');
    expect(inputOf(lastCall).image_input).toBeUndefined();
    expect(prompt).toContain('Apariencia y composición que hay que mantener');
    expect(prompt).toContain('adult woman with long red hair');
    // El bloque adulto sigue ahí, pero ya no exige anatomía que la escena no pide.
    expect(prompt).toContain('Contenido adulto sin censura');
    expect(prompt).toContain('No añadas pezones ni genitales por defecto');
    expect(describeReferences).toHaveBeenCalledWith([USER_REFERENCE], {
      omitClothing: true,
      includeScene: true,
    });
  });

  it('sin foto de la persona usa su propio estilo si no piden uno', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = replicateFetch({ rejections: 0 });
    const describeReferences = vi.fn(async () => 'no debería usarse');
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: replicateTarget,
      describeReferences,
    });
    await service.addReferenceImage({ name: 'panel', data: PNG_BYTES });

    const result = await service.generate({
      prompt: 'un faro en la costa',
      channelId: 'c1',
      userId: 'u1',
    });

    expect(result.id).toBeTruthy();
    expect(calls).toHaveLength(1);
    // Su estilo va como referencia de acabado, no como personaje.
    expect(inputOf(calls[0]).image_input).toBeDefined();
    expect(describeReferences).not.toHaveBeenCalled();
  });
});

describe('compositor del prompt con referencia de persona', () => {
  it('con foto propia, el compositor mira solo esa foto y conserva la identidad', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = replicateFetch({ rejections: 0 });
    const composePrompt = vi.fn(async (..._args: unknown[]) => 'a woman with long red hair and glasses, micro bikini');
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir, visionPrompts: true }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: replicateTarget,
      composePrompt,
    });
    await service.addReferenceImage({ name: 'panel', data: PNG_BYTES });

    await service.generate({
      prompt: 'la misma chica, ahora con un micro bikini',
      channelId: 'dm-1',
      userId: 'u1',
      references: [USER_REFERENCE],
    });

    // La primera referencia es la persona; la última, su estilo.
    const composedRefs = composePrompt.mock.calls[0]?.[1] as Array<{ mime: string; base64: string }>;
    expect(composedRefs[0]).toEqual(USER_REFERENCE);
    expect(composedRefs.length).toBeGreaterThanOrEqual(2);
    expect(composePrompt.mock.calls[0]?.[2]).toEqual({
      subjectReference: true,
      styleOnly: false,
    });
    const prompt = String(inputOf(calls[0]).prompt ?? '');
    expect(prompt).toContain('a woman with long red hair and glasses');
    expect(prompt).toContain('conserva su rostro, rasgos, color de pelo');
    // El compositor resumía y se comía la indicación: ahora viaja literal.
    expect(prompt).toContain('Indicación literal: la misma chica, ahora con un micro bikini');
  });

  it('si piden un estilo, no mete el suyo', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = replicateFetch({ rejections: 0 });
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: replicateTarget,
    });
    await service.addReferenceImage({ name: 'panel', data: PNG_BYTES });
    await service.generate({
      prompt: 'un faro en la costa, estilo acuarela',
      channelId: 'c1',
      userId: 'u1',
    });
    expect(inputOf(calls[0]).image_input).toBeUndefined();
  });

  it('si el dibujo no cumple, lo reintenta una vez antes de darlo por bueno', async () => {
    const outputDir = await tempDir();
    const { calls, fetchImpl } = replicateFetch({ rejections: 0 });
    const verifyImage = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, problems: 'solo hay una persona; falta la emperatriz en el espejo' })
      .mockResolvedValueOnce({ ok: true });
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      fetchImpl,
      resolveCloudTarget: replicateTarget,
      verifyImage,
    });

    const result = await service.generate({
      prompt: 'la maid de espaldas frente al espejo y la emperatriz en el reflejo',
      channelId: 'dm-1',
      userId: 'u1',
    });

    expect(verifyImage).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(2);
    expect(String(inputOf(calls[1]).prompt ?? '')).toContain('Corrige esto');
    expect(String(inputOf(calls[1]).prompt ?? '')).toContain('falta la emperatriz');
    expect(result.id).toBeTruthy();
  });

  it('sin foto propia, el compositor sigue usando las referencias de estilo', async () => {
    const seen: Array<{
      messages: Array<{
        role: string;
        content: string;
        parts?: Array<{ type: string; text?: string }>;
      }>;
    }> = [];
    const brain = {
      chat: async (request: (typeof seen)[number]) => {
        seen.push(request);
        return { text: 'a lighthouse on a cliff, ink illustration' };
      },
    } as never;

    const text = await composeImagePrompt({
      brain,
      logger: silentLogger(),
      request: 'un faro',
      references: [{ mime: 'image/png', base64: PNG_BYTES.toString('base64') }],
      subjectReference: false,
    });

    expect(text).toContain('lighthouse');
    expect(seen[0]?.messages[0]?.content).toContain('escena nueva');
    expect(seen[0]?.messages[1]?.content).toBe('un faro');
    expect(seen[0]?.messages[1]?.parts?.[0]?.text).toContain('Petición: un faro');
    expect(seen[0]?.messages[1]?.parts?.[0]?.text).not.toContain(
      'primera imagen es la persona',
    );
  });
});

describe('descripción de la referencia para rehacer', () => {
  it('con includeScene pide también pose, encuadre y composición', async () => {
    const seen: Array<{ role: string; content: string }> = [];
    const brain = {
      chat: async (request: { messages: Array<{ role: string; content: string }> }) => {
        seen.push(...request.messages);
        return { text: 'adult woman with red hair, seated, three-quarter framing' };
      },
    } as never;

    const text = await describeReferenceAppearance({
      brain,
      logger: silentLogger(),
      references: [{ mime: 'image/png', base64: PNG_BYTES.toString('base64') }],
      omitClothing: true,
      includeScene: true,
    });

    expect(text).toContain('red hair');
    expect(seen[0]?.content).toContain('pose y postura');
    expect(seen[1]?.content).toContain('No menciones su ropa');
  });
});
