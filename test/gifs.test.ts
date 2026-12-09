import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GifService,
  LocalGifLibrary,
  downloadGif,
  findGif,
  listLocalGifs,
  searchOpenverseGifs,
} from '../src/actions/gifs.js';

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 as const }];

const tempDirs: string[] = [];

async function tempDir(prefix = 'karakord-gifs-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

function gifBytes(version: 'GIF87a' | 'GIF89a' = 'GIF89a', size = 48): Buffer {
  const buffer = Buffer.alloc(size, 0);
  buffer.write(version, 0, 'ascii');
  return buffer;
}

function gifBody(version: 'GIF87a' | 'GIF89a' = 'GIF89a', size = 48): ArrayBuffer {
  const bytes = Uint8Array.from(gifBytes(version, size));
  return bytes.buffer as ArrayBuffer;
}

function asFetch(
  fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return fn as unknown as typeof fetch;
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('biblioteca local de GIFs', () => {
  it('puntua tags, titulo y nombre de archivo, y lista el repertorio', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'baile-feliz.gif'), gifBytes());
    await writeFile(join(dir, 'gato.gif'), gifBytes('GIF87a'));
    await writeFile(join(dir, 'notas.txt'), 'no es un gif');
    await writeFile(
      join(dir, 'index.json'),
      JSON.stringify([
        {
          file: 'baile-feliz.gif',
          tags: ['baile', 'feliz', 'fiesta'],
          title: 'Baile feliz',
          attribution: 'Ada',
          license: 'CC0',
        },
        { file: 'gato.gif', tags: ['gato', 'michi'] },
      ]),
      'utf8',
    );

    const library = new LocalGifLibrary({ dir });
    const byTag = await library.search('fiesta');
    expect(byTag).not.toBeNull();
    expect(byTag?.file).toBe('baile-feliz.gif');
    expect(byTag?.path).toBe(join(dir, 'baile-feliz.gif'));
    expect(byTag?.title).toBe('Baile feliz');
    expect(byTag?.attribution).toBe('Ada');
    expect(byTag?.license).toBe('CC0');
    expect(byTag?.score).toBeGreaterThan(0);
    expect((await library.search('BAILE'))?.file).toBe('baile-feliz.gif');
    expect(await library.search('perro')).toBeNull();
    expect(await library.search('')).toBeNull();

    const listed = await library.list();
    expect(listed.map((entry) => entry.file)).toEqual(['baile-feliz.gif', 'gato.gif']);
    expect(await listLocalGifs({ dir })).toHaveLength(2);
  });

  it('usa los nombres de archivo como tags cuando no hay index', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'gato-bailarin.GIF'), gifBytes());
    await writeFile(join(dir, 'otro.gif'), gifBytes());

    const library = new LocalGifLibrary({ dir });
    const entry = (await library.list()).find((item) => item.file === 'gato-bailarin.GIF');
    expect(entry?.tags).toEqual(expect.arrayContaining(['gato', 'bailarin']));
    expect((await library.search('bailarin'))?.file).toBe('gato-bailarin.GIF');
  });
});

