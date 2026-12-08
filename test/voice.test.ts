import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import type { SttConfig, TtsConfig } from '../src/config.js';
import { logger } from '../src/logger.js';
import { TtsService, sanitizeTtsText, sniffFormat } from '../src/voice/tts.js';
import {
  SttService,
  cleanWhisperOutput,
  isLikelyNoiseTranscript,
  shouldRespondToTranscript,
} from '../src/voice/stt.js';
import {
  PcmAccumulator,
  computeRms,
  detectSpeech,
  preprocessPcm,
  pcmToWav,
  shouldBargeIn,
  writeWav,
} from '../src/voice/audio.js';

const dirs: string[] = [];
afterEach(() => {
  // Los directorios temporales quedan para inspeccion; no se borran en tests.
  dirs.length = 0;
});

function ttsConfig(overrides: Partial<TtsConfig> = {}): TtsConfig {
  return {
    provider: 'http',
    voice: 'karakord',
    maxChars: 500,
    cacheDir: mkdtempSync(join(tmpdir(), 'karakord-tts-')),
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

describe('TtsService', () => {
  it('sintetiza, cachea y evita llamadas repetidas', async () => {
    const config = ttsConfig();
    let fetchCount = 0;
    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(32, 1)]);
    const service = new TtsService({
      getConfig: () => config,
      logger,
      fetchImpl: (async () => {
        fetchCount += 1;
        return new Response(ogg, { status: 200, headers: { 'content-type': 'audio/ogg' } });
      }) as typeof fetch,
      runner: async (bin, args) => {
        if (args.includes('-show_entries')) return { stdout: '1.25\n', stderr: '', code: 0 };
        return { stdout: '', stderr: '', code: 0 };
      },
    });
    const first = await service.synthesize('Hola **KaraKord**');
    expect(first.cached).toBe(false);
    expect(first.durationMs).toBe(1_250);
    expect(readFileSync(first.path).subarray(0, 4).toString()).toBe('OggS');
    const second = await service.synthesize('Hola **KaraKord**');
    expect(second.cached).toBe(true);
    expect(fetchCount).toBe(1);
  });

  it('mantiene estable la voz de ElevenLabs y usa velocidad normal', async () => {
    const config = ttsConfig({
      provider: 'elevenlabs',
      elevenLabsApiKey: 'test-key',
      elevenLabsVoiceId: 'voice-1',
      elevenLabsModel: 'eleven_turbo_v2_5',
      elevenLabsStability: 0.4,
      elevenLabsSimilarity: 0.8,
      elevenLabsStyle: 0.3,
      elevenLabsSpeakerBoost: true,
      elevenLabsOptimize: 3,
      elevenLabsSpeed: 1,
    });
    let url = '';
    let body: Record<string, unknown> = {};
    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(32, 1)]);
    const service = new TtsService({
      getConfig: () => config,
      logger,
      fetchImpl: (async (target: string, init: RequestInit) => {
        url = String(target);
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(ogg, { status: 200, headers: { 'content-type': 'audio/ogg' } });
      }) as typeof fetch,
      runner: async (_bin, args) => {
        if (args.includes('-show_entries')) return { stdout: '1.25\\n', stderr: '', code: 0 };
        return { stdout: '', stderr: '', code: 0 };
      },
    });
    const result = await service.synthesize('Hola desde ElevenLabs', undefined, {
      style: 'excited',
      speed: 1.1,
      previousText: 'una frase anterior',
    });
    expect(url).toContain('/v1/text-to-speech/voice-1/stream');
    expect(body).toMatchObject({
      model_id: 'eleven_turbo_v2_5',
      apply_text_normalization: 'on',
      previous_text: 'una frase anterior',
    });
    const settings = body.voice_settings as Record<string, unknown>;
    expect(settings.stability).toBeCloseTo(0.4);
    expect(settings.similarity_boost).toBeCloseTo(0.8);
    expect(settings.style).toBeCloseTo(0.3);
    expect(settings.speed).toBeCloseTo(1);
    expect(settings.use_speaker_boost).toBe(true);
    expect(result.provider).toBe('elevenlabs');
  });

  it('no reutiliza caché si cambia el voice id de ElevenLabs', async () => {
    let calls = 0;
    let voiceId = 'voice-a';
    const config = ttsConfig({
      provider: 'elevenlabs',
      elevenLabsApiKey: 'test-key',
      elevenLabsVoiceId: voiceId,
      elevenLabsModel: 'eleven_turbo_v2_5',
    });
    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(32, 1)]);
    const service = new TtsService({
      getConfig: () => ({ ...config, elevenLabsVoiceId: voiceId }),
      logger,
      fetchImpl: (async () => {
        calls += 1;
        return new Response(ogg, { status: 200, headers: { 'content-type': 'audio/ogg' } });
      }) as typeof fetch,
      runner: async (_bin, args) => {
        if (args.includes('-show_entries')) return { stdout: '1.25\n', stderr: '', code: 0 };
        return { stdout: '', stderr: '', code: 0 };
      },
    });
    await service.synthesize('la misma frase');
    voiceId = 'voice-b';
    await service.synthesize('la misma frase');
    expect(calls).toBe(2);
  });

  it('sintetiza con un endpoint compatible con OpenAI', async () => {
    const config = ttsConfig({
      provider: 'openai',
      httpUrl: 'http://tts.local/v1/audio/speech',
      httpModel: 'speaches-ai/Kokoro-82M-v1.0-ONNX',
      voice: 'ef_dora',
    });
    let body: Record<string, unknown> = {};
    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(32, 1)]);
    const service = new TtsService({
      getConfig: () => config,
      logger,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(ogg, { status: 200, headers: { 'content-type': 'audio/wav' } });
      }) as typeof fetch,
      runner: async (_bin, args) => {
        if (args.includes('-show_entries')) return { stdout: '1.25\n', stderr: '', code: 0 };
        return { stdout: '', stderr: '', code: 0 };
      },
    });
    const result = await service.synthesize('Hola desde Kokoro');
    expect(body).toMatchObject({
      model: 'speaches-ai/Kokoro-82M-v1.0-ONNX',
      voice: 'ef_dora',
      response_format: 'wav',
    });
    expect(String(body.input)).toContain('Hola desde Kokoro');
    expect(result.provider).toBe('openai');
  });

  it('sintetiza con Supertonic local a velocidad constante', async () => {
    const config = ttsConfig({
      provider: 'supertonic',
      supertonicUrl: 'http://tts.local',
      supertonicVoice: 'F1',
      supertonicLang: 'es',
    });
    let body: Record<string, unknown> = {};
    const calls: string[][] = [];
    const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(64, 1)]);
    const service = new TtsService({
      getConfig: () => config,
      logger,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(wav, { status: 200, headers: { 'content-type': 'audio/wav' } });
      }) as typeof fetch,
      runner: async (_bin, args) => {
        calls.push([...args]);
        if (args.includes('-show_entries')) return { stdout: '1.25\n', stderr: '', code: 0 };
        if (args.some((arg) => arg.includes('volumedetect'))) {
          return { stdout: '', stderr: 'mean_volume: -26.0 dB\n', code: 0 };
        }
        await writeFile(
          args[args.length - 1] as string,
          Buffer.concat([Buffer.from('OggS'), Buffer.alloc(32, 1)]),
        );
        return { stdout: '', stderr: '', code: 0 };
      },
    });
    const result = await service.synthesize('Hola, ¿cómo estás?', undefined, {
      style: 'excited',
    });
    expect(body).toMatchObject({ voice: 'F1', lang: 'es', speed: 1.2 });
    expect(String(body.text)).toContain('Hola');
    expect(result.provider).toBe('supertonic');
    expect(calls.some((args) => args.some((arg) => arg.includes('volumedetect')))).toBe(true);
    expect(calls.some((args) => args.includes('-af') && args.join(' ').includes('volume=5.00dB'))).toBe(true);
    await service.synthesize('Otra frase', undefined, { style: 'excited', speed: 0.94 });
    expect(body.speed).toBe(0.94);
  });

  it('sintetiza con Abacus RouteLLM (audio en chat completions)', async () => {
    const config = ttsConfig({
      provider: 'abacus',
      httpUrl: 'https://routellm.abacus.ai/v1/chat/completions',
      httpToken: 'test-key',
      httpModel: 'gpt-audio-mini',
      voice: 'nova',
      abacusStyle: 'con una voz joven y tierna',
    });
    let body: Record<string, unknown> = {};
    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(32, 1)]);
    const service = new TtsService({
      getConfig: () => config,
      logger,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            choices: [{ message: { audios: [{ data: ogg.toString('base64') }] } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
      runner: async (_bin, args) => {
        if (args.includes('-show_entries')) return { stdout: '1.25\n', stderr: '', code: 0 };
        return { stdout: '', stderr: '', code: 0 };
      },
    });
    const result = await service.synthesize('Hola desde Abacus');
    expect(body).toMatchObject({
      model: 'gpt-audio-mini',
      modalities: ['text', 'audio'],
      audio: { voice: 'nova', format: 'wav' },
    });
    const prompt = String((body.messages as Array<{ content?: unknown }>)[0]?.content);
    expect(prompt).toContain('Hola desde Abacus');
    expect(prompt).toContain('con una voz joven y tierna');
    expect(result.provider).toBe('abacus');
  });

  it('limpia markdown, emojis y limita caracteres', () => {
    const clean = sanitizeTtsText('**Hola** <@123> https://x.com 😀', 20);
    expect(clean).not.toContain('**');
    expect(clean).not.toContain('http');
    expect(clean.length).toBeLessThanOrEqual(20);
  });

  it('detecta formatos por magic bytes', () => {
    expect(sniffFormat(Buffer.from('OggS....'))).toBe('ogg');
    expect(sniffFormat(Buffer.from('RIFF....'))).toBe('wav');
    expect(sniffFormat(Buffer.from('ID3....'))).toBe('mp3');
  });

  it('falla si el proveedor no esta configurado', async () => {
    const service = new TtsService({ getConfig: () => ttsConfig({ provider: 'none' }), logger });
    await expect(service.synthesize('hola')).rejects.toThrow('no configurado');
  });
});

