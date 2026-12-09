import { readFile, rm } from 'node:fs/promises';
import { basename } from 'node:path';
import type { SttConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { runCommand, type CommandRunner } from './process.js';
import { StreamingSttSession, type LiveSttSession } from './streamingStt.js';
import { ElevenLabsLiveSession, type LiveSocket } from './elevenLabsLive.js';

export interface SttResult {
  text: string;
  language: string;
  latencyMs: number;
  provider: string;
  /** Sonidos que no son habla (risas, aplausos…), si el proveedor los marca. */
  events?: string[];
  /** Voces distintas detectadas en el mismo audio (micrófono compartido). */
  speakers?: number;
}

export interface TranscribeOptions {
  /** Nombres y términos propios que el reconocedor debe acertar. */
  keyterms?: readonly string[];
}

/**
 * Limpia y acota los términos clave según los límites de ElevenLabs: hasta 50
 * caracteres y 5 palabras, sin `< > { } [ ] \`. Se quedan en 80 para no pasar
 * de 100, que encarece cada petición.
 */
export function cleanKeyterms(terms: readonly string[] = [], max = 80): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of terms) {
    const term = String(raw ?? '')
      .replace(/[<>{}[\]\\]/g, ' ')
      .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (term.length < 2 || term.length > 50) continue;
    if (term.split(' ').length > 5) continue;
    if (!/\p{L}/u.test(term)) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(term);
    if (result.length >= max) break;
  }
  return result;
}

const AUDIO_EVENTS: Array<[RegExp, string]> = [
  [/laugh|risa|chuckl|giggl/i, 'risas'],
  [/applau|aplaus|clap/i, 'aplausos'],
  [/cough|tos/i, 'tos'],
  [/sigh|suspir/i, 'suspiro'],
  [/music|m[uú]sica|sing|cant/i, 'música'],
  [/cry|sob|llant/i, 'llanto'],
  [/yawn|bostez/i, 'bostezo'],
];

/** Traduce la etiqueta de un sonido a una palabra corta en español, o la descarta. */
export function audioEventLabel(raw: string): string | null {
  const text = raw.replace(/[()[\]]/g, '').trim();
  for (const [pattern, label] of AUDIO_EVENTS) if (pattern.test(text)) return label;
  return null;
}

/**
 * Interpreta la respuesta de Scribe: separa el habla de los sonidos y cuenta
 * las voces. Si no trae palabras, usa el texto plano.
 */
export function parseScribeResponse(payload: unknown): {
  text: string;
  events: string[];
  speakers: number;
} | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const record = payload as { text?: unknown; words?: unknown };
  const words = Array.isArray(record.words) ? record.words : null;
  if (!words) {
    return typeof record.text === 'string' ? { text: record.text, events: [], speakers: 0 } : null;
  }
  let text = '';
  const events = new Set<string>();
  const speakers = new Set<string>();
  for (const entry of words) {
    if (typeof entry !== 'object' || entry === null) continue;
    const word = entry as { text?: unknown; type?: unknown; speaker_id?: unknown };
    const value = typeof word.text === 'string' ? word.text : '';
    if (word.type === 'audio_event') {
      const label = audioEventLabel(value);
      if (label) events.add(label);
      continue;
    }
    text += value;
    if (word.type === 'word' && typeof word.speaker_id === 'string') speakers.add(word.speaker_id);
  }
  return { text, events: [...events], speakers: speakers.size };
}

export interface SttServiceOptions {
  getConfig: () => SttConfig;
  logger: Logger;
  fetchImpl?: typeof fetch;
  runner?: CommandRunner;
  /** Binario ffmpeg para comprimir el audio antes de subirlo a Abacus. */
  ffmpegBin?: string;
  /** Desactiva la compresión (tests o entornos sin ffmpeg). */
  compactAudio?: boolean;
  /** Fábrica de WebSocket para el tiempo real de ElevenLabs (pruebas). */
  createLiveSocket?: (url: string, headers: Record<string, string>) => LiveSocket;
}

export class SttService {
  private liveFailures = 0;
  private liveDisabledUntil = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly runner: CommandRunner;
  private readonly ffmpegBin: string;
  private readonly compactAudio: boolean;