describe('Openverse', () => {
  it('construye la consulta y filtra resultados no GIF, http, duplicados y NSFW', async () => {
    const requests: Array<{ url: URL; userAgent: string }> = [];
    const fetchImpl = asFetch(async (input, init) => {
      const url = new URL(String(input));
      const headers = (init?.headers ?? {}) as Record<string, string>;
      requests.push({ url, userAgent: headers['user-agent'] ?? '' });
      return jsonResponse({
        results: [
          {
            id: 1,
            url: 'https://cdn.example.com/feliz.gif',
            thumbnail: 'https://cdn.example.com/feliz.jpg',
            title: 'Gato feliz',
            creator: 'Ana',
            license: 'cc-by',
            foreign_landing_url: 'https://example.com/post',
            tags: [{ name: 'gato' }, { name: 'feliz' }],
          },
          { url: 'http://cdn.example.com/inseguro.gif', title: 'http' },
          { url: 'https://cdn.example.com/no-es-gif.png', title: 'png' },
          { url: 'https://cdn.example.com/maduro.gif', title: 'mature content' },
          { url: 'https://cdn.example.com/nsfw.gif', title: 'gatito', tags: ['nsfw'] },
          { url: 'https://cdn.example.com/adulto.gif', title: 'Contenido adulto' },
          { url: 'https://cdn.example.com/feliz.gif', title: 'duplicado' },
        ],
      });
    });

    const results = await searchOpenverseGifs('gato feliz', { fetchImpl });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      url: 'https://cdn.example.com/feliz.gif',
      thumbnail: 'https://cdn.example.com/feliz.jpg',
      title: 'Gato feliz',
      creator: 'Ana',
      license: 'cc-by',
      landingUrl: 'https://example.com/post',
      tags: ['gato', 'feliz'],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.origin + requests[0]?.url.pathname).toBe(
      'https://api.openverse.org/v1/images/',
    );
    expect(requests[0]?.url.searchParams.get('q')).toBe('gato feliz');
    expect(requests[0]?.url.searchParams.get('extension')).toBe('gif');
    expect(requests[0]?.url.searchParams.get('page_size')).toBe('10');
    expect(requests[0]?.url.searchParams.get('license_type')).toBe('all-cc');
    expect(requests[0]?.userAgent).toMatch(/KaraKord/);
  });

  it('devuelve lista vacia si la API falla o responde HTML', async () => {
    expect(
      await searchOpenverseGifs('gato', {
        fetchImpl: asFetch(async () => {
          throw new Error('sin red');
        }),
      }),
    ).toEqual([]);
    expect(
      await searchOpenverseGifs('gato', {
        fetchImpl: asFetch(async () => new Response('<html>no</html>', { status: 200 })),
      }),
    ).toEqual([]);
    expect(
      await searchOpenverseGifs('gato', {
        fetchImpl: asFetch(async () => new Response('error', { status: 500 })),
      }),
    ).toEqual([]);
  });
});

