import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { join } from 'node:path';
import type { TtsConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { sha256, stripEmojis, stripMarkdown, truncate } from '../util/text.js';
import { runCommand, type CommandRunner } from './process.js';
import { pcmToWav } from './audio.js';
import { humanizeSpeech, type SpeechStyle } from './prosody.js';
import { normalizeAudioTags, stripAudioTags, supportsAudioTags } from './audioTags.js';


export interface TtsResult {
  path: string;
  durationMs: number;
  voiceMessage: boolean;
  provider: string;
  cached: boolean;
  waveform?: string;
}

export interface TtsServiceOptions {
  getConfig: () => TtsConfig;
  logger: Logger;
  fetchImpl?: typeof fetch;
  runner?: CommandRunner;
  cacheDir?: string;
}

export interface SynthesizeOptions {
  rate?: string;
  pitch?: string;
  volume?: string;
  style?: SpeechStyle;
  /** Velocidad elegida para todo el turno. */
  speed?: number;
  /** Texto anterior para mantener la prosodia entre trozos (ElevenLabs). */
  previousText?: string;
  /** Texto siguiente para mantener la prosodia entre trozos (ElevenLabs). */
  nextText?: string;
  /**
   * `false` conserva el comportamiento anterior (sin expandir abreviaturas ni
   * insertar pausas). Por defecto se aplica prosodia.
   */
  prosody?: boolean;
  /**
   * En llamadas no hace falta medir duración ni waveform de cada trozo: ambas
   * cosas invocan ffprobe/ffmpeg y suman latencia. Las notas de voz siguen con
   * el comportamiento actual (por defecto `false`).
   */
  skipWaveform?: boolean;
}

interface EdgeProsody {
  rate: string;
  pitch: string;
  volume: string;
}

const TTS_PIPELINE_VERSION = '21';
const OGG_MAGIC = Buffer.from('OggS');
const RIFF_MAGIC = Buffer.from('RIFF');
/** Supertonic no acepta velocidades menores a 0.7. */
const SUPERTONIC_MIN_SPEED = 0.7;

export class TtsService {
  private readonly fetchImpl: typeof fetch;
  private readonly runner: CommandRunner;
  private readonly cacheDir: string;

  constructor(private readonly options: TtsServiceOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.runner = options.runner ?? runCommand;
    this.cacheDir = options.cacheDir ?? options.getConfig().cacheDir;
  }

  get enabled(): boolean {
    return this.options.getConfig().provider !== 'none';
  }

  async synthesize(
    text: string,
    overrideVoice?: string,
    options: SynthesizeOptions = {},
  ): Promise<TtsResult> {
    const config = this.options.getConfig();
    if (config.provider === 'none') throw new Error('TTS no configurado');
    const script =
      options.prosody === false
        ? null
        : humanizeSpeech(text, {
            style: options.style,
            maxChars: config.maxChars,
            pauseInsertion: config.provider !== 'supertonic',
          });
    const clean = sanitizeTtsText(script?.text ?? text, config.maxChars);
    if (!clean) throw new Error('No hay texto para sintetizar');
    const voice = overrideVoice ?? config.voice;
    const voiceIdentity =
      config.provider === 'elevenlabs' ? config.elevenLabsVoiceId ?? voice : voice;
    const edgeProsody = resolveEdgeProsody(config, script, options);
    const key = sha256(
      `${TTS_PIPELINE_VERSION}|${config.provider}|${voiceIdentity}|${options.speed ?? ''}|${config.httpUrl ?? ''}|${config.httpModel}|${config.abacusStyle ?? ''}|${config.piperModel ?? ''}|${config.piperSpeaker ?? ''}|${config.piperBin ?? ''}|${config.elevenLabsModel}|${config.elevenLabsStability ?? ''}|${config.elevenLabsSimilarity ?? ''}|${config.elevenLabsStyle ?? ''}|${config.elevenLabsSpeakerBoost ?? ''}|${config.elevenLabsOptimize ?? ''}|${config.elevenLabsSpeed ?? ''}|${config.elevenLabsLanguage ?? ''}|${config.pitchSemitones ?? 0}|${config.supertonicUrl}|${config.supertonicVoice}|${config.supertonicLang}|${config.supertonicSpeed}|${edgeProsody.rate}|${edgeProsody.pitch}|${edgeProsody.volume}|${options.style ?? ''}|${options.previousText ?? ''}|${options.nextText ?? ''}|${clean}`,
    );
    const target = join(this.cacheDir, `${key}.ogg`);
    const metaPath = join(this.cacheDir, `${key}.json`);
    await mkdir(this.cacheDir, { recursive: true });
    const skipWaveform = options.skipWaveform === true;

    if (await exists(target)) {
      if (await isValidOgg(target)) {
        const durationMs = skipWaveform ? 0 : await this.durationMs(target, config.ffprobe);
        const waveform = skipWaveform ? undefined : await this.waveform(target, config.ffmpeg);
        return { path: target, durationMs, voiceMessage: true, provider: config.provider, cached: true, waveform };
      }
      // Una síntesis interrumpida pudo dejar un .ogg parcial. No se sirve.
      await rm(target, { force: true }).catch(() => undefined);
    }

    // Directorio único por llamada: dos síntesis simultáneas del mismo texto
    // no comparten input ni se borran los archivos entre sí.
    const tempDir = await mkdtemp(join(this.cacheDir, 'tmp-'));
    const outputPath = join(tempDir, 'output.ogg');
    try {
      let audio: Buffer;
      let format: 'ogg' | 'wav' | 'mp3';
      switch (config.provider) {
        case 'edge':
          audio = await this.edge(clean, config, voice, tempDir, edgeProsody);
          format = 'mp3';
          break;
        case 'piper':
          audio = await this.piper(clean, config, tempDir);
          format = 'wav';
          break;
        case 'elevenlabs':
          audio = await this.elevenLabs(clean, config, voice, options);
          format = sniffFormat(audio);
          break;
        case 'http':
          audio = await this.http(clean, config, voice);
          format = sniffFormat(audio);
          break;
        case 'openai':
          audio = await this.openai(clean, config, voice);
          format = sniffFormat(audio);
          break;
        case 'abacus':
          audio = await this.abacus(clean, config, voice, options.style);
          format = sniffFormat(audio);
          break;
        case 'supertonic':
          audio = await this.supertonic(clean, config, options.style, options.speed);
          format = sniffFormat(audio);
          break;
        default:
          throw new Error(`Proveedor TTS desconocido: ${config.provider}`);
      }

      const pitch = config.pitchSemitones ?? 0;
      // El desplazamiento de tono se aplica siempre con el mismo filtro para que
      // la voz suene igual en llamada, en nota de voz y en cualquier audio.
      const pitchFilter =
        pitch !== 0
          ? `rubberband=pitch=${pitchFactor(pitch).toFixed(5)}:pitchq=quality`
          : undefined;
      if (format === 'ogg' && audio.subarray(0, 4).equals(OGG_MAGIC) && !pitchFilter) {
        await writeFile(outputPath, audio);
      } else {
        const inputPath = join(tempDir, `input.${format}`);
        await writeFile(inputPath, audio);
        // Supertonic sintetiza cada frase por separado y su nivel puede variar
        // varios dB entre frases. Nivelamos por RMS antes de Opus para que la
        // voz no suba y baje a mitad de una respuesta.
        const leveled =
          config.provider === 'supertonic'
            ? await this.supertonicFilters(inputPath, config)
            : undefined;
        const filters = [leveled, pitchFilter].filter(Boolean).join(',') || undefined;
        const convertArgs = [
          '-y',
          '-i',
          inputPath,
          '-c:a',
          'libopus',
          '-b:a',
          '64k',
          '-ar',
          '48000',
          '-ac',
          '1',
          '-application',
          'voip',
        ];
        if (filters) convertArgs.push('-af', filters);
        convertArgs.push(outputPath);
        const convert = await this.runner(config.ffmpeg, convertArgs, { timeoutMs: 30_000 });
        if (convert.code !== 0) throw new Error(`ffmpeg fallo: ${convert.stderr.slice(0, 300)}`);
      }

      // El rename es atómico: nadie ve un archivo a medio escribir.
      await rename(outputPath, target);
      const durationMs = skipWaveform ? 0 : await this.durationMs(target, config.ffprobe);
      const waveform = skipWaveform ? undefined : await this.waveform(target, config.ffmpeg);
      await writeFile(
        metaPath,
        JSON.stringify({
          provider: config.provider,
          voice: voiceIdentity,
          text: clean,
          prosody: edgeProsody,
          style: options.style ?? null,
          durationMs,
          at: Date.now(),
        }),
        'utf8',
      );
      return { path: target, durationMs, voiceMessage: true, provider: config.provider, cached: false, waveform };
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async cleanup(maxAgeMs = 30 * 24 * 60 * 60 * 1_000): Promise<number> {
    const { readdir } = await import('node:fs/promises');
    let removed = 0;
    try {
      const files = await readdir(this.cacheDir);
      const cutoff = Date.now() - maxAgeMs;
      for (const file of files) {
        const path = join(this.cacheDir, file);
        try {
          const info = await stat(path);
          if (info.mtimeMs < cutoff && (info.isFile() || info.isDirectory())) {
            await rm(path, { force: true, recursive: info.isDirectory() });
            removed += 1;
          }
        } catch {
          // archivo removido por otro proceso
        }
      }
    } catch {
      // cache inexistente
    }
    return removed;
  }

  private async edge(
    text: string,
    config: TtsConfig,
    voice: string,
    tempDir: string,
    prosody: EdgeProsody,
  ): Promise<Buffer> {
    const { EdgeTTS } = await import('node-edge-tts');
    const lang = voice.split('-').slice(0, 2).join('-') || 'es-AR';
    const tts = new EdgeTTS({
      voice,
      lang,
      outputFormat: 'audio-24khz-96kbitrate-mono-mp3',
      pitch: prosody.pitch,
      rate: prosody.rate,
      volume: prosody.volume,
      saveSubtitles: false,
      timeout: 20_000,
    });
    const out = join(tempDir, 'edge.mp3');
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await tts.ttsPromise(text, out);
        return await readFile(out);
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('429') || attempt === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 1_200 * (attempt + 1)));
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Edge TTS falló');
  }

  private async piper(text: string, config: TtsConfig, tempDir: string): Promise<Buffer> {
    if (!config.piperModel) throw new Error('Falta KARAKORD_TTS_PIPER_MODEL');
    const wav = join(tempDir, 'piper.wav');
    const args = ['--model', config.piperModel, '--output_file', wav];
    if (config.piperSpeaker) args.push('--speaker', config.piperSpeaker);
    const result = await this.runner(config.piperBin, args, { input: text, timeoutMs: 60_000 });
    if (result.code !== 0) throw new Error(`piper fallo: ${result.stderr.slice(0, 300)}`);
    return readFile(wav);
  }

  private async elevenLabs(
    text: string,
    config: TtsConfig,
    voice: string,
    options: SynthesizeOptions = {},
  ): Promise<Buffer> {
    if (!config.elevenLabsApiKey) throw new Error('Falta KARAKORD_TTS_ELEVENLABS_API_KEY');
    const voiceId = config.elevenLabsVoiceId ?? voice;
    // /stream empieza a devolver audio antes de terminar la síntesis: menos
    // latencia percibida en llamadas aunque aquí se espere el buffer completo.
    // `optimize_streaming_latency` solo existe en la familia v2 (flash, turbo,
    // multilingual). v3, v3 Conversational, v4 y v4 Turbo rechazan la petición
    // entera con 400 unsupported_model, así que se manda solo cuando aplica.
    const params = new URLSearchParams({ output_format: 'opus_48000_64' });
    if (supportsStreamingLatency(config.elevenLabsModel)) {
      params.set('optimize_streaming_latency', String(config.elevenLabsOptimize ?? 3));
    }
    const response = await this.fetchImpl(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?${params.toString()}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'xi-api-key': config.elevenLabsApiKey,
          accept: 'audio/ogg',
        },
        body: JSON.stringify({
          // v3/v4 entienden las etiquetas de audio; los demás modelos las
          // leerían en voz alta, así que ahí se quitan.
          text: textForModel(text, config.elevenLabsModel),
          model_id: config.elevenLabsModel,
          apply_text_normalization: 'on',
          ...(config.elevenLabsLanguage ? { language_code: config.elevenLabsLanguage } : {}),
          ...(options.previousText
            ? { previous_text: truncate(options.previousText, 1_000) }
            : {}),
          ...(options.nextText ? { next_text: truncate(options.nextText, 1_000) } : {}),
          voice_settings: {
            ...elevenLabsVoiceSettings(config),
          },
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`ElevenLabs HTTP ${response.status}: ${detail.slice(0, 300)}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  private async http(text: string, config: TtsConfig, voice: string): Promise<Buffer> {
    if (!config.httpUrl) throw new Error('Falta KARAKORD_TTS_HTTP_URL');
    const response = await this.fetchImpl(config.httpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.httpToken ? { authorization: `Bearer ${config.httpToken}` } : {}),
      },
      body: JSON.stringify({ text, voice }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`TTS HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }

  /**
   * Compatible con OpenAI `/v1/audio/speech` (Speaches, Kokoro-FastAPI,
   * LocalAI, etc.). Pide WAV para poder convertirlo a Ogg/Opus con ffmpeg.
   */
  private async openai(text: string, config: TtsConfig, voice: string): Promise<Buffer> {
    if (!config.httpUrl) throw new Error('Falta KARAKORD_TTS_HTTP_URL');
    const response = await this.fetchImpl(config.httpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.httpToken ? { authorization: `Bearer ${config.httpToken}` } : {}),
      },
      body: JSON.stringify({
        model: config.httpModel || 'tts-1',
        input: text,
        voice,
        response_format: 'wav',
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`TTS OpenAI HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }

  /**
   * Abacus.AI RouteLLM: el TTS vive en `/v1/chat/completions`, con
   * `modalities: ["text", "audio"]`. La respuesta trae el audio en base64
   * dentro de `choices[0].message.audio.data`.
   */
  private async abacus(
    text: string,
    config: TtsConfig,
    voice: string,
    speechStyle?: SpeechStyle,
  ): Promise<Buffer> {
    if (!config.httpUrl) throw new Error('Falta KARAKORD_TTS_HTTP_URL');
    if (!config.httpToken) throw new Error('Falta KARAKORD_TTS_HTTP_TOKEN (API key de Abacus)');
    const model =
      config.httpModel && config.httpModel !== 'tts-1' ? config.httpModel : 'gpt-audio-mini';
    const style = config.abacusStyle?.trim() || abacusStyleFor(speechStyle);
    const instruction = style
      ? `Decí el siguiente texto ${style}, sin agregar nada:\n\n${text}`
      : `Lee el siguiente texto en voz alta, sin agregar nada más:\n\n${text}`;
    const response = await this.fetchImpl(config.httpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.httpToken}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'user',
            content: instruction,
          },
        ],
        modalities: ['text', 'audio'],
        audio: { voice, format: 'wav' },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`TTS Abacus HTTP ${response.status}`);
    const payload = (await response.json()) as {
      choices?: Array<{
        message?: {
          audio?: { data?: unknown; format?: unknown };
          audios?: Array<{ data?: unknown; format?: unknown }>;
        };
      }>;
    };
    const message = payload.choices?.[0]?.message;
    const audio = message?.audio ?? message?.audios?.find((item) => typeof item?.data === 'string');
    const raw = audio?.data;
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('TTS Abacus sin audio');
    const base64 = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
    const bytes = Buffer.from(base64, 'base64');
    const format = typeof audio?.format === 'string' ? audio.format.toLowerCase() : '';
    // Gemini TTS devuelve PCM L16 crudo (24 kHz, mono); el resto ya viene
    // en un contenedor que `sniffFormat` puede reconocer.
    if (format === 'l16' || format === 'pcm' || format === 's16le') {
      return pcmToWav(bytes, 24_000, 1);
    }
    return bytes;
  }

  /**
   * Mide el RMS del WAV de Supertonic y devuelve un filtro de ganancia fija
   * hacia -21 dB de media, con limitador para no saturar. La ganancia fija (en
   * vez de un normalizador dinámico) mantiene el mismo nivel entre frases.
   */
  private async supertonicFilters(inputPath: string, config: TtsConfig): Promise<string> {
    // Supertonic deja ~0.4 s al inicio y ~0.7 s al final de cada frase. Ese
    // silencio hacía que el ritmo se sintiera lento e irregular; se recorta
    // solo en los bordes, sin tocar las pausas internas.
    const trim =
      'silenceremove=start_periods=1:start_duration=0.02:start_threshold=-50dB';
    const trimmed = `${trim},highpass=f=70,areverse,${trim},areverse`;
    const probe = await this.runner(
      config.ffmpeg,
      [
        '-hide_banner',
        '-nostats',
        '-i',
        inputPath,
        '-af',
        `${trimmed},volumedetect`,
        '-f',
        'null',
        '-',
      ],
      { timeoutMs: 30_000 },
    );
    if (probe.code !== 0) return 'highpass=f=70,alimiter=limit=0.75:level=false';
    const match = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i.exec(probe.stderr);
    if (!match) return 'highpass=f=70,alimiter=limit=0.75:level=false';
    const mean = Number(match[1]);
    if (!Number.isFinite(mean)) return 'highpass=f=70,alimiter=limit=0.75:level=false';
    const gain = Math.max(-12, Math.min(18, -21 - mean));
    // Fades cortos para que los bordes de cada trozo no hagan clic al
    // encadenarse en Discord.
    return `${trimmed},volume=${gain.toFixed(2)}dB,alimiter=limit=0.75:level=false,afade=t=in:st=0:d=0.012,areverse,afade=t=in:st=0:d=0.012,areverse`;
  }

  /**
   * TTS local Supertonic 3. El servidor mantiene el modelo cargado y devuelve
   * WAV; la velocidad es fija y el estilo solo aporta etiquetas de expresión.
   */
  private async supertonic(
    text: string,
    config: TtsConfig,
    speechStyle?: SpeechStyle,
    speedOverride?: number,
  ): Promise<Buffer> {
    const base = (config.supertonicUrl ?? 'http://127.0.0.1:2710').replace(/\/+$/, '');
    const speed = Math.max(
      SUPERTONIC_MIN_SPEED,
      Math.min(2.0, speedOverride ?? config.supertonicSpeed ?? 1.2),
    );
    // Un suspiro ocasional ayuda a que "cansada" no suene solo más lento.
    const expressive =
      speechStyle === 'tired' && !/<sigh>/i.test(text) ? `<sigh> ${text}` : text;
    const response = await this.fetchImpl(`${base}/synthesize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: expressive,
        voice: config.supertonicVoice ?? 'F1',
        lang: config.supertonicLang ?? 'es',
        speed,
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`Supertonic HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }

  private async waveform(path: string, ffmpeg: string): Promise<string | undefined> {
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), 'karakord-wave-'));
      const pcmPath = join(dir, 'audio.pcm');
      await promisify(execFile)(ffmpeg, ['-y', '-i', path, '-ac', '1', '-ar', '16000', '-f', 's16le', pcmPath], {
        timeout: 15_000,
      });
      const pcm = await readFile(pcmPath);
      const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
      const peaks = 256;
      const segment = Math.max(1, Math.floor(samples.length / peaks));
      const bytes = Buffer.alloc(peaks);
      for (let i = 0; i < peaks; i += 1) {
        let peak = 0;
        const start = i * segment;
        const end = Math.min(start + segment, samples.length);
        for (let j = start; j < end; j += 1) {
          const value = Math.abs(samples[j] ?? 0);
          if (value > peak) peak = value;
        }
        bytes[i] = Math.round((peak / 32768) * 255);
      }
      return bytes.toString('base64');
    } catch {
      return undefined;
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async durationMs(path: string, ffprobe: string): Promise<number> {
    try {
      const result = await this.runner(
        ffprobe,
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path],
        { timeoutMs: 5_000 },
      );
      const seconds = Number(result.stdout.trim());
      return Number.isFinite(seconds) ? Math.round(seconds * 1_000) : 0;
    } catch (error) {
      this.options.logger.debug({ err: error }, 'No se pudo medir el audio');
      return 0;
    }
  }
}

function resolveEdgeProsody(
  config: TtsConfig,
  script: ReturnType<typeof humanizeSpeech> | null,
  options: SynthesizeOptions,
): EdgeProsody {
  const styled = options.style !== undefined ? script : null;
  const rate = options.rate ?? styled?.rate ?? config.edgeRate;
  const pitch = options.pitch ?? styled?.pitch ?? config.edgePitch;
  const volume = options.volume ?? styled?.volume ?? '+0%';
  return {
    rate: validEdgeValue(rate, '%', config.edgeRate),
    pitch: validEdgeValue(pitch, 'Hz', config.edgePitch),
    volume: validEdgeValue(volume, '%', '+0%'),
  };
}

function validEdgeValue(value: string, unit: '%' | 'Hz', fallback: string): string {
  return new RegExp(`^[+-]\\d+(?:\\.\\d+)?${unit === '%' ? '%' : 'Hz'}$`).test(value)
    ? value
    : fallback;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Solo la familia v2 (flash, turbo v2.5 y multilingual v2) acepta
 * `optimize_streaming_latency`. v3, v3 Conversational, v4 y v4 Turbo lo
 * rechazan con 400 unsupported_model.
 */
function supportsStreamingLatency(model: string): boolean {
  return /^eleven_(flash_v2_5|turbo_v2_5|multilingual_v2)$/i.test(model.trim());
}

/** Factor multiplicativo de tono para un desplazamiento en semitonos. */
function pitchFactor(semitones: number): number {
  return Math.pow(2, semitones / 12);
}

/** Ajusta estabilidad, estilo y velocidad de ElevenLabs al tono del turno. */
function elevenLabsVoiceSettings(config: TtsConfig): Record<string, unknown> {
  // La identidad de la voz debe ser estable durante toda la llamada. El
  // estilo emocional se trabaja con prosodia/texto, no moviendo style/stability
  // en cada turno: eso hacía que la voz pareciera cambiar de persona.
  const speed = Math.max(0.7, Math.min(1.2, config.elevenLabsSpeed ?? 1));
  return {
    stability: clamp01(config.elevenLabsStability ?? 0.55),
    similarity_boost: clamp01(config.elevenLabsSimilarity ?? 0.9),
    style: clamp01(config.elevenLabsStyle ?? 0.35),
    use_speaker_boost: config.elevenLabsSpeakerBoost ?? true,
    speed: Number(speed.toFixed(2)),
  };
}

/** Instrucción de tono para proveedores que aceptan estilo en el prompt (Abacus). */
function abacusStyleFor(style?: SpeechStyle): string | undefined {
  switch (style) {
    case 'warm':
      return 'con una voz cálida, cercana y pausada';
    case 'excited':
      return 'con una voz animada y sonriente';
    case 'tired':
      return 'con una voz cansada y suave';
    case 'serious':
      return 'con una voz seria y pausada';
    default:
      return undefined;
  }
}

export function sanitizeTtsText(text: string, maxChars = 500): string {
  const clean = stripEmojis(stripMarkdown(text))
    .replace(/<@!?\d+>/g, '')
    .replace(/<@&\d+>/g, '')
    .replace(/<#\d+>/g, '')
    .replace(/@(everyone|here)/gi, '')
    .replace(/\b\d{15,25}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return truncate(clean, maxChars, '').trim();
}

/** Texto tal como debe ir al modelo: con etiquetas si las entiende, limpias si no. */
export function textForModel(text: string, model: string): string {
  return supportsAudioTags(model) ? normalizeAudioTags(text) : stripAudioTags(text);
}

export function sniffFormat(buffer: Buffer): 'ogg' | 'wav' | 'mp3' {
  if (buffer.subarray(0, 4).equals(OGG_MAGIC)) return 'ogg';
  if (buffer.subarray(0, 4).equals(RIFF_MAGIC)) return 'wav';
  return 'mp3';
}

async function exists(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

/** Un Ogg válido empieza por "OggS"; evita servir restos de una síntesis rota. */
async function isValidOgg(path: string): Promise<boolean> {
  try {
    const data = await readFile(path);
    return data.byteLength > 4 && data.subarray(0, 4).equals(OGG_MAGIC);
  } catch {
    return false;
  }
}
