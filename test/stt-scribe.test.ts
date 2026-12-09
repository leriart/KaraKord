import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SttService, audioEventLabel, cleanKeyterms, parseScribeResponse } from '../src/voice/stt.js';
import type { SttConfig } from '../src/config.js';
import { logger } from '../src/logger.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function wav(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'karakord-stt-'));
  dirs.push(dir);
  const path = join(dir, 'audio.wav');
  await writeFile(path, Buffer.from('RIFF0000WAVE'));
  return path;
}

function config(overrides: Partial<SttConfig> = {}): SttConfig {
  return {
    provider: 'elevenlabs',
    whisperBin: 'whisper-cli',
    httpModel: 'whisper-1',
    elevenLabsApiKey: 'clave-de-prueba',
    elevenLabsModel: 'scribe_v3',
    language: 'es',
    ...overrides,
  };
}

function service(
  handler: (form: FormData) => Response,
  overrides: Partial<SttConfig> = {},
): { stt: SttService; forms: FormData[] } {
  const forms: FormData[] = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const form = init?.body as FormData;
    forms.push(form);
    return handler(form);
  }) as typeof fetch;
  const stt = new SttService({
    getConfig: () => config(overrides),
    logger,
    fetchImpl,
    compactAudio: false,
  });
  return { stt, forms };
}

const json = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });

describe('términos clave', () => {
  it('limpia, deduplica y respeta los límites del proveedor', () => {
    expect(
      cleanKeyterms([
        'Alex',
        'alex',
        ' Ana  María ',
        'x',
        '🔥',
        'Sam<script>',
        'una frase de más de cinco palabras seguidas',
        'a'.repeat(51),
        '12345',
      ]),
    ).toEqual(['Alex', 'Ana María', 'Sam script']);
    expect(cleanKeyterms(Array.from({ length: 200 }, (_value, index) => `nombre${index}`))).toHaveLength(80);
  });
});

describe('respuesta de Scribe', () => {
  it('separa el habla de los sonidos y cuenta las voces', () => {
    const parsed = parseScribeResponse({
      text: 'ignorado',
      words: [
        { text: 'hola', type: 'word', speaker_id: 'speaker_0' },
        { text: ' ', type: 'spacing' },
        { text: '(laughter)', type: 'audio_event' },
        { text: 'Alex', type: 'word', speaker_id: 'speaker_1' },
        { text: '(footsteps)', type: 'audio_event' },
      ],
    });
    expect(parsed).toEqual({ text: 'hola Alex', events: ['risas'], speakers: 2 });
    expect(parseScribeResponse({ text: 'solo texto' })).toEqual({ text: 'solo texto', events: [], speakers: 0 });
    expect(parseScribeResponse({})).toBeNull();
    expect(audioEventLabel('(applause)')).toBe('aplausos');
    expect(audioEventLabel('(door slam)')).toBeNull();
  });
});

describe('STT con ElevenLabs', () => {
  it('envía modelo, términos clave y etiquetado de sonidos', async () => {
    const { stt, forms } = service(() =>
      json({ words: [{ text: 'hola', type: 'word' }, { text: '(laughter)', type: 'audio_event' }] }),
    );
    const result = await stt.transcribe(await wav(), { keyterms: ['Alex', 'Ana María'] });
    expect(result.text).toBe('hola');
    expect(result.events).toEqual(['risas']);
    expect(result.speakers).toBeUndefined();
    expect(forms[0]?.get('model_id')).toBe('scribe_v3');
    expect(forms[0]?.getAll('keyterms')).toEqual(['Alex', 'Ana María']);
    expect(forms[0]?.get('tag_audio_events')).toBe('true');
    expect(forms[0]?.get('diarize')).toBeNull();
    expect(forms[0]?.get('language_code')).toBe('spa');
  });

  it('no manda términos clave si están desactivados y pide voces si se activa', async () => {
    const { stt, forms } = service(
      () =>
        json({
          words: [
            { text: 'uno', type: 'word', speaker_id: 'a' },
            { text: ' dos', type: 'word', speaker_id: 'b' },
          ],
        }),
      { elevenLabsKeyterms: false, elevenLabsDiarize: true },
    );
    const result = await stt.transcribe(await wav(), { keyterms: ['Alex'] });
    expect(forms[0]?.getAll('keyterms')).toEqual([]);
    expect(forms[0]?.get('diarize')).toBe('true');
    expect(result.speakers).toBe(2);
  });

  it('si el proveedor rechaza el modelo, reintenta en modo básico', async () => {
    const { stt, forms } = service((form) =>
      form.get('model_id') === 'scribe_v3' ? json({ detail: 'model not found' }, 422) : json({ text: 'vale' }),
    );
    const result = await stt.transcribe(await wav(), { keyterms: ['Alex'] });
    expect(result.text).toBe('vale');
    expect(forms.map((form) => form.get('model_id'))).toEqual(['scribe_v3', 'scribe_v2']);
    expect(forms[1]?.getAll('keyterms')).toEqual([]);
  });

  it('un error de autenticación no se reintenta', async () => {
    const { stt, forms } = service(() => json({ detail: 'unauthorized' }, 401));
    await expect(stt.transcribe(await wav())).rejects.toThrow(/HTTP 401/);
    expect(forms).toHaveLength(1);
  });
});