  constructor(private readonly options: SttServiceOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.runner = options.runner ?? runCommand;
    this.ffmpegBin = options.ffmpegBin ?? 'ffmpeg';
    this.compactAudio = options.compactAudio ?? true;
  }

  get enabled(): boolean {
    return this.options.getConfig().provider !== 'none';
  }

  /** Hay un STT local en streaming configurado y listo para usarse. */
  get streamingEnabled(): boolean {
    const config = this.options.getConfig();
    if (config.streamingProvider === 'elevenlabs') {
      return Boolean(config.elevenLabsApiKey) && Date.now() >= this.liveDisabledUntil;
    }
    return (
      (config.streamingProvider === 'vosk' || config.streamingProvider === 'sherpa') &&
      ((config.streamingUrl ?? config.voskUrl ?? '').trim().length > 0)
    );
  }

  /** Abre una sesión de STT en streaming por utterance. */
  openStream(
    options: {
      onPartial?: (text: string) => void;
      hotwords?: string;
      keyterms?: readonly string[];
    } = {},
  ): LiveSttSession | null {
    if (!this.streamingEnabled) return null;
    const config = this.options.getConfig();
    if (config.streamingProvider === 'elevenlabs') {
      return new ElevenLabsLiveSession({
        apiKey: config.elevenLabsApiKey ?? '',
        model: config.elevenLabsLiveModel || 'scribe_v3_live',
        ...(scribeLanguage(config.language) ? { language: scribeLanguage(config.language) } : {}),
        keyterms: config.elevenLabsKeyterms === false ? [] : (options.keyterms ?? []),
        turnPrediction: config.elevenLabsTurnPrediction !== false,
        timeoutMs: config.streamingTimeoutMs ?? 1500,
        ...(options.onPartial ? { onPartial: options.onPartial } : {}),
        onFailure: (reason) => this.noteLiveFailure(reason),
        ...(this.options.createLiveSocket ? { createSocket: this.options.createLiveSocket } : {}),
      });
    }
    return new StreamingSttSession({
      url: config.streamingUrl ?? config.voskUrl ?? '127.0.0.1:2700',
      timeoutMs: config.streamingTimeoutMs ?? 1500,
      providerLabel:
        config.streamingProvider === 'sherpa' ? 'sherpa-stream' : 'vosk-stream',
      ...(options.onPartial ? { onPartial: options.onPartial } : {}),
      ...(config.streamingProvider === 'sherpa' && options.hotwords?.trim()
        ? { hotwords: options.hotwords.trim() }
        : {}),
    });
  }

  /**
   * Tras varios fallos seguidos del tiempo real (clave, cuota, red) se deja de
   * intentar un rato: cada intento fallido retrasa la respuesta.
   */
  private noteLiveFailure(reason: string): void {
    this.liveFailures += 1;
    if (this.liveFailures < 3) return;
    this.liveFailures = 0;
    this.liveDisabledUntil = Date.now() + 5 * 60_000;
    this.options.logger.warn(
      { reason },
      'STT en tiempo real de ElevenLabs desactivado 5 minutos; se usa el STT por lotes',
    );
  }

  /** Un resultado válido del tiempo real borra la cuenta de fallos. */
  noteLiveSuccess(): void {
    this.liveFailures = 0;
  }

  async transcribe(wavPath: string, options: TranscribeOptions = {}): Promise<SttResult> {
    const config = this.options.getConfig();
    const started = Date.now();
    if (config.provider === 'none') throw new Error('STT no configurado');
    let extra: { events?: string[]; speakers?: number } = {};
    let text: string;
    if (config.provider === 'elevenlabs') {
      const scribe = await this.elevenLabs(wavPath, config, options);
      text = scribe.text;
      extra = {
        ...(scribe.events.length > 0 ? { events: scribe.events } : {}),
        ...(scribe.speakers > 1 ? { speakers: scribe.speakers } : {}),
      };
    } else {
      text =
        config.provider === 'whisper'
          ? await this.whisper(wavPath, config)
          : config.provider === 'http'
            ? await this.http(wavPath, config)
            : await this.abacus(wavPath, config);
    }
    const clean = text.replace(/\s+/g, ' ').trim();
    this.options.logger.debug({ ms: Date.now() - started, provider: config.provider }, 'Transcripcion lista');
    return {
      text: clean,
      language: config.language,
      latencyMs: Date.now() - started,
      provider: config.provider,
      ...extra,
    };
  }

