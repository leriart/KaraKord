import { describe, expect, it } from 'vitest';
import { generateCloudImage, imageApiStyleFor } from '../src/actions/imageProviders.js';

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const target = {
  providerId: 'replicate',
  baseUrl: 'https://api.replicate.com/v1',
  model: 'black-forest-labs/flux-1.1-pro',
  apiKey: 'test-key',
};

describe('imágenes con Replicate', () => {
  it('usa el estilo replicate', () => {
    expect(imageApiStyleFor('replicate', 'x/y')).toBe('replicate');
  });

  it('crea la predicción, espera y descarga la imagen', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      calls.push(href);
      if (href.endsWith('/predictions')) {
        const body = JSON.parse(String(init?.body));
        expect(body.input.prompt).toBe('un gato');
        expect(body.input.width).toBe(768);
        return jsonResponse({ status: 'processing', urls: { get: 'https://api.replicate.com/v1/predictions/abc' } });
      }
      if (href.includes('/predictions/abc')) {
        return jsonResponse({
          status: 'succeeded',
          output: ['data:image/png;base64,' + Buffer.from(PNG).toString('base64')],
        });
      }
      if (href === 'https://img.test/a.png') {
        return new Response(PNG, { headers: { 'content-type': 'image/png' } });
      }
      return jsonResponse({ detail: 'no esperado' }, 404);
    }) as unknown as typeof fetch;

    const result = await generateCloudImage(target, {
      prompt: 'un gato',
      size: '768x768',
      fetchImpl,
      timeoutMs: 5_000,
    });
    expect(result.mime).toBe('image/png');
    expect(result.data.length).toBeGreaterThan(0);
    expect(calls.some((c) => c.endsWith('/predictions'))).toBe(true);
    expect(calls.some((c) => c.includes('/predictions/abc'))).toBe(true);
  });

  it('falla con mensaje claro si la predicción no termina bien', async () => {
    const fetchImpl = (async () =>
      jsonResponse({ status: 'failed', error: 'NSFW filter' })) as unknown as typeof fetch;
    await expect(
      generateCloudImage(target, { prompt: 'x', fetchImpl, timeoutMs: 2_000 }),
    ).rejects.toThrow(/NSFW filter/);
  });

  it('exige una clave', async () => {
    await expect(
      generateCloudImage({ ...target, apiKey: '' }, { prompt: 'x', fetchImpl: fetch }),
    ).rejects.toThrow(/clave de Replicate/);
  });

  it('reintenta por versión cuando el modelo comunitario devuelve 404', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      calls.push(href);
      if (href.endsWith('/models/acme/estilo/predictions') && init?.method === 'POST') {
        return jsonResponse({ detail: 'not found' }, 404);
      }
      if (href.endsWith('/models/acme/estilo')) {
        return jsonResponse({ latest_version: { id: 'ver-123' } });
      }
      if (href.endsWith('/predictions') && init?.method === 'POST') {
        expect(JSON.parse(String(init.body)).version).toBe('ver-123');
        return jsonResponse({
          status: 'succeeded',
          output: ['data:image/png;base64,' + Buffer.from(PNG).toString('base64')],
        });
      }
      return jsonResponse({ detail: 'no esperado' }, 404);
    }) as unknown as typeof fetch;

    const result = await generateCloudImage(
      { ...target, model: 'acme/estilo' },
      { prompt: 'x', fetchImpl, timeoutMs: 5_000 },
    );
    expect(result.mime).toBe('image/png');
    expect(calls.some((c) => c.endsWith('/v1/predictions'))).toBe(true);
  });
});
