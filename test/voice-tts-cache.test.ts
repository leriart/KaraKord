import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TtsConfig } from '../src/config.js';
import { logger } from '../src/logger.js';
import { TtsService } from '../src/voice/tts.js';

function ttsConfig(overrides: Partial<TtsConfig> = {}): TtsConfig {
  return {
    provider: 'http',
    voice: 'karakord',
    maxChars: 500,
    cacheDir: mkdtempSync(join(tmpdir(), 'karakord-tts-cache-')),
    piperBin: 'piper',
    elevenLabsModel: 'eleven_multilingual_v2',
    edgePitch: '+8Hz',
    edgeRate: '+5%',
    httpUrl: 'http://tts.local/speak',
    httpModel: 'tts-1',
    supertonicSpeed: 1.2,
    ffmpeg: 'ffmpeg',
    ffprobe: 'ffprobe',
    ...overrides,
  };
}

const ogg = (): Buffer => Buffer.concat([Buffer.from('OggS'), Buffer.alloc(32, 1)]);

describe('TtsService para llamadas', () => {
  it('skipWaveform evita ffprobe y el waveform', async () => {
    const config = ttsConfig();
    const runner = async (_bin: string, args: string[]) =>
      args.includes('-show_entries')
        ? { stdout: '1.25\n', stderr: '', code: 0 }
        : { stdout: '', stderr: '', code: 0 };
    let runnerCalls = 0;
    const service = new TtsService({
      getConfig: () => config,
      logger,
      fetchImpl: (async () =>
        new Response(new Uint8Array(ogg()), {
          status: 200,
          headers: { 'content-type': 'audio/ogg' },
        })) as typeof fetch,
      runner: async (bin, args) => {
        runnerCalls += 1;
        return runner(bin, args);
      },
    });

    const result = await service.synthesize('Hola en llamada', undefined, {
      skipWaveform: true,
    });
    expect(result.durationMs).toBe(0);
    expect(result.waveform).toBeUndefined();
    expect(runnerCalls).toBe(0);

    const cached = await service.synthesize('Hola en llamada', undefined, {
      skipWaveform: true,
    });
    expect(cached.cached).toBe(true);
    expect(cached.durationMs).toBe(0);
    expect(runnerCalls).toBe(0);
  });

  it('la caché distingue endpoints HTTP distintos', async () => {
    let calls = 0;
    let url = 'http://tts-a.local/speak';
    const config = ttsConfig();
    const service = new TtsService({
      getConfig: () => ({ ...config, httpUrl: url }),
      logger,
      fetchImpl: (async () => {
        calls += 1;
        return new Response(new Uint8Array(ogg()), {
          status: 200,
          headers: { 'content-type': 'audio/ogg' },
        });
      }) as typeof fetch,
      runner: async (_bin, args) =>
        args.includes('-show_entries')
          ? { stdout: '1.25\n', stderr: '', code: 0 }
          : { stdout: '', stderr: '', code: 0 },
    });

    await service.synthesize('la misma frase', undefined, { skipWaveform: true });
    url = 'http://tts-b.local/speak';
    await service.synthesize('la misma frase', undefined, { skipWaveform: true });
    expect(calls).toBe(2);
  });
});
