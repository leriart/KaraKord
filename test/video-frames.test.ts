import { describe, expect, it } from 'vitest';
import {
  collectVideoParts,
  frameTimestamps,
  framesForDuration,
  isVideoAttachment,
  type VideoRunner,
} from '../src/actions/video.js';

describe('fotogramas según la duración', () => {
  it('un clip corto saca dos tomas y uno largo cuatro', () => {
    expect(framesForDuration(2)).toBe(2);
    expect(framesForDuration(8)).toBe(3);
    expect(framesForDuration(60)).toBe(4);
    expect(framesForDuration(600)).toBe(4);
  });
  it('respeta el cupo que queda en el turno', () => {
    expect(framesForDuration(60, 1)).toBe(1);
    expect(framesForDuration(60, 0)).toBe(0);
  });
  it('sin duración conocida usa dos tomas', () => {
    expect(framesForDuration(Number.NaN)).toBe(2);
  });
  it('reparte los instantes al centro de tramos iguales', () => {
    expect(frameTimestamps(20, 4)).toEqual([2.5, 7.5, 12.5, 17.5]);
    expect(frameTimestamps(10, 0)).toEqual([]);
  });
});

describe('detección de video', () => {
  it('reconoce por tipo y por extensión', () => {
    expect(isVideoAttachment({ contentType: 'video/mp4' })).toBe(true);
    expect(isVideoAttachment({ name: 'clip.MOV' })).toBe(true);
    expect(isVideoAttachment({ contentType: 'image/png', name: 'a.png' })).toBe(false);
    expect(isVideoAttachment({ contentType: 'audio/ogg', name: 'voz.ogg' })).toBe(false);
  });
});

describe('collectVideoParts', () => {
  const attachment = { name: 'clip.mp4', contentType: 'video/mp4', size: 1000, url: 'https://cdn.example.com/clip.mp4' };
  const message = { attachments: { values: () => [attachment] } };
  const fetchImpl = (async () =>
    new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-type': 'video/mp4' } })) as unknown as typeof fetch;
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];

  it('saca los fotogramas con ffmpeg y describe el video', async () => {
    const calls: string[][] = [];
    const runner: VideoRunner = async (command, args) => {
      calls.push([command, ...args]);
      if (command.endsWith('ffprobe')) return { stdout: '12.0\n' };
      const output = args[args.length - 1] as string;
      await (await import('node:fs/promises')).writeFile(output, Buffer.from('jpegdata'));
      return { stdout: '' };
    };
    const result = await collectVideoParts(message, {
      ffmpeg: '/usr/bin/ffmpeg',
      runner,
      fetchImpl,
      lookup: lookup as never,
    });
    expect(result.parts.length).toBe(3);
    expect(result.parts[0]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    expect(result.lines[0]).toContain('3 fotogramas');
    expect(result.lines[0]).toContain('12s');
    expect(calls[0]?.[0]).toBe('/usr/bin/ffprobe');
    expect(result.handled.has('clip.mp4')).toBe(true);
  });

  it('sin ffmpeg anota el motivo y no lanza', async () => {
    const result = await collectVideoParts(message, { fetchImpl, lookup: lookup as never });
    expect(result.parts).toEqual([]);
    expect(result.notes[0]).toContain('ffmpeg');
  });

  it('rechaza un video demasiado pesado', async () => {
    const big = { attachments: { values: () => [{ ...attachment, size: 90 * 1024 * 1024 }] } };
    const result = await collectVideoParts(big, { ffmpeg: 'ffmpeg', fetchImpl, lookup: lookup as never });
    expect(result.parts).toEqual([]);
    expect(result.notes[0]).toContain('pesa demasiado');
  });

  it('si ffmpeg falla en todos los fotogramas lo anota', async () => {
    const runner: VideoRunner = async (command) => {
      if (command.endsWith('ffprobe')) return { stdout: '5' };
      throw new Error('boom');
    };
    const result = await collectVideoParts(message, { ffmpeg: '/usr/bin/ffmpeg', runner, fetchImpl, lookup: lookup as never });
    expect(result.parts).toEqual([]);
    expect(result.notes[0]).toContain('no se pudieron sacar fotogramas');
  });

  it('con includeGifs abre un GIF adjunto y lo describe como animación', async () => {
    const gif = { name: 'risa.gif', contentType: 'image/gif', size: 500, url: 'https://cdn.example.com/risa.gif' };
    const runner: VideoRunner = async (command, args) => {
      if (command.endsWith('ffprobe')) return { stdout: '3.0\n' };
      await (await import('node:fs/promises')).writeFile(args[args.length - 1] as string, Buffer.from('jpg'));
      return { stdout: '' };
    };
    const base = { ffmpeg: '/usr/bin/ffmpeg', runner, fetchImpl, lookup: lookup as never };
    const sin = await collectVideoParts({ attachments: { values: () => [gif] } }, base);
    expect(sin.parts).toEqual([]);
    const con = await collectVideoParts({ attachments: { values: () => [gif] } }, { ...base, includeGifs: true });
    expect(con.parts.length).toBe(2);
    expect(con.lines[0]).toContain('GIF');
    expect(con.lines[0]).toContain('bucle');
  });

  it('con includeGifs abre el gifv de un embed de Tenor', async () => {
    const runner: VideoRunner = async (command, args) => {
      if (command.endsWith('ffprobe')) return { stdout: '2\n' };
      await (await import('node:fs/promises')).writeFile(args[args.length - 1] as string, Buffer.from('jpg'));
      return { stdout: '' };
    };
    const result = await collectVideoParts(
      { embeds: [{ type: 'gifv', video: { url: 'https://media.tenor.com/x.mp4' } }] },
      { ffmpeg: '/usr/bin/ffmpeg', runner, fetchImpl, lookup: lookup as never, includeGifs: true },
    );
    expect(result.parts.length).toBe(2);
    expect(result.lines[0]).toContain('GIF');
  });
});
