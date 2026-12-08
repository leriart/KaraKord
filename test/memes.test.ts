import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LocalMemeLibrary,
  MEME_TEMPLATES,
  MemeService,
  buildMemeUrl,
  escapeDrawText,
  type MemeRunner,
} from '../src/actions/memes.js';

const tempDirs: string[] = [];

async function tempDir(prefix = 'karakord-memes-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('URLs de memegen', () => {
  it('construye una URL valida con plantilla permitida', () => {
    const url = buildMemeUrl({
      template: 'drake',
      topText: '¿lo hago?',
      bottomText: 'ya está hecho',
    });
    expect(url).toContain('https://api.memegen.link/images/drake/');
    expect(url).toContain('lo_hago~q');
    expect(url).toContain('ya_est%C3%A1_hecho');
    expect(url).toContain('width=800');
    expect(buildMemeUrl({ template: 'success', topText: 'bien', bottomText: '' })).toContain(
      '/success/',
    );
    expect(MEME_TEMPLATES).toContain('success');
  });

  it('rechaza plantillas invalidas y textos vacios', () => {
    expect(buildMemeUrl({ template: 'no-existe', topText: 'a', bottomText: 'b' })).toBeNull();
    expect(buildMemeUrl({ template: 'drake', topText: '  ', bottomText: '' })).toBeNull();
    expect(buildMemeUrl(null)).toBeNull();
  });

  it('escapa caracteres especiales y limita a 120 por linea', () => {
    const url = buildMemeUrl({
      template: 'drake',
      topText: "100% & <x> / \\ it's",
      bottomText: 'a_b-c',
    });
    expect(url).toContain("100~p_~a_~lx~g_~s_~b_it''s");
    expect(url).toContain('a__b--c');

    const long = buildMemeUrl({ template: 'drake', topText: 'a'.repeat(200), bottomText: '' });
    expect(long).toContain('a'.repeat(120));
    expect(long).not.toContain('a'.repeat(121));

    const escaped = escapeDrawText("a:b, 100% it's [x]");
    expect(escaped).toContain('a\\:b');
    expect(escaped).toContain('100\\%');
    expect(escaped).toContain("it\\'s");
    expect(escaped).toContain('\\[x\\]');
  });
});

describe('biblioteca local de memes', () => {
  it('encuentra plantillas por id, archivo o tag', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'drake.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(join(dir, 'otra.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
    await writeFile(
      join(dir, 'index.json'),
      JSON.stringify([
        { id: 'drake', file: 'drake.png', tags: ['reaccion', 'comparar'] },
        { id: 'otra', file: 'otra.jpg', tags: ['random'] },
      ]),
      'utf8',
    );

    const library = new LocalMemeLibrary({ dir });
    expect((await library.find('drake'))?.file).toBe('drake.png');
    expect((await library.find('comparar'))?.id).toBe('drake');
    expect((await library.find('drake.png'))?.id).toBe('drake');
    expect(await library.find('no-existe')).toBeNull();
    expect((await library.list()).map((entry) => entry.id)).toEqual(['drake', 'otra']);
  });

  it('usa los nombres de archivo si no hay index', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'gato-serio.png'), Buffer.from([0x89, 0x50]));
    const library = new LocalMemeLibrary({ dir });
    const match = await library.find('gato-serio');
    expect(match?.id).toBe('gato-serio');
    expect(match?.tags).toEqual(expect.arrayContaining(['gato', 'serio']));
  });
});

