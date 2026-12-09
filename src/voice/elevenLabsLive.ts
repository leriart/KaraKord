/**
 * STT en tiempo real con ElevenLabs Scribe Live.
 *
 * Una sesión por utterance, con la misma forma que el cliente de Vosk/Sherpa:
 * `write` recibe el audio de Discord (48 kHz estéreo), `finish` cierra el turno
 * y devuelve el texto. El audio se manda a 16 kHz mono por WebSocket.
 *
 * Con la estrategia `turn_prediction` el servidor confirma el texto en cuanto
 * predice que la persona terminó de hablar; eso se devuelve como
 * `turnComplete` para que la llamada no espere de más ni corte a media frase.
 *
 * Si algo falla (clave, cuota, red), la sesión devuelve `null` y el llamador
 * usa el STT por lotes de siempre.
 */
import { Pcm48StereoDownsampler, type StreamingSttResult } from './streamingStt.js';

/** Lo mínimo de un WebSocket que se usa aquí; permite inyectar uno falso. */
export interface LiveSocket {
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error', listener: (event: unknown) => void): void;
  addEventListener(type: 'close', listener: () => void): void;
}

export interface ElevenLabsLiveOptions {
  apiKey: string;
  model?: string;
  language?: string;
  /** Nombres y términos propios; el tiempo real admite pocos y cortos. */
  keyterms?: readonly string[];
  /** Usa la predicción de fin de turno del modelo. */
  turnPrediction?: boolean;
  timeoutMs?: number;
  onPartial?: (text: string) => void;
  /** Se llama una vez si la sesión falla, con un motivo sin datos sensibles. */
  onFailure?: (reason: string) => void;
  createSocket?: (url: string, headers: Record<string, string>) => LiveSocket;
}

const SAMPLE_RATE = 16_000;
/** ~100 ms de audio por mensaje: pocas tramas sin añadir retraso apreciable. */
const CHUNK_BYTES = SAMPLE_RATE * 2 * 0.1;
const MAX_PENDING_BYTES = SAMPLE_RATE * 2 * 20;

const FATAL_MESSAGES = new Set([
  'error',
  'auth_error',
  'quota_exceeded',
  'unaccepted_terms',
  'rate_limited',
  'queue_overflow',
  'resource_exhausted',
  'session_time_limit_exceeded',
  'input_error',
  'invalid_request',
  'chunk_size_exceeded',
  'transcriber_error',
]);

/** Términos clave válidos para el tiempo real: hasta 40, de 20 caracteres como máximo. */
export function liveKeyterms(terms: readonly string[] = []): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  let total = 0;
  for (const raw of terms) {
    const term = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (term.length < 2 || term.length > 20) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    if (total + term.length > 800) break;
    seen.add(key);
    result.push(term);
    total += term.length;
    if (result.length >= 40) break;
  }
  return result;
}

export function liveSessionUrl(options: {
  model: string;
  language?: string;
  keyterms: readonly string[];
  turnPrediction: boolean;
}): string {
  const params = new URLSearchParams({
    model_id: options.model,
    audio_format: 'pcm_16000',
    commit_strategy: options.turnPrediction ? 'turn_prediction' : 'manual',
  });
  if (options.language) params.set('language_code', options.language);
  for (const term of options.keyterms) params.append('keyterms', term);
  return `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params.toString()}`;
}

function defaultSocket(url: string, headers: Record<string, string>): LiveSocket {
  // El WebSocket de Node acepta cabeceras en el segundo argumento (undici).
  const Socket = WebSocket as unknown as new (
    url: string,
    init: { headers: Record<string, string> },
  ) => LiveSocket;
  return new Socket(url, { headers });
}

export class ElevenLabsLiveSession {
  private readonly socket: LiveSocket | null;
  private readonly downsampler = new Pcm48StereoDownsampler();
  private readonly timeoutMs: number;
  private readonly options: ElevenLabsLiveOptions;
  private readonly createdAt = Date.now();
  private open = false;
  private ending = false;
  private settled = false;
  private failed = false;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private committed: string[] = [];
  private partial = '';
  /** El servidor confirmó el turno por su cuenta y no llegó más habla después. */
  private predictedEnd = false;
  private finishStartedAt = 0;
  private finishTimer?: NodeJS.Timeout;
  private resolveDone: ((result: StreamingSttResult | null) => void) | null = null;
  private readonly donePromise: Promise<StreamingSttResult | null>;

  constructor(options: ElevenLabsLiveOptions) {
    this.options = options;
    this.timeoutMs = Math.max(200, options.timeoutMs ?? 1_500);
    this.donePromise = new Promise((resolve) => {
      this.resolveDone = resolve;
    });
    let socket: LiveSocket | null = null;
    try {
      socket = (options.createSocket ?? defaultSocket)(
        liveSessionUrl({
          model: options.model || 'scribe_v3_live',
          ...(options.language ? { language: options.language } : {}),
          keyterms: liveKeyterms(options.keyterms),
          turnPrediction: options.turnPrediction !== false,
        }),
        { 'xi-api-key': options.apiKey },
      );
    } catch {
      this.fail('no se pudo abrir la conexión');
    }
    this.socket = socket;
    if (!socket) return;
    socket.addEventListener('open', () => {
      this.open = true;
      this.flush(false);
      if (this.ending) this.commit();
    });
    socket.addEventListener('message', (event) => this.receive(event.data));
    socket.addEventListener('error', () => this.fail('error de conexión'));
    socket.addEventListener('close', () => {
      if (this.settled) return;
      // Un cierre con texto confirmado sigue siendo un resultado válido.
      if (this.committed.length > 0 || this.partial) this.settle();
      else this.fail('conexión cerrada');
    });
  }