  private async whisper(wavPath: string, config: SttConfig): Promise<string> {
    if (!config.whisperModel) throw new Error('Falta KARAKORD_STT_WHISPER_MODEL');
    const result = await this.runner(
      config.whisperBin,
      [
        '-m',
        config.whisperModel,
        '-f',
        wavPath,
        '-l',
        config.language,
        '-nt',
        '-np',
      ],
      { timeoutMs: 120_000 },
    );
    if (result.code !== 0) throw new Error(`whisper fallo: ${result.stderr.slice(0, 300)}`);
    return cleanWhisperOutput(result.stdout);
  }

  private async http(wavPath: string, config: SttConfig): Promise<string> {
    if (!config.httpUrl) throw new Error('Falta KARAKORD_STT_HTTP_URL');
    const data = await readFile(wavPath);
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(data)], { type: 'audio/wav' }), basename(wavPath));
    form.append('model', config.httpModel);
    form.append('language', config.language);
    const response = await this.fetchImpl(config.httpUrl, {
      method: 'POST',
      headers: config.httpToken ? { authorization: `Bearer ${config.httpToken}` } : undefined,
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error(`STT HTTP ${response.status}`);
    const payload = (await response.json()) as { text?: unknown };
    if (typeof payload.text !== 'string') throw new Error('STT HTTP sin texto');
    return payload.text;
  }

  /**
   * ElevenLabs Scribe: multipart con el audio comprimido a MP3 16 kHz mono.
   * Aprovecha los términos clave (nombres de la gente del canal), separa los
   * sonidos del habla y, si se pide, cuenta las voces del mismo micrófono.
   */
  private async elevenLabs(
    wavPath: string,
    config: SttConfig,
    options: TranscribeOptions = {},
  ): Promise<{ text: string; events: string[]; speakers: number }> {
    if (!config.elevenLabsApiKey) {
      throw new Error('Falta KARAKORD_STT_ELEVENLABS_API_KEY (o KARAKORD_TTS_ELEVENLABS_API_KEY)');
    }
    const source = await this.compactFile(wavPath);
    try {
      const data = await readFile(source);
      const keyterms = config.elevenLabsKeyterms === false ? [] : cleanKeyterms(options.keyterms);
      const request = async (
        model: string,
        withKeyterms: boolean,
      ): Promise<{ ok: true; payload: unknown } | { ok: false; status: number; detail: string }> => {
        const form = new FormData();
        form.append(
          'file',
          new Blob([new Uint8Array(data)], { type: source === wavPath ? 'audio/wav' : 'audio/mpeg' }),
          basename(source),
        );
        form.append('model_id', model);
        const language = scribeLanguage(config.language);
        if (language) form.append('language_code', language);
        form.append('tag_audio_events', 'true');
        if (config.elevenLabsDiarize) form.append('diarize', 'true');
        if (withKeyterms) for (const term of keyterms) form.append('keyterms', term);
        const response = await this.fetchImpl('https://api.elevenlabs.io/v1/speech-to-text', {
          method: 'POST',
          headers: { 'xi-api-key': config.elevenLabsApiKey ?? '' },
          body: form,
          signal: AbortSignal.timeout(60_000),
        });
        if (!response.ok) {
          const detail = await response.text().catch(() => '');
          return { ok: false, status: response.status, detail: detail.slice(0, 200) };
        }
        return { ok: true, payload: (await response.json()) as unknown };
      };

      const model = config.elevenLabsModel || 'scribe_v3';
      let result = await request(model, keyterms.length > 0);
      // Si la cuenta no admite el modelo o los términos clave, se reintenta
      // sin lo nuevo en vez de dejar la llamada sin oído.
      if (!result.ok && [400, 404, 422].includes(result.status)) {
        this.options.logger.warn(
          { status: result.status, model, keyterms: keyterms.length },
          'ElevenLabs rechazó la petición de STT; se reintenta en modo básico',
        );
        result = await request(model === 'scribe_v1' ? model : 'scribe_v2', false);
        if (!result.ok && [400, 404, 422].includes(result.status)) {
          result = await request('scribe_v1', false);
        }
      }
      if (!result.ok) {
        throw new Error(`STT ElevenLabs HTTP ${result.status}: ${result.detail}`);
      }
      const parsed = parseScribeResponse(result.payload);
      if (!parsed) throw new Error('STT ElevenLabs sin texto');
      return parsed;
    } finally {
      if (source !== wavPath) await rm(source, { force: true }).catch(() => undefined);
    }
  }

  /** Comprime a MP3 16 kHz mono y devuelve la ruta; si falla, deja el WAV. */
  private async compactFile(wavPath: string): Promise<string> {
    if (!this.compactAudio) return wavPath;
    const mp3Path = `${wavPath}.stt.mp3`;
    try {
      const result = await this.runner(
        this.ffmpegBin,
        ['-y', '-v', 'error', '-i', wavPath, '-ar', '16000', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '48k', mp3Path],
        { timeoutMs: 20_000 },
      );
      if (result.code === 0) return mp3Path;
    } catch (error) {
      this.options.logger.debug({ err: error }, 'Fallo la compresion para STT');
    }
    return wavPath;
  }

  /**
   * Discord entrega PCM 48 kHz estéreo. Subirlo tal cual multiplica por ~50 el
   * peso del request y agrega cientos de milisegundos. Lo pasamos a MP3 16 kHz
   * mono (voz) antes de mandarlo; si ffmpeg falla, se usa el WAV original.
   */
  private async compactForAbacus(wavPath: string): Promise<{ data: string; format: string }> {
    if (!this.compactAudio) {
      return { data: (await readFile(wavPath)).toString('base64'), format: 'wav' };
    }
    const mp3Path = `${wavPath}.stt.mp3`;
    try {
      const result = await this.runner(
        this.ffmpegBin,
        [
          '-y',
          '-v',
          'error',
          '-i',
          wavPath,
          '-ar',
          '16000',
          '-ac',
          '1',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '48k',
          mp3Path,
        ],
        { timeoutMs: 20_000 },
      );
      if (result.code === 0) {
        return { data: (await readFile(mp3Path)).toString('base64'), format: 'mp3' };
      }
      this.options.logger.debug(
        { code: result.code, stderr: result.stderr.slice(0, 200) },
        'No se pudo comprimir el audio para Abacus; se usa el WAV original',
      );
    } catch (error) {
      this.options.logger.debug({ err: error }, 'Fallo la compresión para Abacus');
    } finally {
      await rm(mp3Path, { force: true }).catch(() => undefined);
    }
    return { data: (await readFile(wavPath)).toString('base64'), format: 'wav' };
  }

  /**
   * Abacus.AI RouteLLM: el audio se manda como `input_audio` dentro de
   * `/v1/chat/completions`; el modelo devuelve la transcripción como texto.
   */
  private async abacus(wavPath: string, config: SttConfig): Promise<string> {
    if (!config.httpUrl) throw new Error('Falta KARAKORD_STT_HTTP_URL');
    if (!config.httpToken) throw new Error('Falta KARAKORD_STT_HTTP_TOKEN (API key de Abacus)');
    const audio = await this.compactForAbacus(wavPath);
    const model =
      config.httpModel && config.httpModel !== 'whisper-1'
        ? config.httpModel
        : 'gemini-3.5-flash-lite';
    const response = await this.fetchImpl(config.httpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.httpToken}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: 300,
        temperature: 0,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'input_audio',
                input_audio: { data: audio.data, format: audio.format },
              },
              {
                type: 'text',
                text: `Transcribe literalmente el habla de este audio. Idioma: ${config.language}. Ignorá ruido de fondo, música, toses o sonidos que no sean habla. Si no hay habla clara, devolvé solo una cadena vacía. Devuelve solo la transcripción, sin comentarios ni formato.`,
              },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error(`STT Abacus HTTP ${response.status}`);
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => {
          if (typeof part === 'string') return part;
          if (part && typeof part === 'object' && 'text' in part) {
            return String((part as { text?: unknown }).text ?? '');
          }
          return '';
        })
        .join(' ')
        .trim();
    }
    throw new Error('STT Abacus sin texto');
  }
}

