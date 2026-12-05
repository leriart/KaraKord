import { describe, expect, it, vi } from 'vitest';
import {
  WebSearchService,
  duckduckgoEndpoint,
  formatWebSearchContext,
  parseDuckDuckGoResults,
  searchEndpoint,
  type WebSearchConfig,
} from '../src/actions/webSearch.js';

function config(overrides: Partial<WebSearchConfig> = {}): WebSearchConfig {
  return {
    enabled: true,
    provider: 'searxng',
    url: 'http://127.0.0.1:8888',
    duckduckgoUrl: 'https://r.jina.ai/http://duckduckgo.com/html/',
    maxResults: 5,
    language: 'es',
    safeSearch: 1,
    timeRange: '',
    category: 'general',
    timeoutMs: 3_000,
    ...overrides,
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

describe('cliente SearXNG', () => {
  it('consulta /search en JSON y normaliza resultados', async () => {
    const calls: URL[] = [];
    const fetchImpl = vi.fn(async (input: URL | RequestInfo) => {
      calls.push(input as URL);
      return jsonResponse({
        results: [
          {
            title: '<b>Node</b> 24 &amp; LTS',
            url: 'https://nodejs.org/es',
            content: 'Descarga <b>Node</b>',
            engine: 'duckduckgo',
            publishedDate: '2026-11-01T00:00:00Z',
          },
          { title: 'Duplicado', url: 'https://nodejs.org/es', content: 'x' },
          { title: 'Esquema no permitido', url: 'file:///etc/passwd' },
        ],
        answers: [{ answer: 'Node 24 es la versión LTS.' }],
      });
    });

    const service = new WebSearchService({
      getConfig: () => config(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const result = await service.search({
      query: 'última versión de node',
      limit: 4,
      timeRange: 'month',
      category: 'news',
    });

    expect(result.ok).toBe(true);
    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toMatchObject({
      title: 'Node 24 & LTS',
      url: 'https://nodejs.org/es',
      snippet: 'Descarga Node',
      engine: 'duckduckgo',
      publishedAt: '2026-11-01T00:00:00Z',
    });
    expect(result.answers).toEqual(['Node 24 es la versión LTS.']);

    const url = calls[0];
    expect(url).toBeDefined();
    expect(url?.pathname).toBe('/search');
    expect(url?.searchParams.get('format')).toBe('json');
    expect(url?.searchParams.get('q')).toBe('última versión de node');
    expect(url?.searchParams.get('time_range')).toBe('month');
    expect(url?.searchParams.get('categories')).toBe('news');
    expect(url?.searchParams.get('safesearch')).toBe('1');
    expect(url?.searchParams.get('language')).toBe('es');
  });

  it('no hace red si está desactivada o falta la URL', async () => {
    const fetchImpl = vi.fn();
    const disabled = new WebSearchService({
      getConfig: () => config({ enabled: false }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const withoutUrl = new WebSearchService({
      getConfig: () => config({ url: '' }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(disabled.search({ query: 'hola' })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('desactivada'),
    });
    await expect(withoutUrl.search({ query: 'hola' })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('URL'),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('explica cómo activar JSON cuando SearXNG responde 403', async () => {
    const service = new WebSearchService({
      getConfig: () => config(),
      fetchImpl: (async () =>
        new Response('forbidden', { status: 403 })) as unknown as typeof fetch,
    });
    const result = await service.search({ query: 'hola' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('403');
    expect(result.error).toContain('json');
  });

  it('detecta una respuesta que no es JSON', async () => {
    const service = new WebSearchService({
      getConfig: () => config(),
      fetchImpl: (async () =>
        new Response('<html>no json</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })) as unknown as typeof fetch,
    });
    const result = await service.search({ query: 'hola' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('JSON');
  });

  it('cachea consultas idénticas durante el TTL', async () => {
    let now = 1_000;
    const fetchImpl = vi.fn(async () => jsonResponse({ results: [] }));
    const service = new WebSearchService({
      getConfig: () => config(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      cacheTtlMs: 1_000,
      now: () => now,
    });

    const first = await service.search({ query: 'node', limit: 3 });
    const second = await service.search({ query: 'node', limit: 3 });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    now += 1_001;
    await service.search({ query: 'node', limit: 3 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('cliente DuckDuckGo', () => {
  const markdown = `Title: Ice Nine Kills\n\n## [ICE NINE KILLS Announce A Very Vicious Christmas EP - BraveWords](https://duckduckgo.com/l/?uddg=https%3A%2F%2Fbravewords.com%2Fnews%2Fep%2F&rut=abc)\n\n[![Image 1](https://external-content.duckduckgo.com/ip3/bravewords.com.ico)](https://duckduckgo.com/l/?uddg=https%3A%2F%2Fbravewords.com%2Fnews%2Fep%2F&rut=abc)\n\n[bravewords.com/news/ep/](https://duckduckgo.com/l/?uddg=https%3A%2F%2Fbravewords.com%2Fnews%2Fep%2F&rut=abc)\n\n[The band announced **A Very Vicious Christmas** for 2026.](https://duckduckgo.com/l/?uddg=https%3A%2F%2Fbravewords.com%2Fnews%2Fep%2F&rut=abc)\n\n## [Second result](https://example.com/second)\n\nUn segundo resultado con suficiente texto para el resumen.\n`;

  it('consulta el lector de DuckDuckGo y decodifica los enlaces uddg', async () => {
    const calls: URL[] = [];
    const service = new WebSearchService({
      getConfig: () => config({ provider: 'duckduckgo' }),
      fetchImpl: (async (input: URL | RequestInfo) => {
        calls.push(input as URL);
        return new Response(markdown, {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }) as unknown as typeof fetch,
    });
    const result = await service.search({ query: 'Ice Nine Kills EP', limit: 2 });
    expect(result.ok).toBe(true);
    expect(result.results).toHaveLength(2);
    expect(result.results[0]).toMatchObject({
      title: 'ICE NINE KILLS Announce A Very Vicious Christmas EP - BraveWords',
      url: 'https://bravewords.com/news/ep/',
      snippet: 'The band announced A Very Vicious Christmas for 2026.',
      engine: 'duckduckgo',
    });
    expect(result.results[1]?.url).toBe('https://example.com/second');
    expect(calls[0]?.hostname).toBe('r.jina.ai');
    expect(calls[0]?.searchParams.get('q')).toBe('Ice Nine Kills EP');
  });

  it('en modo auto cae a SearXNG si DuckDuckGo no da resultados', async () => {
    const calls: string[] = [];
    const service = new WebSearchService({
      getConfig: () => config({ provider: 'auto' }),
      fetchImpl: (async (input: URL | RequestInfo) => {
        const url = String(input);
        calls.push(url);
        if (url.includes('r.jina.ai')) {
          return new Response('sin resultados', { status: 200 });
        }
        return jsonResponse({
          results: [{ title: 'SearXNG result', url: 'https://example.org/searx' }],
        });
      }) as unknown as typeof fetch,
    });
    const result = await service.search({ query: 'algo actual' });
    expect(result.ok).toBe(true);
    expect(result.results[0]?.url).toBe('https://example.org/searx');
    expect(calls.some((url) => url.includes('127.0.0.1:8888'))).toBe(true);
  });

  it('extrae títulos y URLs del Markdown sin duplicados', () => {
    expect(parseDuckDuckGoResults(markdown, 5)).toHaveLength(2);
  });
});

describe('URL del endpoint SearXNG', () => {
  it('añade /search sin duplicarlo y conserva subrutas', () => {
    expect(searchEndpoint('http://127.0.0.1:8888')?.pathname).toBe('/search');
    expect(searchEndpoint('http://127.0.0.1:8888/')?.pathname).toBe('/search');
    expect(searchEndpoint('https://example.com/searx/')?.pathname).toBe('/searx/search');
    expect(searchEndpoint('https://example.com/searx/search')?.pathname).toBe('/searx/search');
  });

  it('rechaza esquemas y credenciales no permitidos', () => {
    expect(searchEndpoint('ftp://example.com')).toBeNull();
    expect(searchEndpoint('https://user:pass@example.com')).toBeNull();
    expect(searchEndpoint('')).toBeNull();
  });

  it('construye la consulta de DuckDuckGo con fecha y safesearch', () => {
    const url = duckduckgoEndpoint(
      'https://r.jina.ai/http://duckduckgo.com/html/',
      'Ice Nine Kills',
      'month',
      1,
      'news',
    );
    expect(url?.hostname).toBe('r.jina.ai');
    expect(url?.searchParams.get('q')).toBe('Ice Nine Kills');
    expect(url?.searchParams.get('df')).toBe('m');
    expect(url?.searchParams.get('kp')).toBe('1');
    expect(url?.searchParams.get('iar')).toBe('news');
  });
});

describe('contexto de búsqueda para el modelo', () => {
  it('incluye títulos, URLs y fragmentos', () => {
    const context = formatWebSearchContext({
      ok: true,
      query: 'node',
      answers: ['Node 24 es LTS.'],
      results: [
        { title: 'Node.js', url: 'https://nodejs.org', snippet: 'JavaScript runtime' },
      ],
    });
    expect(context).toContain('Node 24 es LTS.');
    expect(context).toContain('Node.js');
    expect(context).toContain('https://nodejs.org');
    expect(context).toContain('JavaScript runtime');
  });

  it('deja claro cuándo la búsqueda falló', () => {
    const context = formatWebSearchContext({
      ok: false,
      query: 'node',
      results: [],
      answers: [],
      error: 'timeout',
    });
    expect(context).toContain('falló');
    expect(context).toContain('timeout');
    expect(context).toContain('No inventes');
  });
});