  /** Alimenta audio 48 kHz estéreo s16le decodificado de Discord. */
  write(pcm48Stereo: Buffer): void {
    if (this.ending || this.settled || this.failed) return;
    const pcm16 = this.downsampler.write(pcm48Stereo);
    if (pcm16.length === 0) return;
    if (this.pendingBytes + pcm16.length > MAX_PENDING_BYTES) return;
    this.pending.push(pcm16);
    this.pendingBytes += pcm16.length;
    this.predictedEnd = false;
    if (this.open && this.pendingBytes >= CHUNK_BYTES) this.flush(false);
  }

  /** Cierra el turno y espera el texto confirmado (o el timeout). */
  async finish(timeoutMs = this.timeoutMs): Promise<StreamingSttResult | null> {
    if (this.ending) return this.donePromise;
    this.ending = true;
    this.finishStartedAt = Date.now();
    if (this.settled) return this.donePromise;
    // Si el modelo ya dio el turno por terminado y no quedó audio, no hace
    // falta pedir otra confirmación.
    if (this.predictedEnd && this.pendingBytes === 0 && this.committed.length > 0) {
      this.settle();
      return this.donePromise;
    }
    this.finishTimer = setTimeout(() => {
      // Sin confirmación a tiempo se entrega lo que haya; vacío cae al lote.
      this.settle();
    }, Math.max(200, timeoutMs));
    this.finishTimer.unref?.();
    if (this.open) this.commit();
    return this.donePromise;
  }

  cancel(): void {
    this.ending = true;
    this.failed = true;
    this.settle(null);
  }

  private commit(): void {
    this.flush(true);
  }

  private flush(commit: boolean): void {
    if (!this.socket || !this.open || this.settled) return;
    // Un commit sin audio pendiente lleva 20 ms de silencio: el mensaje exige audio.
    const audio =
      this.pendingBytes > 0 ? Buffer.concat(this.pending) : Buffer.alloc(commit ? 640 : 0);
    this.pending = [];
    this.pendingBytes = 0;
    if (audio.length === 0) return;
    try {
      this.socket.send(
        JSON.stringify({
          message_type: 'input_audio_chunk',
          audio_base_64: audio.toString('base64'),
          commit,
          sample_rate: SAMPLE_RATE,
        }),
      );
    } catch {
      this.fail('no se pudo enviar audio');
    }
  }

  private receive(data: unknown): void {
    let message: { message_type?: unknown; text?: unknown };
    try {
      message = JSON.parse(typeof data === 'string' ? data : String(data)) as typeof message;
    } catch {
      return;
    }
    const type = typeof message.message_type === 'string' ? message.message_type : '';
    const text = typeof message.text === 'string' ? message.text.trim() : '';
    if (type === 'partial_transcript') {
      if (text && text !== this.partial) {
        this.partial = text;
        this.predictedEnd = false;
        this.options.onPartial?.([...this.committed, text].join(' '));
      }
      return;
    }
    if (type === 'committed_transcript' || type === 'committed_transcript_with_timestamps') {
      if (text && this.committed[this.committed.length - 1] !== text) this.committed.push(text);
      this.partial = '';
      if (this.ending) this.settle();
      else this.predictedEnd = this.options.turnPrediction !== false;
      return;
    }
    if (type === 'commit_throttled' || type === 'insufficient_audio_activity') {
      // No habrá más confirmación para este cierre: se entrega lo que haya.
      if (this.ending) this.settle();
      return;
    }
    if (FATAL_MESSAGES.has(type)) {
      // Con texto ya confirmado, se aprovecha; si no, el llamador usa el lote.
      if (this.committed.length > 0) this.settle();
      else this.fail(type);
    }
  }

  private fail(reason: string): void {
    if (this.settled) return;
    if (!this.failed) {
      this.failed = true;
      this.options.onFailure?.(reason);
    }
    this.settle(null);
  }

  private settle(forced?: null): void {
    if (this.settled) return;
    this.settled = true;
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = undefined;
    try {
      this.socket?.close();
    } catch {
      // ya estaba cerrado
    }
    const text = [...this.committed, this.partial].join(' ').replace(/\s+/g, ' ').trim();
    if (forced === null || !text) {
      this.resolveDone?.(null);
      return;
    }
    const started = this.finishStartedAt || this.createdAt;
    this.resolveDone?.({
      text,
      // Texto confirmado por el modelo: fiable. Un parcial sin confirmar, menos.
      confidence: this.partial ? 0.7 : 0.95,
      latencyMs: Math.max(0, Date.now() - started),
      provider: 'elevenlabs-live',
      turnComplete: this.predictedEnd && !this.partial,
    });
  }
}
