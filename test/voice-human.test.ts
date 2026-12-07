import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TtsConfig } from '../src/config.js';
import { logger } from '../src/logger.js';
import {
  detectStyle,
  humanizeSpeech,
  type SpeechStyle,
} from '../src/voice/prosody.js';
import { TtsService, type SynthesizeOptions } from '../src/voice/tts.js';

const edgeCalls = vi.hoisted(() => ({
  items: [] as Array<{ text: string; options: Record<string, unknown> }>,
}));

vi.mock('node-edge-tts', () => ({
  EdgeTTS: class {
    constructor(private readonly options: Record<string, unknown>) {}

    async ttsPromise(text: string, out: string): Promise<void> {
      edgeCalls.items.push({ text, options: this.options });
      const { writeFile } = await import('node:fs/promises');
      await writeFile(out, Buffer.from('ID3 simulated edge audio'));
    }
  },
}));

const EDGE_VALUE = /^[+-]\d+(?:\.\d+)?(?:%|Hz)$/;

function ttsConfig(overrides: Partial<TtsConfig> = {}): TtsConfig {
  return {
    provider: 'http',
    voice: 'karakord',
    maxChars: 500,
    cacheDir: mkdtempSync(join(tmpdir(), 'karakord-human-tts-')),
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

const fakeRunner = async (bin: string, args: string[]) => {
  if (args.includes('-show_entries')) return { stdout: '1.25\n', stderr: '', code: 0 };
  // Simula a ffmpeg creando el archivo de salida que recibe como ultimo argumento.
  const out = args[args.length - 1];
  if (bin === 'ffmpeg' && out) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(out, ogg());
  }
  return { stdout: '', stderr: '', code: 0 };
};

describe('prosody', () => {
  it('limpia markdown, emojis, URLs y menciones sin tocar nombres', () => {
    const result = humanizeSpeech(
      '**Hola** [Kara](https://x.com) 😀 <@123456789012345678> q tal, KaraKord',
      { style: 'warm' },
    );
    expect(result.text).not.toMatch(/\*\*|https?:|<@|😀/);
    expect(result.text).not.toMatch(/\d{15,25}/);
    expect(result.text).toContain('que');
    expect(result.text).toContain('Kara');
    expect(result.text).toContain('KaraKord');
  });

  it('expande abreviaturas comunes solo como palabras sueltas', () => {
    const result = humanizeSpeech('xq no vienes? q haces? tb trae porfa', {
      style: 'neutral',
    });
    expect(result.text).toContain('porque');
    expect(result.text).toContain('que');
    expect(result.text).toContain('también');
    expect(result.text).toContain('por favor');
    expect(result.text).not.toMatch(/\bxq\b|\bq\b|\btb\b|\bporfa\b/);

    const untouched = humanizeSpeech('El código XQ-1 y el equipo Q2 siguen', {
      style: 'neutral',
    });
    expect(untouched.text).toContain('XQ-1');
    expect(untouched.text).toContain('Q2');
  });

  it('inserta pausas naturales sin cambiar el significado', () => {
    const result = humanizeSpeech('Oye ven q tenemos xq hablar', { style: 'warm' });
    expect(result.text).toContain('Oye,');
    expect(result.text).toContain('que tenemos');
    expect(result.text).toContain('porque hablar');

    const contrast = humanizeSpeech('Me gusta la idea pero no puedo', { style: 'neutral' });
    expect(contrast.text).toContain(', pero');
  });

  it('permite conservar la puntuación original sin pausas extra', () => {
    const natural = humanizeSpeech('Oye ven q tenemos xq hablar', {
      style: 'warm',
      pauseInsertion: false,
    });
    expect(natural.text).not.toContain('Oye,');
    expect(natural.text).toContain('que tenemos');
    expect(natural.text).toContain('porque hablar');
  });

  it('devuelve parametros Edge validos para todos los estilos', () => {
    const styles: SpeechStyle[] = ['neutral', 'warm', 'excited', 'tired', 'serious'];
    const results = styles.map((style) => humanizeSpeech('Hola, ¿cómo estás?', { style }));
    for (const result of results) {
      expect(result.text).not.toBe('');
      expect(result.rate).toMatch(/^[+-]\d+%$/);
      expect(result.pitch).toMatch(/^[+-]\d+Hz$/);
      expect(result.volume).toMatch(/^[+-]\d+%$/);
      expect(result.rate).toMatch(EDGE_VALUE);
      expect(result.pitch).toMatch(EDGE_VALUE);
      expect(result.volume).toMatch(EDGE_VALUE);
    }
    const excited = results[2] as ReturnType<typeof humanizeSpeech>;
    const tired = results[3] as ReturnType<typeof humanizeSpeech>;
    expect(excited.rate).not.toBe(tired.rate);
    expect(excited.pitch).not.toBe(tired.pitch);
    expect(excited.volume).not.toBe(tired.volume);
  });

  it('respeta maxChars y devuelve texto vacio para entradas sin voz', () => {
    const long = humanizeSpeech('una frase bastante larga que deberia cortarse', { maxChars: 20 });
    expect(long.text.length).toBeLessThanOrEqual(20);

    expect(humanizeSpeech('   ').text).toBe('');
    expect(humanizeSpeech('**😀** https://x.com').text).toBe('');
    expect(humanizeSpeech('', { style: 'serious' }).text).toBe('');
  });

  it('detecta estilo por signos, emojis y palabras', () => {
    expect(detectStyle('¡Qué buena noticia! 😂🔥')).toBe('excited');
    expect(detectStyle('Estoy muy cansado... 😴')).toBe('tired');
    expect(detectStyle('Necesito hablar de algo importante.')).toBe('serious');
    expect(detectStyle('Gracias por todo ❤️')).toBe('warm');
    expect(detectStyle('Hola, ¿cómo estás?')).toBe('neutral');
  });
});

describe('TtsService con prosodia', () => {
  it('aplica humanizeSpeech antes de sintetizar por HTTP', async () => {
    const config = ttsConfig();
    let body: { text?: string; voice?: string } = {};
    let fetchCount = 0;
    const service = new TtsService({
      getConfig: () => config,
      logger,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        fetchCount += 1;
        body = JSON.parse(String(init.body)) as { text?: string; voice?: string };
        return new Response(new Uint8Array(ogg()), {
          status: 200,
          headers: { 'content-type': 'audio/ogg' },
        });
      }) as typeof fetch,
      runner: fakeRunner,
    });

    const text = '**Hola** q tal xq no vienes https://x.com 😀';
    const first = await service.synthesize(text, undefined, { style: 'excited' });
    expect(first.cached).toBe(false);
    expect(body.text).not.toMatch(/\*\*|https?:|😀/);
    expect(body.text).toContain('que');
    expect(body.text).toContain('porque');

    const second = await service.synthesize(text, undefined, { style: 'neutral' });
    expect(second.cached).toBe(false);
    const repeat = await service.synthesize(text, undefined, { style: 'neutral' });
    expect(repeat.cached).toBe(true);
    expect(fetchCount).toBe(2);
  });

  it('puede desactivar prosodia y conservar el comportamiento anterior', async () => {
    const config = ttsConfig();
    let body: { text?: string } = {};
    const service = new TtsService({
      getConfig: () => config,
      logger,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        body = JSON.parse(String(init.body)) as { text?: string };
        return new Response(new Uint8Array(ogg()), {
          status: 200,
          headers: { 'content-type': 'audio/ogg' },
        });
      }) as typeof fetch,
      runner: fakeRunner,
    });

    await service.synthesize('hola q tal **amigo**', undefined, { prosody: false });
    expect(body.text).not.toContain('**');
    expect(body.text).toMatch(/\bq\b/);
  });

  it('usa rate, pitch y volume efectivos en Edge TTS', async () => {
    edgeCalls.items.length = 0;
    const config = ttsConfig({ provider: 'edge' });
    const service = new TtsService({
      getConfig: () => config,
      logger,
      runner: fakeRunner,
    });
    const options: SynthesizeOptions = { style: 'excited' };
    const result = await service.synthesize('Hola q tal', undefined, options);
    expect(result.cached).toBe(false);
    const call = edgeCalls.items[0];
    expect(call).toBeDefined();
    expect(call?.text).toContain('que');
    expect(call?.options.rate).toBe('+12%');
    expect(call?.options.pitch).toBe('+6Hz');
    expect(call?.options.volume).toBe('+5%');

    edgeCalls.items.length = 0;
    await service.synthesize('Otra frase distinta', undefined, {
      style: 'excited',
      rate: '+20%',
    });
    expect(edgeCalls.items[0]?.options.rate).toBe('+20%');
  });
});
