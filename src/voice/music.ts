import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const AUDIO_EXTENSIONS = new Set(['.ogg', '.opus', '.mp3', '.wav', '.m4a', '.flac', '.webm']);

export interface MusicTrack {
  path: string;
  name: string;
}

/**
 * Biblioteca local de música y ambiente.
 *
 * No descarga contenido: el operador coloca archivos con derechos en
 * `data/music`. El bot solo reproduce lo que ya existe en disco.
 */
export class MusicLibrary {
  constructor(private readonly directory = './data/music') {}

  async list(): Promise<MusicTrack[]> {
    let files: string[];
    try {
      files = await readdir(this.directory);
    } catch {
      return [];
    }
    const tracks: MusicTrack[] = [];
    for (const file of files) {
      if (!AUDIO_EXTENSIONS.has(extensionOf(file))) continue;
      const path = join(this.directory, file);
      try {
        const info = await stat(path);
        if (!info.isFile()) continue;
        tracks.push({ path, name: file.replace(/\.[^.]+$/, '') });
      } catch {
        // archivo removido mientras se listaba
      }
    }
    return tracks.sort((a, b) => a.name.localeCompare(b.name));
  }

  async pick(query?: string): Promise<MusicTrack | null> {
    const tracks = await this.list();
    if (tracks.length === 0) return null;
    const clean = (query ?? '').trim().toLowerCase();
    if (!clean) return tracks[Math.floor(Math.random() * tracks.length)] ?? null;
    return (
      tracks.find((track) => track.name.toLowerCase() === clean) ??
      tracks.find((track) => track.name.toLowerCase().includes(clean)) ??
      null
    );
  }
}

function extensionOf(file: string): string {
  const index = file.lastIndexOf('.');
  return index < 0 ? '' : file.slice(index).toLowerCase();
}
