import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearReplicateModelCache,
  isReplicateModelId,
  listReplicateImageModels,
  REPLICATE_BEST_MODEL,
  REPLICATE_RECOMMENDED,
  replicateModelsCacheKey,
} from '../src/actions/replicateModels.js';

type FetchImpl = typeof fetch;

interface FetchCall {
  url: string;
  init: RequestInit;
}

function fakeFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
  calls: FetchCall[] = [],
): FetchImpl {
  return (async (input: Parameters<FetchImpl>[0], init?: Parameters<FetchImpl>[1]) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit);
  }) as FetchImpl;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function schemaWith(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    openapi_schema: {
      components: {
        schemas: {
          Input: { type: 'object', properties },
        },
      },
    },
  };
}

function model(owner: string, name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    owner,
    name,
    description: '',
    run_count: 0,
    cover_image_url: 'https://replicate.delivery/cover.png',
    url: `https://replicate.com/${owner}/${name}`,
    latest_version: { id: 'v1', ...schemaWith({ prompt: { type: 'string' } }) },
    ...extra,
  };
}

beforeEach(() => {
  clearReplicateModelCache();
});

describe('replicateModels', () => {
  it('normaliza la colección, pone los recomendados primero y detecta referencias', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = fakeFetch((url) => {
      expect(url).toBe('https://replicate.test/v1/collections/text-to-image');
      return json({
        name: 'Text to image',
        slug: 'text-to-image',
        models: [
          model('q', 'other', { run_count: 100 }),
          model('black-forest-labs', 'flux-2-max', {
            run_count: 5,
            latest_version: { id: 'v2', ...schemaWith({ prompt: {}, input_images: {} }) },
          }),
          model('acme', 'fast', { run_count: 500 }),
        ],
      });
    }, calls);

    const result = await listReplicateImageModels({
      apiKey: 'r8_test_key',
      baseUrl: 'https://replicate.test/v1/',
      fetchImpl,
    });

    expect(result.source).toBe('live');
    expect(result.models).toHaveLength(3);
    expect(result.models.map((entry) => entry.id)).toEqual([
      'black-forest-labs/flux-2-max',
      'acme/fast',
      'q/other',
    ]);
    expect(result.models[0]).toMatchObject({
      name: 'Flux 2 Max',
      kind: 'image',
      references: true,
      recommended: 'Fidelidad probada',
      source: 'live',
      runCount: 5,
    });
    expect(result.models[1].references).toBe(false);
    expect(calls).toHaveLength(1);
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe(
      'Bearer r8_test_key',
    );
    expect(result.best).toBe(REPLICATE_BEST_MODEL);
    expect(result.recommended[0]).toEqual({
      id: 'google/nano-banana-3',
      label: 'Mejor en general',
    });
  });

  it('busca con query codificada y descarta modelos que no son de imagen', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = fakeFetch((url) => {
      expect(url).toBe('https://replicate.test/v1/search?query=nano%20banana&limit=50');
      return json({
        results: [
          {
            type: 'model',
            model: model('google', 'nano-banana-2', { run_count: 900, description: 'Image model' }),
          },
          {
            type: 'model',
            model: {
              owner: 'meta',
              name: 'llama-4',
              description: 'A text LLM',
              latest_version: {
                id: 'v1',
                ...schemaWith({ messages: { type: 'array' }, temperature: { type: 'number' } }),
              },
            },
          },
          model('acme', 'ilustrador', {
            description: 'Genera imágenes desde texto',
            latest_version: { id: 'v1', ...schemaWith({ prompt: {} }) },
          }),
        ],
      });
    }, calls);

    const result = await listReplicateImageModels({
      apiKey: 'r8_test_key',
      baseUrl: 'https://replicate.test/v1',
      query: '  nano banana  ',
      fetchImpl,
    });

    expect(result.source).toBe('live');
    expect(result.models.map((entry) => entry.id)).toEqual([
      'google/nano-banana-2',
      'acme/ilustrador',
    ]);
    expect(result.models.some((entry) => entry.id === 'meta/llama-4')).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('sin clave devuelve el catálogo estático sin llamar a la API ni marcar error', async () => {
    const fetchImpl = fakeFetch(() => {
      throw new Error('no debería llamarse');
    });
    const result = await listReplicateImageModels({
      baseUrl: 'https://replicate.test/v1',
      fetchImpl,
    });

    expect(result.source).toBe('catalog');
    expect(result.error).toBeUndefined();
    expect(result.best).toBe('google/nano-banana-3');
    expect(result.models.length).toBeGreaterThan(0);
    expect(result.models.map((entry) => entry.id)).toContain('black-forest-labs/flux-3.1-image');
    expect(result.models.every((entry) => entry.kind === 'image')).toBe(true);
    expect(result.models.every((entry) => entry.source === 'catalog')).toBe(true);
  });

  it('si la API falla devuelve catálogo y un error corto sin cuerpo ni clave', async () => {
    const apiKey = 'r8_clave_secreta_123';
    const fetchImpl = fakeFetch(
      () => new Response(`cuerpo crudo con ${apiKey} y detalles internos`, { status: 500 }),
    );
    const result = await listReplicateImageModels({
      apiKey,
      baseUrl: 'https://replicate.test/v1',
      fetchImpl,
    });

    expect(result.source).toBe('catalog');
    expect(result.error).toBe('Replicate no respondió');
    expect(result.error?.length ?? 0).toBeLessThan(80);
    expect(result.error).not.toContain(apiKey);
    expect(result.error).not.toContain('cuerpo crudo');
    expect(result.models.length).toBeGreaterThan(0);
  });

  it('mapea 401 a clave inválida y descarta duplicados y modelos sin owner', async () => {
    const unauthorized = fakeFetch(() => new Response('unauthorized', { status: 401 }));
    const failed = await listReplicateImageModels({
      apiKey: 'r8_mala',
      baseUrl: 'https://replicate.test/v1',
      fetchImpl: unauthorized,
    });
    expect(failed.error).toBe('clave inválida');
    expect(failed.source).toBe('catalog');

    const duplicated = model('acme', 'dup', { run_count: 1 });
    const fetchImpl = fakeFetch(() =>
      json({
        models: [duplicated, duplicated, { name: 'sin-owner' }, model('acme', 'unico')],
      }),
    );
    const result = await listReplicateImageModels({
      apiKey: 'r8_ok',
      baseUrl: 'https://replicate.test/dup-v1',
      fetchImpl,
    });
    expect(result.models.map((entry) => entry.id)).toEqual(['acme/dup', 'acme/unico']);
  });

  it('cachea por base/query y presencia de clave, y refresh fuerza otra petición', async () => {
    let calls = 0;
    const fetchImpl = fakeFetch(() => {
      calls += 1;
      return json({ models: [model('acme', 'cache', { run_count: calls })] });
    });
    const baseUrl = 'https://replicate.test/cache-v1';

    await listReplicateImageModels({ apiKey: 'r8_uno', baseUrl, fetchImpl });
    await listReplicateImageModels({ apiKey: 'r8_uno', baseUrl, fetchImpl });
    expect(calls).toBe(1);

    await listReplicateImageModels({ apiKey: 'r8_uno', baseUrl, fetchImpl, refresh: true });
    expect(calls).toBe(2);

    // La clave no forma parte de la caché: otra clave reutiliza la entrada.
    await listReplicateImageModels({ apiKey: 'r8_dos', baseUrl, fetchImpl });
    expect(calls).toBe(2);

    const cacheKey = replicateModelsCacheKey({
      baseUrl,
      query: 'nano',
      apiKey: 'r8_no_debe_aparecer',
    });
    expect(cacheKey).not.toContain('r8_no_debe_aparecer');
    expect(cacheKey).toContain(baseUrl);
    expect(cacheKey).toContain('nano');
  });

  it('la caché caduca a los 10 minutos', async () => {
    let calls = 0;
    const fetchImpl = fakeFetch(() => {
      calls += 1;
      return json({ models: [model('acme', 'ttl')] });
    });
    const baseUrl = 'https://replicate.test/ttl-v1';

    await listReplicateImageModels({ apiKey: 'r8_ttl', baseUrl, fetchImpl, now: () => 1_000 });
    await listReplicateImageModels({
      apiKey: 'r8_ttl',
      baseUrl,
      fetchImpl,
      now: () => 1_000 + 599_000,
    });
    expect(calls).toBe(1);

    await listReplicateImageModels({
      apiKey: 'r8_ttl',
      baseUrl,
      fetchImpl,
      now: () => 1_000 + 601_000,
    });
    expect(calls).toBe(2);
  });

  it('en la búsqueda descarta LLM con prompt pero sin salida de imagen', async () => {
    const fetchImpl = fakeFetch(() =>
      json({
        results: [
          {
            type: 'model',
            model: {
              owner: 'meta',
              name: 'llama-con-prompt',
              description: '',
              latest_version: {
                id: 'v1',
                openapi_schema: {
                  components: {
                    schemas: {
                      Input: { properties: { prompt: { type: 'string' } } },
                      Output: { type: 'string', format: 'text' },
                    },
                  },
                },
              },
            },
          },
          {
            type: 'model',
            model: {
              owner: 'acme',
              name: 'pintor',
              description: '',
              latest_version: {
                id: 'v1',
                openapi_schema: {
                  components: {
                    schemas: {
                      Input: { properties: { prompt: { type: 'string' } } },
                      Output: { type: 'array', items: { type: 'string', format: 'uri' } },
                    },
                  },
                },
              },
            },
          },
        ],
      }),
    );
    const result = await listReplicateImageModels({
      apiKey: 'r8_test_key',
      baseUrl: 'https://replicate.test/v1',
      query: 'pintor',
      fetchImpl,
    });
    expect(result.models.map((entry) => entry.id)).toEqual(['acme/pintor']);
  });

  it('descarta modelos retirados, SVG y editores que exigen una imagen', async () => {
    const fetchImpl = fakeFetch(() =>
      json({
        models: [
          model('google', 'imagen-4-ultra'),
          model('acme', 'logo-svg', { description: 'Genera SVG' }),
          model('acme', 'editor', {
            latest_version: {
              id: 'v1',
              openapi_schema: {
                components: {
                  schemas: {
                    Input: {
                      properties: { prompt: {}, image_input: {} },
                      required: ['prompt', 'image_input'],
                    },
                  },
                },
              },
            },
          }),
          model('acme', 'pintor'),
        ],
      }),
    );
    const result = await listReplicateImageModels({
      apiKey: 'r8_test_key',
      baseUrl: 'https://replicate.test/v1',
      fetchImpl,
    });
    expect(result.models.map((entry) => entry.id)).toEqual(['acme/pintor']);
  });

  it('isReplicateModelId acepta owner/name y rechaza URLs y cadenas vacías', () => {
    expect(isReplicateModelId('google/nano-banana-2')).toBe(true);
    expect(isReplicateModelId('black-forest-labs/flux.2-pro')).toBe(true);
    expect(isReplicateModelId('https://replicate.com/google/nano-banana')).toBe(false);
    expect(isReplicateModelId('owner/')).toBe(false);
    expect(isReplicateModelId('/name')).toBe(false);
    expect(isReplicateModelId('sin-barra')).toBe(false);
    expect(isReplicateModelId('')).toBe(false);
    expect(isReplicateModelId(42)).toBe(false);
  });

  it('mantiene la tabla de recomendados en el orden acordado', () => {
    expect(REPLICATE_RECOMMENDED.map((entry) => entry.id)).toEqual([
      'google/nano-banana-3',
      'google/nano-banana-2.1',
      'black-forest-labs/flux-3.1-image',
      'black-forest-labs/flux-2-max',
      'black-forest-labs/flux-2-pro',
      'black-forest-labs/flux-2-klein-4b',
      'prunaai/z-image-turbo',
      'bytedance/seedream-5-lite',
      'bytedance/seedream-4.5',
      'kwaivgi/kling-v4-image',
      'xai/grok-imagine-image',
      'openai/gpt-image-2',
    ]);
  });
});
