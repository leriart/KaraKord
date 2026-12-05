import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MusicLibrary } from '../src/voice/music.js';

describe('biblioteca de música local', () => {
  it('lista solo audio y busca por nombre', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'karakord-music-'));
    writeFileSync(join(dir, 'ambiente-lluvia.ogg'), '');
    writeFileSync(join(dir, 'cancion.mp3'), '');
    writeFileSync(join(dir, 'notas.txt'), '');
    const library = new MusicLibrary(dir);
    const tracks = await library.list();
    expect(tracks.map((track) => track.name)).toEqual(['ambiente-lluvia', 'cancion']);
    expect((await library.pick('lluvia'))?.name).toBe('ambiente-lluvia');
    expect(await library.pick('no existe')).toBeNull();
  });

  it('tolera un directorio inexistente', async () => {
    const library = new MusicLibrary('/ruta/que/no/existe');
    expect(await library.list()).toEqual([]);
    expect(await library.pick()).toBeNull();
  });
});