describe('SttService', () => {
  it('transcribe via HTTP compatible', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'karakord-stt-'));
    const wav = join(dir, 'a.wav');
    await writeWav(wav, Buffer.alloc(4_800 * 2 * 2));
    const config: SttConfig = {
      provider: 'http',
      whisperBin: 'whisper-cli',
      httpUrl: 'http://stt.local/transcribe',
      httpModel: 'whisper-1',
      language: 'es',
    };
    let formSeen = false;
    const service = new SttService({
      getConfig: () => config,
      logger,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        formSeen = init.body instanceof FormData;
        return new Response(JSON.stringify({ text: ' hola karakord ' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    const result = await service.transcribe(wav);
    expect(formSeen).toBe(true);
    expect(result.text).toBe('hola karakord');
    expect(result.provider).toBe('http');
  });

  it('transcribe con ElevenLabs Scribe', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'karakord-stt-scribe-'));
    const wav = join(dir, 'a.wav');
    await writeWav(wav, Buffer.alloc(4_800 * 2 * 2));
    const config: SttConfig = {
      provider: 'elevenlabs',
      whisperBin: 'whisper-cli',
      httpModel: 'whisper-1',
      elevenLabsApiKey: 'test-key',
      elevenLabsModel: 'scribe_v1',
      language: 'es',
    };
    let url = '';
    let header = '';
    let form: FormData | undefined;
    const service = new SttService({
      getConfig: () => config,
      logger,
      compactAudio: false,
      fetchImpl: (async (target: string, init: RequestInit) => {
        url = String(target);
        header = String((init.headers as Record<string, string>)['xi-api-key'] ?? '');
        form = init.body as FormData;
        return new Response(JSON.stringify({ text: ' hola scribe ', language_code: 'spa' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    const result = await service.transcribe(wav);
    expect(url).toContain('/v1/speech-to-text');
    expect(header).toBe('test-key');
    expect(form?.get('model_id')).toBe('scribe_v1');
    expect(form?.get('language_code')).toBe('spa');
    expect(result.text).toBe('hola scribe');
    expect(result.provider).toBe('elevenlabs');
  });

  it('transcribe con Abacus RouteLLM (audio input en chat completions)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'karakord-stt-abacus-'));
    const wav = join(dir, 'a.wav');
    await writeWav(wav, Buffer.alloc(4_800 * 2 * 2));
    const config: SttConfig = {
      provider: 'abacus',
      whisperBin: 'whisper-cli',
      httpUrl: 'https://routellm.abacus.ai/v1/chat/completions',
      httpToken: 'test-key',
      httpModel: 'gpt-audio-mini',
      language: 'es',
    };
    let body: {
      model?: string;
      messages?: Array<{ content?: Array<{ input_audio?: { data?: string; format?: string } }> }>;
    } = {};
    const service = new SttService({
      getConfig: () => config,
      logger,
      compactAudio: false,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        body = JSON.parse(String(init.body)) as typeof body;
        return new Response(JSON.stringify({ choices: [{ message: { content: ' hola abacus ' } }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    const result = await service.transcribe(wav);
    expect(body.model).toBe('gpt-audio-mini');
    expect(body.messages?.[0]?.content?.[0]?.input_audio).toMatchObject({
      data: readFileSync(wav).toString('base64'),
      format: 'wav',
    });
    expect(result.text).toBe('hola abacus');
    expect(result.provider).toBe('abacus');
  });

  it('parsea la salida de whisper.cpp', () => {
    expect(cleanWhisperOutput('[00:00:00.000 --> 00:00:02.000] hola\n[00:00:02.000 --> 00:00:03.000] karakord\n')).toBe(
      'hola karakord',
    );
  });

  it('descarta alucinaciones de ruido sin bloquear pedidos reales', () => {
    expect(isLikelyNoiseTranscript('Gracias por ver el video')).toBe(true);
    expect(isLikelyNoiseTranscript('Suscríbete al canal')).toBe(true);
    expect(isLikelyNoiseTranscript('[Música]')).toBe(true);
    expect(isLikelyNoiseTranscript('pon música')).toBe(false);
    expect(isLikelyNoiseTranscript('KaraKord, pon música')).toBe(false);
  });

  it('solo responde si la transcripcion nombra a KaraKord', () => {
    expect(shouldRespondToTranscript('hola bot, que opinas', { botName: 'Bot' })).toBe(true);
    expect(shouldRespondToTranscript('hola a todos', { botName: 'Bot' })).toBe(false);
    expect(shouldRespondToTranscript('hola a todos', { respondToAll: true, botName: 'Bot' })).toBe(true);
  });

  it('tolera variantes foneticas del nombre en el STT', () => {
    expect(shouldRespondToTranscript('hola karakor, que opinas', { botName: 'KaraKord' })).toBe(true);
    expect(shouldRespondToTranscript('hola karakort, que opinas', { botName: 'KaraKord' })).toBe(true);
    expect(shouldRespondToTranscript('hola mesa, que opinas', { botName: 'KaraKord' })).toBe(false);
    expect(shouldRespondToTranscript('hola luca', { botName: 'Luna' })).toBe(false);
  });
});

describe('audio', () => {
  it('acumula PCM y calcula duracion y RMS', () => {
    const pcm = Buffer.alloc(48_000 * 2 * 2);
    for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(i % 4 === 0 ? 3000 : -3000, i);
    const accumulator = new PcmAccumulator();
    expect(accumulator.add(pcm)).toBe(true);
    expect(accumulator.durationMs).toBe(1_000);
    expect(accumulator.rms).toBeGreaterThan(0.05);
    expect(computeRms(pcm)).toBeGreaterThan(0.05);
  });

  it('detecta voz y descarta silencio', () => {
    const loud = new PcmAccumulator();
    const speech = Buffer.alloc(48_000 * 2 * 2);
    for (let i = 0; i < speech.length; i += 2) speech.writeInt16LE(5000, i);
    loud.add(speech);
    expect(detectSpeech(loud).speech).toBe(true);
    const quiet = new PcmAccumulator();
    quiet.add(Buffer.alloc(48_000 * 2 * 2));
    expect(detectSpeech(quiet).speech).toBe(false);
  });

  it('detecta voz suave usando un umbral adaptativo al ruido de fondo', () => {
    const quietSpeech = Buffer.alloc(48_000 * 2 * 2);
    // Mitad silencio, mitad tono suave (~0.008 RMS): antes caía bajo minRms.
    for (let i = 48_000 * 2; i < quietSpeech.length; i += 2) quietSpeech.writeInt16LE(260, i);
    const quiet = new PcmAccumulator();
    quiet.add(quietSpeech);
    const detected = detectSpeech(quiet, { minRms: 0.015, minSpeechRatio: 0.12 });
    expect(detected.speech).toBe(true);
    expect(detected.threshold).toBeLessThan(0.015);
  });

  it('no confunde un ruido constante con voz', () => {
    const noise = Buffer.alloc(48_000 * 2 * 2);
    for (let i = 0; i < noise.length; i += 2) noise.writeInt16LE(200, i);
    const accumulator = new PcmAccumulator();
    accumulator.add(noise);
    expect(detectSpeech(accumulator, { minRms: 0.015 }).speech).toBe(false);
  });

  it('preprocesa audio suave y elimina retumbo grave', () => {
    const samples = 48_000;
    const quiet = Buffer.alloc(samples * 2 * 2);
    for (let i = 0; i < samples; i += 1) {
      const value = Math.round(400 * Math.sin((2 * Math.PI * 300 * i) / 48_000));
      quiet.writeInt16LE(value, i * 4);
      quiet.writeInt16LE(value, i * 4 + 2);
    }
    const processed = preprocessPcm(quiet, { targetRms: 0.08, maxGain: 5 });
    const accumulator = new PcmAccumulator(Math.max(processed.length, 2));
    accumulator.add(processed);
    expect(accumulator.rms).toBeGreaterThan(0.02);
  });

  it('genera un WAV valido', () => {
    const wav = pcmToWav(Buffer.alloc(1_000));
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.subarray(8, 12).toString()).toBe('WAVE');
    expect(wav.length).toBe(1_044);
  });

  it('decide barge-in solo si KaraKord esta hablando y habla otro', () => {
    expect(shouldBargeIn({ enabled: true, speakingUserId: 'u1', botUserId: 'bot', playerPlaying: true })).toBe(true);
    expect(shouldBargeIn({ enabled: true, speakingUserId: 'bot', botUserId: 'bot', playerPlaying: true })).toBe(false);
    expect(shouldBargeIn({ enabled: false, speakingUserId: 'u1', botUserId: 'bot', playerPlaying: true })).toBe(false);
  });
});

describe('TTS menciones', () => {
  it('no lee IDs numéricos', () => {
    const clean = sanitizeTtsText('Hola <@123456789012345678> y 123456789012345678');
    expect(clean).not.toMatch(/\d{10,}/);
  });
});