describe('MemeService', () => {
  it('devuelve una URL de memegen cuando no hay plantilla local', async () => {
    const localDir = await tempDir();
    const result = await new MemeService({ localDir }).create({
      template: 'drake',
      topText: 'hola',
      bottomText: 'chau',
    });
    expect(result).toMatchObject({ kind: 'url', source: 'memegen', template: 'drake' });
    expect(result?.url).toContain('https://api.memegen.link/images/drake/');

    const staticResult = await MemeService.create(
      { template: 'success', topText: 'bien', bottomText: '' },
      { allowLocal: false },
    );
    expect(staticResult?.kind).toBe('url');
    expect(staticResult?.url).toContain('/success/');
  });

  it('devuelve null con plantilla invalida o texto vacio', async () => {
    const localDir = await tempDir();
    const service = new MemeService({ localDir });
    expect(await service.create({ template: 'no-existe', topText: 'a', bottomText: 'b' })).toBeNull();
    expect(await service.create({ template: 'drake', topText: ' ', bottomText: '' })).toBeNull();
    expect(await service.create(null)).toBeNull();
  });

  it('renderiza una plantilla local con runner fake y reutiliza la cache', async () => {
    const templatesDir = await tempDir();
    const cacheDir = await tempDir();
    await writeFile(join(templatesDir, 'drake.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(
      join(templatesDir, 'index.json'),
      JSON.stringify([{ id: 'drake', file: 'drake.png', tags: ['reaccion'] }]),
    );

    const calls: Array<{ bin: string; args: string[] }> = [];
    const textContents: string[][] = [];
    const runner: MemeRunner = async (bin, args) => {
      calls.push({ bin, args });
      const textFiles = args
        .flatMap((arg) => [...arg.matchAll(/textfile='([^']+)'/g)].map((match) => match[1]))
        .filter((path): path is string => Boolean(path));
      textContents.push(await Promise.all(textFiles.map((path) => readFile(path, 'utf8'))));
      const output = args[args.length - 1]!;
      await writeFile(output, Buffer.from('PNG renderizado'));
      return { stdout: '', stderr: '', code: 0 };
    };

    const service = new MemeService({
      localDir: templatesDir,
      cacheDir,
      runner,
      ffmpeg: 'ffmpeg-fake',
    });
    const spec = { template: 'drake', topText: 'Hola: 100%', bottomText: '¿qué tal?' };
    const first = await service.create(spec);
    expect(first).toMatchObject({ kind: 'file', source: 'local', template: 'drake' });
    expect(first?.path && existsSync(first.path)).toBe(true);
    expect(await readFile(first?.path ?? '', 'utf8')).toBe('PNG renderizado');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.bin).toBe('ffmpeg-fake');
    const filter = calls[0]?.args[calls[0].args.indexOf('-vf') + 1] ?? '';
    expect(filter).toContain('scale=800:-1');
    expect(filter.match(/drawtext=/g)).toHaveLength(2);
    expect(textContents[0]).toEqual(['Hola: 100%', '¿qué tal?']);

    const second = await service.create(spec);
    expect(second?.path).toBe(first?.path);
    expect(calls).toHaveLength(1);
  });

  it('cae a memegen si ffmpeg falla', async () => {
    const templatesDir = await tempDir();
    const cacheDir = await tempDir();
    await writeFile(join(templatesDir, 'drake.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(
      join(templatesDir, 'index.json'),
      JSON.stringify([{ id: 'drake', file: 'drake.png', tags: [] }]),
    );

    const service = new MemeService({
      localDir: templatesDir,
      cacheDir,
      runner: async () => {
        throw new Error('ffmpeg no disponible');
      },
    });
    const result = await service.create({
      template: 'drake',
      topText: 'sin ffmpeg',
      bottomText: 'igual hay meme',
    });
    expect(result).toMatchObject({ kind: 'url', source: 'memegen', template: 'drake' });
    expect(result?.url).toContain('https://api.memegen.link/images/drake/');
  });

  it('descarga el meme remoto como archivo cuando downloadRemote esta activo', async () => {
    const localDir = await tempDir();
    const cacheDir = await tempDir();
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      return new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    };
    const service = new MemeService({ localDir, cacheDir, downloadRemote: true, fetchImpl });
    const result = await service.create({
      template: 'drake',
      topText: 'hola',
      bottomText: 'chau',
    });
    expect(result).toMatchObject({ kind: 'file', source: 'memegen', template: 'drake' });
    expect(result?.path && existsSync(result.path)).toBe(true);
    expect(await readFile(result?.path ?? '')).toEqual(bytes);
    expect(calls[0]).toContain('https://api.memegen.link/images/drake/');
  });

  it('cae a la URL si la descarga remota falla', async () => {
    const localDir = await tempDir();
    const cacheDir = await tempDir();
    const service = new MemeService({
      localDir,
      cacheDir,
      downloadRemote: true,
      fetchImpl: async () => new Response('sin imagen', { status: 502 }),
    });
    const result = await service.create({
      template: 'drake',
      topText: 'hola',
      bottomText: 'chau',
    });
    expect(result).toMatchObject({ kind: 'url', source: 'memegen', template: 'drake' });
    expect(result?.url).toContain('https://api.memegen.link/images/drake/');
  });

  it('puede renderizar la biblioteca directamente', async () => {
    const templatesDir = await tempDir();
    const cacheDir = await tempDir();
    await writeFile(join(templatesDir, 'local.png'), Buffer.from([0x89, 0x50]));
    const library = new LocalMemeLibrary({ dir: templatesDir });
    const runner: MemeRunner = async (_bin, args) => {
      await writeFile(args[args.length - 1]!, Buffer.from('ok'));
      return { code: 0 };
    };
    const path = await library.render(
      { template: 'local', topText: 'arriba', bottomText: 'abajo' },
      { cacheDir, runner },
    );
    expect(path && existsSync(path)).toBe(true);
  });
});
