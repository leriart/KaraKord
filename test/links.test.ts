import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import {
  extractUrls,
  fetchLinkPreview,
  fetchPublicResource,
  isBlockedIp,
} from '../src/actions/links.js';

const PUBLIC_IP = '93.184.216.34';

function publicLookup(address = PUBLIC_IP) {
  return vi.fn(async (_hostname: string) => [{ address, family: 4 }]);
}

function htmlResponse(
  body: string,
  options: { contentType?: string; status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(body, {
    status: options.status ?? 200,
    headers: {
      'content-type': options.contentType ?? 'text/html; charset=utf-8',
      ...options.headers,
    },
  });
}

function asFetch(fn: unknown): typeof fetch {
  return fn as typeof fetch;
}

describe('extraccion de URLs', () => {
  it('encuentra enlaces http/https y limpia la puntuacion de la frase', () => {
    const text =
      'Mira https://example.com/a?x=1, luego (http://foo.test/b). Y https://bar.test/c!';
    expect(extractUrls(text)).toEqual([
      'https://example.com/a?x=1',
      'http://foo.test/b',
      'https://bar.test/c',
    ]);
  });

  it('respeta el maximo, elimina duplicados e ignora esquemas no permitidos', () => {
    const text = [
      'https://a.test/1',
      'https://a.test/1',
      'https://b.test/2',
      'https://c.test/3',
      'https://d.test/4',
      'ftp://e.test/5',
      'example.com/sin-esquema',
    ].join(' ');
    expect(extractUrls(text)).toEqual(['https://a.test/1', 'https://b.test/2', 'https://c.test/3']);
    expect(extractUrls(text, 2)).toEqual(['https://a.test/1', 'https://b.test/2']);
    expect(extractUrls(text, 0)).toEqual([]);
    expect(extractUrls('sin enlaces')).toEqual([]);
  });
});

describe('bloqueo de direcciones SSRF', () => {
  it('reconoce rangos privados, loopback, link-local, metadata e IPv6 especiales', () => {
    const blocked = [
      '127.0.0.1',
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '169.254.169.254',
      '168.63.129.16',
      '100.100.100.200',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      'fe80::1',
      'fc00::1',
      '::ffff:192.168.0.1',
      'no-es-una-ip',
    ];
    for (const ip of blocked) expect(isBlockedIp(ip), ip).toBe(true);

    for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) {
      expect(isBlockedIp(ip), ip).toBe(false);
    }
  });

  it('no hace fetch de localhost, IPs privadas ni metadata', async () => {
    const urls = [
      'http://localhost/',
      'http://localhost:8080/',
      'http://127.0.0.1/',
      'http://127.1/',
      'http://2130706433/',
      'http://0x7f000001/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://10.0.0.1/',
      'http://10.255.255.255/',
      'http://192.168.1.25/',
      'http://192.168.255.255/',
      'http://172.16.0.1/',
      'http://172.31.255.255/',
    ];

    for (const url of urls) {
      const fetchImpl = vi.fn(async () => htmlResponse('<title>no</title>'));
      const result = await fetchLinkPreview(url, { fetchImpl: asFetch(fetchImpl) });
      expect(result.ok, url).toBe(false);
      expect(fetchImpl, url).not.toHaveBeenCalled();
    }
  });

  it('bloquea credenciales, puertos raros, nombres internos y esquemas invalidos', async () => {
    const cases = [
      'http://usuario:clave@example.com/',
      'https://example.com:8443/',
      'http://metadata.google.internal/',
      'http://metadata/',
      'http://casa.local/',
      'ftp://example.com/archivo',
      'file:///etc/passwd',
      'no es una url',
      'https://',
    ];
    for (const url of cases) {
      const lookup = publicLookup();
      const fetchImpl = vi.fn(async () => htmlResponse('<title>no</title>'));
      const result = await fetchLinkPreview(url, {
        lookup,
        fetchImpl: asFetch(fetchImpl),
      });
      expect(result.ok, url).toBe(false);
      expect(fetchImpl, url).not.toHaveBeenCalled();
      expect(lookup, url).not.toHaveBeenCalled();
    }
  });

  it('bloquea dominios que resuelven a una IP privada o mezclan rangos', async () => {
    const privateLookup = vi.fn(async () => [{ address: '10.0.0.5', family: 4 }]);
    const privateFetch = vi.fn(async () => htmlResponse('<title>no</title>'));
    const privateResult = await fetchLinkPreview('https://evil.example/', {
      lookup: privateLookup,
      fetchImpl: asFetch(privateFetch),
    });
    expect(privateResult.ok).toBe(false);
    expect(privateFetch).not.toHaveBeenCalled();

    const mixedLookup = vi.fn(async () => [
      { address: PUBLIC_IP, family: 4 },
      { address: '192.168.1.5', family: 4 },
    ]);
    const mixedFetch = vi.fn(async () => htmlResponse('<title>no</title>'));
    const mixedResult = await fetchLinkPreview('https://mixto.example/', {
      lookup: mixedLookup,
      fetchImpl: asFetch(mixedFetch),
    });
    expect(mixedResult.ok).toBe(false);
    expect(mixedFetch).not.toHaveBeenCalled();
  });

  it('falla cerrado si el DNS no responde o devuelve una direccion invalida', async () => {
    const failingLookup = vi.fn(async () => {
      throw new Error('ENOTFOUND');
    });
    const fetchImpl = vi.fn(async () => htmlResponse('<title>no</title>'));
    const result = await fetchLinkPreview('https://no-existe.example/', {
      lookup: failingLookup,
      fetchImpl: asFetch(fetchImpl),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('resolver');
    expect(fetchImpl).not.toHaveBeenCalled();

    const invalidLookup = vi.fn(async () => [{ address: 'no-es-ip', family: 4 }]);
    const invalidResult = await fetchLinkPreview('https://raro.example/', {
      lookup: invalidLookup,
      fetchImpl: asFetch(fetchImpl),
    });
    expect(invalidResult.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('lectura y metadatos de enlaces', () => {
  it('extrae title, description, siteName, og:image https y texto sin HTML', async () => {
    const page = `<!doctype html>
<html>
  <head>
    <title>Titulo del documento</title>
    <meta property="og:title" content="Título &amp; más" />
    <meta property="og:description" content="Una descripción breve" />
    <meta property="og:site_name" content="Ejemplo" />
    <meta property="og:image" content="/img/portada.png" />
    <meta name="twitter:image" content="http://insecure.example/x.png" />
  </head>
  <body>
    <script>alert('no se ejecuta')</script>
    <style>body { color: red }</style>
    <h1>Hola</h1>
    <p>Texto &amp; cuerpo.</p>
  </body>
</html>`;
    const lookup = publicLookup();
    const fetchImpl = vi.fn(async () => htmlResponse(page));
    const result = await fetchLinkPreview('https://example.com/nota', {
      lookup,
      fetchImpl: asFetch(fetchImpl),
    });

    expect(result.ok).toBe(true);
    expect(result.url).toBe('https://example.com/nota');
    expect(result.title).toBe('Título & más');
    expect(result.description).toBe('Una descripción breve');
    expect(result.siteName).toBe('Ejemplo');
    expect(result.image).toBe('https://example.com/img/portada.png');
    expect(result.text).toContain('Hola');
    expect(result.text).toContain('Texto & cuerpo.');
    expect(result.text).not.toContain('alert');
    expect(result.text).not.toContain('color: red');
    expect(lookup).toHaveBeenCalledWith('example.com');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const requested = String((fetchImpl.mock.calls[0] as unknown[])[0]);
    expect(requested).toBe('https://example.com/nota');
  });

  it('descarta imagenes http y acepta text/plain sin interpretar HTML', async () => {
    const onlyHttpImage = await fetchLinkPreview('https://example.com/', {
      lookup: publicLookup(),
      fetchImpl: asFetch(
        vi.fn(async () =>
          htmlResponse('<meta property="og:image" content="http://cdn.example/a.png"><p>x</p>')),
      ),
    });
    expect(onlyHttpImage.ok).toBe(true);
    expect(onlyHttpImage.image).toBeUndefined();

    const plain = await fetchLinkPreview('https://example.com/plain', {
      lookup: publicLookup(),
      fetchImpl: asFetch(vi.fn(async () => htmlResponse('Hola   mundo\nsegunda', { contentType: 'text/plain' }))),
    });
    expect(plain).toEqual({
      ok: true,
      url: 'https://example.com/plain',
      text: 'Hola mundo segunda',
    });
  });

  it('rechaza content-types no permitidos y respuestas vacias', async () => {
    const json = await fetchLinkPreview('https://example.com/datos', {
      lookup: publicLookup(),
      fetchImpl: asFetch(vi.fn(async () => htmlResponse('{"a":1}', { contentType: 'application/json' }))),
    });
    expect(json.ok).toBe(false);
    expect(json.error).toContain('content-type');

    const binary = await fetchLinkPreview('https://example.com/img', {
      lookup: publicLookup(),
      fetchImpl: asFetch(vi.fn(async () => htmlResponse('x', { contentType: 'image/png' }))),
    });
    expect(binary.ok).toBe(false);

    const empty = await fetchLinkPreview('https://example.com/vacio', {
      lookup: publicLookup(),
      fetchImpl: asFetch(vi.fn(async () => htmlResponse(''))),
    });
    expect(empty.ok).toBe(false);
    expect(empty.error).toContain('vacia');
  });

  it('corta por limite de bytes tanto por content-length como en streaming', async () => {
    const declared = await fetchLinkPreview('https://example.com/grande', {
      lookup: publicLookup(),
      fetchImpl: asFetch(
        vi.fn(async () =>
          htmlResponse('<p>ok</p>', { headers: { 'content-length': '1000' } })),
      ),
      maxBytes: 10,
    });
    expect(declared.ok).toBe(false);
    expect(declared.error).toContain('demasiado grande');

    const streamed = await fetchLinkPreview('https://example.com/grande', {
      lookup: publicLookup(),
      fetchImpl: asFetch(vi.fn(async () => htmlResponse(`<p>${'x'.repeat(200)}</p>`))),
      maxBytes: 20,
    });
    expect(streamed.ok).toBe(false);
    expect(streamed.error).toContain('demasiado grande');
  });

  it('aplica timeout aunque el fetch inyectado ignore la senal', async () => {
    const fetchImpl = vi.fn(() => new Promise<Response>(() => undefined));
    const started = Date.now();
    const result = await fetchLinkPreview('https://example.com/lento', {
      lookup: publicLookup(),
      fetchImpl: asFetch(fetchImpl),
      timeoutMs: 25,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('valida cada salto de redireccion antes de seguirlo', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1/secreto' },
      }),
    );
    const result = await fetchLinkPreview('https://example.com/redirige', {
      lookup: publicLookup(),
      fetchImpl: asFetch(fetchImpl),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('no permitida');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('sigue redirecciones publicas y actualiza la url final', async () => {
    const lookup = publicLookup();
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('example.com')) {
        return new Response(null, {
          status: 301,
          headers: { location: 'https://example.org/final' },
        });
      }
      return htmlResponse('<title>Final</title><p>destino</p>');
    });
    const result = await fetchLinkPreview('https://example.com/inicio', {
      lookup,
      fetchImpl: asFetch(fetchImpl),
    });
    expect(result.ok).toBe(true);
    expect(result.url).toBe('https://example.org/final');
    expect(result.title).toBe('Final');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});

describe('fetchPublicResource: politica SSRF reutilizable', () => {
  it('rechaza esquemas no http/https, credenciales y puertos no estandar antes de descargar', async () => {
    const cases = [
      'file:///etc/passwd',
      'data:text/html,<h1>hola</h1>',
      'ftp://example.com/archivo',
      'https://usuario:clave@example.com/',
      'https://example.com:8443/recurso',
    ];
    for (const url of cases) {
      const fetchImpl = vi.fn(async () => htmlResponse('<title>no</title>'));
      const result = await fetchPublicResource(url, {
        lookup: publicLookup(),
        fetchImpl: asFetch(fetchImpl),
      });
      expect(result.ok, url).toBe(false);
      expect(fetchImpl, url).not.toHaveBeenCalled();
    }

    const allowed = await fetchPublicResource('https://example.com:8443/recurso', {
      lookup: publicLookup(),
      fetchImpl: asFetch(vi.fn(async () => htmlResponse('<p>ok</p>'))),
      allowedPorts: [8443],
    });
    expect(allowed.ok).toBe(true);
  });

  it('bloquea hosts que resuelven a loopback, privadas, link-local o metadata', async () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.7', '169.254.169.254', '::1', 'fe80::1']) {
      const fetchImpl = vi.fn(async () => htmlResponse('<title>no</title>'));
      const result = await fetchPublicResource('https://interno.example/', {
        lookup: vi.fn(async () => [{ address, family: address.includes(':') ? 6 : 4 }]),
        fetchImpl: asFetch(fetchImpl),
      });
      expect(result.ok, address).toBe(false);
      expect(result.error, address).toContain('no permitida');
      expect(fetchImpl, address).not.toHaveBeenCalled();
    }
  });

  it('falla cerrado si el DNS no resuelve', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse('<title>no</title>'));
    const result = await fetchPublicResource('https://no-existe.example/', {
      lookup: vi.fn(async () => {
        throw new Error('ENOTFOUND');
      }),
      fetchImpl: asFetch(fetchImpl),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('resolver');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('revalida cada redireccion y corta en metadata sin pedirla', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('inicio.example')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://169.254.169.254/latest/meta-data/' },
        });
      }
      return htmlResponse('<title>no deberia</title>');
    });
    const result = await fetchPublicResource('https://inicio.example/redirige', {
      lookup: publicLookup(),
      fetchImpl: asFetch(fetchImpl),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('no permitida');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('bloquea redirecciones a esquemas file/data y limita los saltos', async () => {
    const fileRedirect = await fetchPublicResource('https://example.com/archivo', {
      lookup: publicLookup(),
      fetchImpl: asFetch(
        vi.fn(async () => new Response(null, { status: 302, headers: { location: 'file:///etc/passwd' } })),
      ),
    });
    expect(fileRedirect.ok).toBe(false);
    expect(fileRedirect.error).toContain('esquema');

    let calls = 0;
    const loopFetch = vi.fn(async () => {
      calls += 1;
      return new Response(null, { status: 302, headers: { location: `/salto-${calls}` } });
    });
    const loop = await fetchPublicResource('https://example.com/inicio', {
      lookup: publicLookup(),
      fetchImpl: asFetch(loopFetch),
      maxRedirects: 1,
    });
    expect(loop.ok).toBe(false);
    expect(loop.error).toContain('demasiadas');
    expect(loopFetch).toHaveBeenCalledTimes(2);
  });

  it('sigue redirecciones reales contra un servidor local y revalida cada salto', async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '');
      if (request.url === '/inicio') {
        response.writeHead(302, { location: 'https://169.254.169.254/latest/meta-data/' });
        response.end();
        return;
      }
      if (request.url === '/a') {
        response.writeHead(302, { location: '/b' });
        response.end();
        return;
      }
      if (request.url === '/b' || request.url === '/final') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end('<title>Destino</title><p>contenido</p>');
        return;
      }
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('no');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    // El fetch real va al servidor local; la validacion sigue viendo un host
    // publico con DNS inyectado, como en un doble de pruebas.
    const proxyFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const original = new URL(String(input));
      const target = new URL(original.pathname + original.search, `http://127.0.0.1:${port}`);
      return fetch(target, init);
    }) as typeof fetch;

    try {
      const blocked = await fetchPublicResource('https://public.test/inicio', {
        lookup: publicLookup(),
        fetchImpl: proxyFetch,
        protocols: ['https:'],
      });
      expect(blocked.ok).toBe(false);
      expect(blocked.error).toContain('no permitida');
      expect(requests).toEqual(['/inicio']);

      const followed = await fetchPublicResource('https://public.test/a', {
        lookup: publicLookup(),
        fetchImpl: proxyFetch,
        protocols: ['https:'],
      });
      expect(followed.ok).toBe(true);
      expect(followed.redirected).toBe(true);
      expect(followed.url).toBe('https://public.test/b');
      expect(followed.contentType).toBe('text/html');
      expect(new TextDecoder().decode(followed.body)).toContain('Destino');
      expect(requests).toEqual(['/inicio', '/a', '/b']);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});

describe('metadatos de imagen seguros', () => {
  it('descarta og:image cuando el host resuelve a la red privada o es local', async () => {
    const lookup = vi.fn(async (hostname: string) =>
      hostname === 'example.com'
        ? [{ address: PUBLIC_IP, family: 4 }]
        : [{ address: '10.0.0.7', family: 4 }],
    );
    const page = [
      '<title>Nota</title>',
      '<meta property="og:image" content="https://interno.example/foto.png" />',
      '<meta name="twitter:image" content="https://metadata.google.internal/x.png" />',
    ].join('');
    const result = await fetchLinkPreview('https://example.com/nota', {
      lookup,
      fetchImpl: asFetch(vi.fn(async () => htmlResponse(page))),
    });

    expect(result.ok).toBe(true);
    expect(result.image).toBeUndefined();
  });
});