describe('GifService', () => {
  it('prefiere la biblioteca local sin tocar la red', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'fiesta.gif'), gifBytes());
    await writeFile(
      join(dir, 'index.json'),
      JSON.stringify([
        {
          file: 'fiesta.gif',
          tags: ['fiesta'],
          attribution: 'Ada',
          license: 'CC-BY',
        },
      ]),
    );
    const fetchImpl = vi.fn(async () => {
      throw new Error('no deberia llamarse');
    });

    const service = new GifService({
      dir,
      cacheDir: await tempDir(),
      lookup: publicLookup,
      fetchImpl: asFetch(fetchImpl),
    });
    const result = await service.find('fiesta');
    expect(result).toMatchObject({
      source: 'local',
      path: join(dir, 'fiesta.gif'),
      title: 'Fiesta',
      attribution: 'Ada',
      license: 'CC-BY',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('descarga un GIF valido de Openverse y deduplica consultas y descargas', async () => {
    const localDir = await tempDir();
    const cacheDir = await tempDir();
    const calls: string[] = [];
    const fetchImpl = asFetch(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('https://api.openverse.org/')) {
        return jsonResponse({
          results: [
            {
              url: 'https://cdn.example.com/feliz.gif',
              title: 'Gato feliz',
              creator: 'Ana',
              license: 'cc-by',
            },
          ],
        });
      }
      return new Response(gifBody('GIF89a', 64), {
        status: 200,
        headers: { 'content-type': 'image/gif' },
      });
    });

    const service = new GifService({ dir: localDir, cacheDir, lookup: publicLookup, fetchImpl });
    const first = await service.find('gato feliz');
    expect(first).toMatchObject({
      source: 'openverse',
      title: 'Gato feliz',
      attribution: 'Ana',
      license: 'cc-by',
      url: 'https://cdn.example.com/feliz.gif',
    });
    expect(first?.path && existsSync(first.path)).toBe(true);
    const bytes = await readFile(first?.path ?? '');
    expect(bytes.subarray(0, 6).toString('ascii')).toBe('GIF89a');

    const second = await service.find('gato feliz');
    expect(second?.path).toBe(first?.path);
    expect(calls).toHaveLength(2);
    expect(calls.filter((url) => url.endsWith('feliz.gif'))).toHaveLength(1);
  });

  it('cae a Openverse si no hay coincidencia local', async () => {
    const localDir = await tempDir();
    const cacheDir = await tempDir();
    const fetchImpl = asFetch(async (input) => {
      if (String(input).startsWith('https://api.openverse.org/')) {
        return jsonResponse({
          results: [{ url: 'https://cdn.example.com/remoto.gif', title: 'Remoto' }],
        });
      }
      return new Response(gifBody(), {
        status: 200,
        headers: { 'content-type': 'image/gif' },
      });
    });

    const result = await findGif('baile', { dir: localDir, cacheDir, lookup: publicLookup, fetchImpl });
    expect(result?.source).toBe('openverse');
    expect(result?.title).toBe('Remoto');
    expect(result?.path && existsSync(result.path)).toBe(true);
  });

  it('rechaza GIFs invalidos, content-type incorrecto y tamano excedido', async () => {
    const cacheDir = await tempDir();
    const url = 'https://cdn.example.com/candidato.gif';
    const invalidMagic = await downloadGif(url, {
      cacheDir,
      lookup: publicLookup,
      fetchImpl: asFetch(async () =>
        new Response('<html>no soy un gif</html>', {
          status: 200,
          headers: { 'content-type': 'image/gif' },
        }),
      ),
    });
    expect(invalidMagic).toBeNull();

    const invalidType = await downloadGif(url, {
      cacheDir,
      lookup: publicLookup,
      fetchImpl: asFetch(async () =>
        new Response(gifBody(), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      ),
    });
    expect(invalidType).toBeNull();

    const tooLarge = await downloadGif(url, {
      cacheDir,
      maxBytes: 16,
      fetchImpl: asFetch(async () =>
        new Response(gifBody('GIF89a', 64), {
          status: 200,
          headers: { 'content-type': 'image/gif' },
        }),
      ),
    });
    expect(tooLarge).toBeNull();

    const declaredLarge = await downloadGif(url, {
      cacheDir,
      maxBytes: 16,
      fetchImpl: asFetch(async () =>
        new Response(gifBody('GIF89a', 8), {
          status: 200,
          headers: { 'content-type': 'image/gif', 'content-length': '9999' },
        }),
      ),
    });
    expect(declaredLarge).toBeNull();
  });

  it('devuelve null si Openverse falla o solo devuelve contenido sensible', async () => {
    const localDir = await tempDir();
    const cacheDir = await tempDir();
    const failing = new GifService({
      dir: localDir,
      cacheDir,
      lookup: publicLookup,
      fetchImpl: asFetch(async () => {
        throw new Error('caida');
      }),
    });
    expect(await failing.find('gato')).toBeNull();

    const onlyNsfw = new GifService({
      dir: localDir,
      cacheDir,
      lookup: publicLookup,
      fetchImpl: asFetch(async () =>
        jsonResponse({
          results: [
            {
              url: 'https://cdn.example.com/nsfw.gif',
              title: 'NSFW',
              mature: true,
              tags: ['adult'],
            },
          ],
        }),
      ),
    });
    expect(await onlyNsfw.find('gato')).toBeNull();
  });

  it('rechaza URLs privadas o locales sin hacer fetch', async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response(gifBytes().buffer as ArrayBuffer, {
        status: 200,
        headers: { 'content-type': 'image/gif' },
      });
    }) as unknown as typeof fetch;
    for (const url of [
      'https://127.0.0.1/a.gif',
      'https://localhost/a.gif',
      'https://[::1]/a.gif',
      'https://169.254.169.254/latest/meta-data.gif',
      'http://10.0.0.1/a.gif',
    ]) {
      expect(await downloadGif(url, { fetchImpl })).toBeNull();
    }
    expect(called).toBe(false);
  });
});
