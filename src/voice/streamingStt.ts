/**
 * STT en streaming local con Vosk.
 *
 * El servidor Vosk escucha PCM 16 kHz mono por TCP y devuelve líneas JSON con
 * parciales y finales. Este cliente baja el audio de Discord (48 kHz estéreo)
 * a 16 kHz mono y mantiene una sesión por utterance. Si Vosk no responde o
 * falla, el llamador cae al STT por lotes de siempre.
 */
import { createConnection, type Socket } from 'node:net';

export interface StreamingSttOptions {
  /** `host:puerto` o `tcp://host:puerto`. */
  url: string;
  /** Palabras o nombres que el reconocedor debe favorecer (separados por espacios). */
  hotwords?: string;
  /** Tiempo máximo para recibir el final al cerrar la sesión. */
  timeoutMs?: number;
  /** Se llama con cada transcripción parcial, útil para diagnósticos. */
  onPartial?: (text: string) => void;
  /** Etiqueta para métricas: vosk-stream, sherpa-stream, etc. */
  providerLabel?: string;
}

export interface StreamingSttResult {
  text: string;
  confidence: number;
  latencyMs: number;
  provider: string;
  /** El reconocedor predijo que la persona terminó su turno. */
  turnComplete?: boolean;
}

/** Forma común de una sesión de STT en vivo, sea local o de ElevenLabs. */
export interface LiveSttSession {
  write(pcm48Stereo: Buffer): void;
  finish(timeoutMs?: number): Promise<StreamingSttResult | null>;
  cancel(): void;
}

interface VoskWord {
  word?: unknown;
  conf?: unknown;
}

interface VoskMessage {
  type?: unknown;
  text?: unknown;
  words?: unknown;
  confidence?: unknown;
}

/**
 * Baja 48 kHz estéreo s16le a 16 kHz mono. Promedia cada tres frames para
 * reducir aliasing sin depender de ffmpeg por hablante.
 */
export class Pcm48StereoDownsampler {
  private leftover: Buffer<ArrayBufferLike> = Buffer.alloc(0);

  write(chunk: Buffer): Buffer {
    if (chunk.length === 0) return Buffer.alloc(0);
    const input = this.leftover.length > 0 ? Buffer.concat([this.leftover, chunk]) : chunk;
    const frames = Math.floor(input.length / 4);
    const groups = Math.floor(frames / 3);
    if (groups === 0) {
      this.leftover = input;
      return Buffer.alloc(0);
    }
    const output = Buffer.alloc(groups * 2);
    for (let group = 0; group < groups; group += 1) {
      let sum = 0;
      for (let frame = 0; frame < 3; frame += 1) {
        const offset = (group * 3 + frame) * 4;
        sum += input.readInt16LE(offset) + input.readInt16LE(offset + 2);
      }
      const sample = Math.max(-32768, Math.min(32767, Math.round(sum / 6)));
      output.writeInt16LE(sample, group * 2);
    }
    this.leftover = input.subarray(groups * 3 * 4);
    return output;
  }

  reset(): void {
    this.leftover = Buffer.alloc(0);
  }
}

/**
 * El modelo de Sherpa no expone una confianza acústica por palabra. Usamos una
 * estimación conservadora para que los finales vacíos, de una sola palabra o
 * con basura caigan al STT por lotes en vez de tomarse como verdad.
 */