export const SCRIBE_LANGUAGES: Record<string, string> = {
  es: 'spa',
  en: 'eng',
  pt: 'por',
  fr: 'fra',
  de: 'deu',
  it: 'ita',
  ja: 'jpn',
  ko: 'kor',
  zh: 'zho',
  ru: 'rus',
  ar: 'ara',
  hi: 'hin',
  tr: 'tur',
  nl: 'nld',
  pl: 'pol',
  id: 'ind',
  vi: 'vie',
  th: 'tha',
  uk: 'ukr',
  sv: 'swe',
  da: 'dan',
  fi: 'fin',
  no: 'nor',
  cs: 'ces',
  el: 'ell',
  he: 'heb',
  ro: 'ron',
  hu: 'hun',
  ca: 'cat',
  gl: 'glg',
  eu: 'eus',
};

/** Scribe espera ISO-639-3; la configuración usa ISO-639-1. */
function scribeLanguage(language: string): string | undefined {
  const key = (language ?? '').trim().toLowerCase();
  if (!key) return undefined;
  if (/^[a-z]{3}$/.test(key)) return key;
  return SCRIBE_LANGUAGES[key] ?? SCRIBE_LANGUAGES[key.split('-')[0] ?? ''];
}

export function cleanWhisperOutput(stdout: string): string {
  return stdout
    .split('\n')
    .map((line) => line.replace(/^\s*\[[^\]]*\]\s*/, '').trim())
    .filter((line) => line.length > 0 && !/^whisper/i.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeSpeechText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Descarta alucinaciones típicas del STT cuando el audio solo tiene ruido o
 * música. No filtra frases normales que casualmente mencionen música.
 */
export function isLikelyNoiseTranscript(text: string): boolean {
  const normalized = text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length <= 1) return true;
  if (/^(musica|aplausos|risas|silencio|ruido|sonido|sonidos)$/.test(normalized)) return true;
  return /(gracias por ver( el video)?|suscribete( al canal)?|subtitulos (realizados|por)|subtitulado por|amara org|www amara org|comparte este video|dale like)/.test(
    normalized,
  );
}

