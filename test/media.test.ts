import { describe, expect, it } from 'vitest';
import { buildMemeUrl, isSafeMediaUrl, searchTenorGif } from '../src/actions/media.js';

describe('medios de respuesta', () => {
  it('construye memes con plantillas permitidas y texto escapado', () => {
    const url = buildMemeUrl({ template: 'drake', topText: '¿lo hago?', bottomText: 'ya esta hecho' });
    expect(url).toContain('https://api.memegen.link/images/drake/');
    expect(url).toContain('lo_hago~q');
    expect(url).toContain('ya_esta_hecho');
    expect(buildMemeUrl({ template: 'no-existe', topText: 'a', bottomText: 'b' })).toBeNull();
    expect(buildMemeUrl({ template: 'drake', topText: '', bottomText: '' })).toBeNull();
  });

  it('valida URLs de medios contra hosts permitidos', () => {
    expect(isSafeMediaUrl('https://media.tenor.com/abc.gif')).toBe(true);
    expect(isSafeMediaUrl('https://api.memegen.link/images/drake/a/b.jpg')).toBe(true);
    expect(isSafeMediaUrl('http://media.tenor.com/abc.gif')).toBe(false);
    expect(isSafeMediaUrl('https://evil.example/abc.gif')).toBe(false);
    expect(isSafeMediaUrl('javascript:alert(1)')).toBe(false);
  });

  it('busca GIFs en Tenor y descarta respuestas inseguras', async () => {
    const requests: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      requests.push(String(input));
      return new Response(
        JSON.stringify({
          results: [{ media_formats: { gif: { url: 'https://media.tenor.com/feliz.gif' } } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    const url = await searchTenorGif('feliz', { apiKey: 'clave', fetchImpl });
    expect(url).toBe('https://media.tenor.com/feliz.gif');
    expect(requests[0]).toContain('tenor.googleapis.com');
    expect(requests[0]).toContain('contentfilter=high');

    const unsafeFetch = (async () =>
      new Response(JSON.stringify({ results: [{ media_formats: { gif: { url: 'https://evil.example/x.gif' } } }] }), {
        status: 200,
      })) as typeof fetch;
    expect(await searchTenorGif('feliz', { apiKey: 'clave', fetchImpl: unsafeFetch })).toBeNull();
    expect(await searchTenorGif('feliz', { fetchImpl: unsafeFetch })).toBeNull();
  });

  it('devuelve null si Tenor falla sin romper la respuesta', async () => {
    const failing = (async () => {
      throw new Error('sin red');
    }) as typeof fetch;
    expect(await searchTenorGif('feliz', { apiKey: 'clave', fetchImpl: failing })).toBeNull();
  });
});