export function estimateTranscriptConfidence(text: string): number {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 0;
  const words = clean.split(' ').filter(Boolean);
  if (clean.length < 4) return 0.2;
  if (words.length < 2) return 0.5;
  if (clean.length < 8) return 0.55;
  if (/(.)\1{5,}/u.test(clean)) return 0.5;
  if (/[^\p{L}\p{N}\s.,!?¿¡'’"-]/u.test(clean)) return 0.5;
  // Sherpa puede devolver inglés o basura con una confianza heurística alta.
  // Eso no debe saltarse el STT por lotes: si hay varias palabras funcionales
  // inglesas, se manda a Abacus para que transcriba con contexto de español.
  const englishMarkers = new Set([
    'the', 'and', 'you', 'your', 'what', 'when', 'where', 'who', 'why',
    'how', 'this', 'that', 'with', 'from', 'have', 'are', 'was', 'were',
    'will', 'would', 'could', 'should', 'just', 'know', 'like', 'not',
    'but', 'can', 'all', 'for', 'too', 'very', 'there', 'their', 'they',
    'i', 'im', "i'm", 'its', "it's", 'do', 'did', 'does', 'is',
  ]);
  const englishHits = words.filter((word) =>
    englishMarkers.has(word.toLowerCase().replace(/[^a-z']/g, '')),
  ).length;
  if (words.length >= 3 && englishHits >= Math.max(2, Math.ceil(words.length * 0.4))) {
    return 0.4;
  }
  return 0.95;
}

export class StreamingSttSession {
  private readonly socket: Socket;
  private readonly downsampler = new Pcm48StereoDownsampler();
  private readonly timeoutMs: number;
  private readonly onPartial?: (text: string) => void;
  private readonly providerLabel: string;
  private readonly hotwords?: string;
  private readonly createdAt = Date.now();
  private buffer = '';
  private partial = '';
  private finals: string[] = [];
  private words: VoskWord[] = [];
  private lastConfidence: number | null = null;
  private ending = false;
  private settled = false;
  private failed: Error | null = null;
  private finishStartedAt = 0;
  private finishTimer?: NodeJS.Timeout;
  private resolveDone: ((result: StreamingSttResult | null) => void) | null = null;
  private readonly donePromise: Promise<StreamingSttResult | null>;

  constructor(options: StreamingSttOptions) {
    this.timeoutMs = Math.max(200, options.timeoutMs ?? 1_500);
    this.onPartial = options.onPartial;
    this.providerLabel = options.providerLabel ?? 'vosk-stream';
    this.hotwords = options.hotwords?.trim().slice(0, 500) || undefined;
    const { host, port } = parseUrl(options.url);
    this.donePromise = new Promise((resolve) => {
      this.resolveDone = resolve;
    });
    this.socket = createConnection({ host, port });
    this.socket.setNoDelay(true);
    // El servidor acepta un header JSON opcional antes del PCM. Se escribe
    // primero para que el orden se mantenga aunque el socket aún conecte.
    if (this.hotwords) {
      this.socket.write(`${JSON.stringify({ type: 'config', hotwords: this.hotwords })}\n`);
    }
    this.socket.on('data', (chunk: Buffer) => this.receive(chunk));
    this.socket.on('error', (error: Error) => {
      this.failed = error;
      this.settle(null);
    });
    this.socket.on('close', () => {
      this.settle(null);
    });
  }

  /** Alimenta audio 48 kHz estéreo s16le decodificado de Discord. */
  write(pcm48Stereo: Buffer): void {
    if (this.ending || this.settled || this.failed) return;
    const pcm16 = this.downsampler.write(pcm48Stereo);
    if (pcm16.length === 0) return;
    try {
      this.socket.write(pcm16);
    } catch (error) {
      this.failed = error instanceof Error ? error : new Error(String(error));
    }
  }

  /** Cierra la entrada y espera el final de Vosk (o el timeout). */
  async finish(timeoutMs = this.timeoutMs): Promise<StreamingSttResult | null> {
    if (!this.ending) {
      this.ending = true;
      this.finishStartedAt = Date.now();
      try {
        this.socket.end();
      } catch {
        this.settle(null);
        return this.donePromise;
      }
      this.finishTimer = setTimeout(() => {
        // Si el servidor acepta la conexión pero no responde, no dejamos un
        // socket abierto por cada utterance.
        try {
          this.socket.destroy();
        } catch {
          // ya estaba cerrado
        }
        this.settle(null);
      }, Math.max(200, timeoutMs));
      this.finishTimer.unref?.();
    }
    return this.donePromise;
  }

  cancel(): void {
    this.ending = true;
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = undefined;
    try {
      this.socket.destroy();
    } catch {
      // ya estaba cerrado
    }
    this.settle(null);
  }

  private receive(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.handleMessage(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  private handleMessage(line: string): void {
    let message: VoskMessage;
    try {
      message = JSON.parse(line) as VoskMessage;
    } catch {
      return;
    }
    const type = typeof message.type === 'string' ? message.type : '';
    if (type === 'partial') {
      const text = typeof message.text === 'string' ? message.text.trim() : '';
      if (text && text !== this.partial) {
        this.partial = text;
        this.onPartial?.(text);
      }
      return;
    }
    if (type === 'final') {
      const text = typeof message.text === 'string' ? message.text.trim() : '';
      if (text) this.finals.push(text);
      if (Array.isArray(message.words)) {
        this.words.push(...(message.words as VoskWord[]));
      }
      if (typeof message.confidence === 'number' && Number.isFinite(message.confidence)) {
        this.lastConfidence = message.confidence;
      }
      this.partial = '';
      return;
    }
    if (type === 'done') this.settle();
  }

  private settle(forced?: null): void {
    if (this.settled) return;
    this.settled = true;
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = undefined;
    if (forced === null || this.failed) {
      this.resolveDone?.(null);
      return;
    }
    const text = [...this.finals, this.partial].join(' ').replace(/\s+/g, ' ').trim();
    if (!text) {
      this.resolveDone?.(null);
      return;
    }
    const confidences = this.words
      .map((word) => (typeof word.conf === 'number' ? word.conf : Number.NaN))
      .filter((value) => Number.isFinite(value));
    const measured =
      confidences.length > 0
        ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length
        : 0;
    const measuredConfidence =
      this.lastConfidence ?? (confidences.length > 0 ? measured : 1);
    const confidence = Math.min(measuredConfidence, estimateTranscriptConfidence(text));
    const started = this.finishStartedAt || this.createdAt;
    this.resolveDone?.({
      text,
      confidence: Math.max(0, Math.min(1, confidence)),
      latencyMs: Math.max(0, Date.now() - started),
      provider: this.providerLabel,
    });
  }
}

function parseUrl(url: string): { host: string; port: number } {
  const clean = url.trim().replace(/^tcp:\/\//i, '');
  const separator = clean.lastIndexOf(':');
  if (separator <= 0) return { host: clean || '127.0.0.1', port: 2700 };
  const host = clean.slice(0, separator) || '127.0.0.1';
  const port = Number(clean.slice(separator + 1));
  return { host, port: Number.isFinite(port) && port > 0 ? port : 2700 };
}