/**
 * Decide si una transcripción va dirigida al bot. Acepta el nombre principal,
 * el apodo y alias adicionales para tolerar cómo los transcribe whisper.
 */
export function mentionsBotName(
  transcript: string,
  options: { botName?: string; aliases?: string[] } = {},
): boolean {
  const text = normalizeSpeechText(transcript);
  if (!text) return false;
  const names = [options.botName, ...(options.aliases ?? [])]
    .filter((name): name is string => typeof name === 'string' && name.trim().length >= 2)
    .map(normalizeSpeechText);
  return names.some(
    (name) =>
      new RegExp(`\\b${escapeRegExp(name)}\\b`, 'u').test(text) ||
      fuzzyNameMatch(text, name),
  );
}

/**
 * Tolera variantes fonéticas del STT ("KaraKord" → "karakor", "karacord", "karakort").
 * Exige la misma inicial y una distancia chica; no aplica a nombres cortos.
 */
function fuzzyNameMatch(text: string, name: string): boolean {
  if (name.length < 5) return false;
  const maxDistance = name.length >= 7 ? 3 : 2;
  for (const token of text.split(/[^\p{L}\p{N}]+/u)) {
    if (!token) continue;
    // El STT a veces se come el arranque del nombre ("KaraKord" → "isa").
    if (
      token.length >= 3 &&
      token.length < name.length &&
      name.endsWith(token) &&
      name.length - token.length <= 2
    ) {
      return true;
    }
    // El STT puede agregar un arranque ("Kara" → "Cara"); comparar también
    // las ventanas del token que tengan un largo parecido al nombre.
    for (let start = 0; start <= Math.max(0, token.length - name.length + 1); start += 1) {
      const window = token.slice(start, start + name.length);
      if (
        window.length >= name.length - 1 &&
        window[0] === name[0] &&
        levenshtein(window, name) <= maxDistance
      ) {
        return true;
      }
    }
    if (token[0] !== name[0]) continue;
    if (Math.abs(token.length - name.length) > maxDistance) continue;
    if (levenshtein(token, name) <= maxDistance) return true;
  }
  return false;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_value, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        (current[j - 1] ?? 0) + 1,
        (previous[j] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

export function shouldRespondToTranscript(
  transcript: string,
  options: { respondToAll?: boolean; botName?: string; aliases?: string[] } = {},
): boolean {
  if (!normalizeSpeechText(transcript)) return false;
  if (options.respondToAll) return true;
  return mentionsBotName(transcript, options);
}
