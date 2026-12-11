/**
 * Voz incremental: corta la respuesta del modelo en frases mientras se genera
 * y las sintetiza en paralelo con la reproducción. El objetivo no es streaming
 * de audio a nivel de proveedor, sino que la primera frase suene en cuanto
 * existe en vez de esperar a que termine toda la respuesta.
 *
 * El modulo es agnostico de Discord y de TTS: recibe una cola de texto, una
 * funcion de sintesis y una funcion de reproduccion, lo que permite probarlo
 * sin red, sin audio y sin reloj real.
 */
import type { TtsResult } from './tts.js';

/** Directivas internas del bot que nunca deben convertirse en audio. */
const DIRECTIVE_RE = /\[\[[^\]]*\]\]/g;
const NO_REPLY_RE = /\bNO_REPLY\b/giu;
const SENTENCE_END_RE = /[.!?…]+["'»”’)\]*_~`]*(?=\s)/gu;
const STRONG_CLAUSE_RE = /[;:—–]\s+/gu;
const COMMA_RE = /,\s+/gu;

export interface SpeechChunkerOptions {
  /** Longitud minima para permitir el primer corte por coma. */
  firstMinChars?: number;
  /** Longitud minima de un trozo cortado por coma o punto y coma. */
  minChars?: number;
  /** Longitud maxima de un trozo antes de cortar por espacio. */
  maxChars?: number;
  /**
   * Agrupa oraciones hasta el final del párrafo (línea vacía) en vez de
   * sintetizar cada frase por separado. Así la intensidad y el ritmo se
   * calculan por párrafo.
   */
  paragraphMode?: boolean;
  /** En modo párrafo, emite la primera frase en cuanto está lista. */
  eagerFirstChunk?: boolean;
}

/**
 * Cola de texto asincrona: el productor (stream de tokens) empuja trozos y el
 * consumidor (sintesis) los recoge en orden. `close()` despierta a los que
 * esperan y termina la iteracion.
 */
export class AsyncTextQueue implements AsyncIterable<string> {
  private items: string[] = [];
  private waiters: Array<(result: IteratorResult<string>) => void> = [];
  private closed = false;

  push(text: string): void {
    if (this.closed || !text) return;
    this.items.push(text);
    this.wake();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.wake();
  }

  private wake(): void {
    while (this.waiters.length > 0) {
      const resolve = this.waiters.shift();
      if (!resolve) break;
      if (this.items.length > 0) {
        resolve({ value: this.items.shift() as string, done: false });
      } else if (this.closed) {
        resolve({ value: undefined, done: true });
      } else {
        this.waiters.unshift(resolve);
        break;
      }
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: (): Promise<IteratorResult<string>> => {
        if (this.items.length > 0) {
          return Promise.resolve({ value: this.items.shift() as string, done: false });
        }
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

/**
 * Acumula tokens y emite frases completas. Mantiene un remanente entre
 * llamadas para no cortar palabras ni directivas a la mitad.
 */
export class SpeechChunker {
  private buffer = '';
  private emittedAny = false;
  private readonly firstMinChars: number;
  private readonly minChars: number;
  private readonly maxChars: number;
  private readonly paragraphMode: boolean;
  private readonly eagerFirstChunk: boolean;

  constructor(options: SpeechChunkerOptions = {}) {
    this.firstMinChars = Math.max(1, options.firstMinChars ?? 14);
    this.minChars = Math.max(1, options.minChars ?? 24);
    this.maxChars = Math.max(this.minChars, options.maxChars ?? 180);
    this.paragraphMode = options.paragraphMode ?? false;
    this.eagerFirstChunk = options.eagerFirstChunk ?? false;
  }

  /** Añade texto y devuelve los trozos listos para sintetizar. */
  push(token: string): string[] {
    if (!token) return [];
    this.buffer += token;
    return this.drain(false);
  }

  /** Cierra el flujo y devuelve lo que quede pendiente. */
  flush(): string[] {
    return this.drain(true);
  }

  /** Texto retenido a la espera de más tokens (util para diagnostico/tests). */
  get pending(): string {
    return this.buffer;
  }

  private drain(force: boolean): string[] {
    const chunks: string[] = [];
    while (true) {
      const chunk = this.take(force);
      if (chunk === null) break;
      if (chunk) chunks.push(chunk);
      if (force && !this.buffer.trim()) break;
    }
    return chunks;
  }

  /**
   * Extrae un trozo. Devuelve null si hay que esperar mas tokens y "" si lo
   * consumido no tenia nada pronunciable (markdown, emojis, directivas).
   */
  private take(force: boolean): string | null {
    let text = this.buffer
      .replace(DIRECTIVE_RE, ' ')
      .replace(NO_REPLY_RE, ' ')
      .replace(/^\s+/, '');
    // Una directiva sin cerrar (p. ej. "[[lea") no debe llegar al TTS.
    let held = '';
    const open = text.lastIndexOf('[[');
    if (open >= 0 && text.indexOf(']]', open) < 0) {
      held = text.slice(open);
      text = text.slice(0, open);
    }
    if (!text.trim()) {
      this.buffer = held;
      return null;
    }

    const cut = force ? text.trimEnd().length : this.boundary(text);
    if (cut <= 0) {
      this.buffer = text + held;
      return null;
    }

    const chunk = text.slice(0, cut).trim();
    this.buffer = text.slice(cut).replace(/^\s+/, '') + held;
    if (!chunk) return '';
    if (!isSpeakable(chunk)) return '';
    this.emittedAny = true;
    return chunk;
  }

  /** Posicion de corte o -1 si aun no conviene emitir. */
  private boundary(text: string): number {
    const minSentence = this.emittedAny ? this.minChars : this.firstMinChars;

    // Modo párrafo: no cortar en cada punto. Se espera a la línea vacía o al
    // límite duro para que el TTS procese varias frases juntas.
    if (this.paragraphMode) {
      // La primera frase sale antes para que la respuesta no espere a que se
      // cierre todo el párrafo. Después se agrupa por párrafo.
      if (this.eagerFirstChunk && !this.emittedAny) {
        // Primera frase completa: es suficientemente corta para empezar antes
        // y suficientemente larga para cubrir la síntesis del bloque siguiente.
        SENTENCE_END_RE.lastIndex = 0;
        for (let match = SENTENCE_END_RE.exec(text); match; match = SENTENCE_END_RE.exec(text)) {
          const end = match.index + match[0].length;
          if (end >= this.firstMinChars && end <= this.maxChars + 24) return end;
        }
      }
      // Un párrafo termina en una línea vacía, no en cada salto de línea.
      const paragraph = /\n\s*\n/.exec(text);
      if (paragraph) return paragraph.index + paragraph[0].length;
      if (text.length >= this.maxChars) {
        let sentenceEnd = -1;
        SENTENCE_END_RE.lastIndex = 0;
        for (let match = SENTENCE_END_RE.exec(text); match; match = SENTENCE_END_RE.exec(text)) {
          const end = match.index + match[0].length;
          if (end > this.maxChars) break;
          sentenceEnd = end;
        }
        if (sentenceEnd >= minSentence) return sentenceEnd;
        const window = text.slice(0, this.maxChars);
        const space = window.lastIndexOf(' ');
        return space >= this.minChars ? space + 1 : this.maxChars;
      }
      return -1;
    }

    // 1) Fin de frase seguido de espacio: maxima naturalidad y baja latencia.
    SENTENCE_END_RE.lastIndex = 0;
    for (let match = SENTENCE_END_RE.exec(text); match; match = SENTENCE_END_RE.exec(text)) {
      const end = match.index + match[0].length;
      if (end > this.maxChars + 24) break;
      // No cortar frases muy cortas: se acumulan con la siguiente para que
      // Supertonic no cambie de tono en cada mini-frase.
      if (end >= minSentence) return end;
    }

    // 2) Salto de linea: parrafo nuevo.
    const newline = text.indexOf('\n');
    if (newline >= 0) return newline + 1;

    // 3) Frase larga: cortar en una coma o pausa fuerte para no acumular.
    // El primer trozo puede ser mas corto para que el audio empiece antes.
    const softLimit = this.emittedAny
      ? this.maxChars
      : Math.min(this.maxChars, this.firstMinChars);
    if (text.length >= softLimit) {
      const clause = firstClauseEnd(
        text,
        this.emittedAny ? this.minChars : this.firstMinChars,
        this.maxChars,
      );
      if (clause > 0) return clause;
    }

    // 3.5) Primer trozo sin puntuación ni coma: cortar en un espacio para que
    // el TTS empiece antes, aunque la frase todavía no haya terminado.
    if (!this.emittedAny && text.length >= 26) {
      const window = text.slice(0, 26);
      const space = window.lastIndexOf(' ');
      if (space >= this.firstMinChars) return space + 1;
    }

    // 4) Limite duro: cortar por el ultimo espacio antes de maxChars.
    if (text.length > this.maxChars) {
      const window = text.slice(0, this.maxChars);
      const space = Math.max(
        window.lastIndexOf(' '),
        window.lastIndexOf(','),
        window.lastIndexOf(';'),
      );
      return space >= this.minChars ? space + 1 : this.maxChars;
    }

    return -1;
  }
}

function firstClauseEnd(text: string, minChars: number, maxChars: number): number {
  let best = -1;
  for (const re of [STRONG_CLAUSE_RE, COMMA_RE]) {
    re.lastIndex = 0;
    for (let match = re.exec(text); match; match = re.exec(text)) {
      const end = match.index + match[0].length;
      if (end < minChars) continue;
      if (end > maxChars) break;
      best = end;
      break;
    }
    if (best > 0) return best;
  }
  return best;
}

function isSpeakable(text: string): boolean {
  const clean = text
    .replace(/https?:\/\/\S+/giu, ' ')
    .replace(/[`*_~#>|[\](){}]/g, ' ')
    .replace(/<@[!&]?\d+>/g, ' ');
  return /[\p{L}\p{N}]/u.test(clean);
}

/** Palabras normalizadas para comparar repeticiones de voz. */
function repeatWords(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * ¿`current` repite casi literalmente un trozo anterior? Compara el conjunto de
 * palabras (Jaccard) tras normalizar mayúsculas, diacríticos y puntuación.
 * Exige 12+ caracteres en el trozo nuevo y 0.9 de similitud: así no bloquea
 * coletillas cortas («sí, sí») ni frases parecidas con contenido distinto.
 */
export function isRepeatedVoiceChunk(previous: string, current: string): boolean {
  const now = repeatWords(current);
  const before = repeatWords(previous);
  if (now.join(' ').length < 12 || before.length === 0 || now.length === 0) return false;
  const previousSet = new Set(before);
  const currentSet = new Set(now);
  let common = 0;
  for (const word of currentSet) if (previousSet.has(word)) common += 1;
  const union = previousSet.size + currentSet.size - common;
  return union > 0 && common / union >= 0.9;
}

export interface IncrementalSpeechOptions<T extends TtsResult = TtsResult> {
  /** Trozos de texto en orden, normalmente desde AsyncTextQueue. */
  chunks: AsyncIterable<string>;
  synthesize: (
    text: string,
    context?: { previousText?: string; nextText?: string },
  ) => Promise<T>;
  play: (audio: T) => Promise<void>;
  /** Se consulta antes de sintetizar y antes de reproducir cada trozo. */
  cancelled?: () => boolean;
  /** Cuantos audios ya sintetizados se guardan por delante de la reproduccion. */
  maxBuffered?: number;
  onSynthesisError?: (error: unknown, text: string) => void;
  onPlayError?: (error: unknown, audio: T) => void;
  onStreamError?: (error: unknown) => void;
}

export interface IncrementalSpeechResult {
  /** Tiempo desde el inicio hasta que empezo el primer trozo, o null. */
  firstAudioMs: number | null;
  /** Instante absoluto en que empezo a sonar el primer trozo. */
  firstAudioAt: number | null;
  chunksPlayed: number;
  chunksFailed: number;
  /** True si se interrumpio por barge-in, salida del canal o error de audio. */
  cancelled: boolean;
}

/**
 * Sintetiza y reproduce en pipeline. La sintesis del trozo N+1 ocurre
 * mientras suena el trozo N, asi que no hay una pausa de TTS entre frases.
 */
export async function speakIncrementally<T extends TtsResult = TtsResult>(
  options: IncrementalSpeechOptions<T>,
): Promise<IncrementalSpeechResult> {
  const startedAt = Date.now();
  const buffered: T[] = [];
  const maxBuffered = Math.max(1, options.maxBuffered ?? 2);
  let consumerWaiter: (() => void) | null = null;
  let producerWaiter: (() => void) | null = null;
  let producerDone = false;
  let stopped = false;
  let chunksFailed = 0;
  let cancelled = false;

  const isCancelled = (): boolean => stopped || (options.cancelled?.() ?? false);
  const wakeConsumer = (): void => {
    const wake = consumerWaiter;
    consumerWaiter = null;
    wake?.();
  };
  const wakeProducer = (): void => {
    const wake = producerWaiter;
    producerWaiter = null;
    wake?.();
  };

  const producer = (async (): Promise<void> => {
    let previousText: string | undefined;
    try {
      for await (const text of options.chunks) {
        if (isCancelled()) break;
        while (buffered.length >= maxBuffered && !isCancelled()) {
          await new Promise<void>((resolve) => {
            producerWaiter = resolve;
          });
        }
        if (isCancelled()) break;
        if (!text.trim()) continue;
        try {
          const audio = await options.synthesize(
            text,
            previousText ? { previousText } : undefined,
          );
          previousText = text;
          if (isCancelled()) break;
          buffered.push(audio);
          wakeConsumer();
        } catch (error) {
          chunksFailed += 1;
          options.onSynthesisError?.(error, text);
        }
      }
    } catch (error) {
      options.onStreamError?.(error);
    } finally {
      producerDone = true;
      wakeConsumer();
    }
  })();

  let firstAudioMs: number | null = null;
  let firstAudioAt: number | null = null;
  let chunksPlayed = 0;
  try {
    while (true) {
      if (isCancelled()) {
        cancelled = true;
        break;
      }
      let audio = buffered.shift();
      if (audio) wakeProducer();
      while (!audio && !producerDone) {
        await new Promise<void>((resolve) => {
          consumerWaiter = resolve;
        });
        audio = buffered.shift();
        if (audio) wakeProducer();
      }
      if (!audio) break;
      if (isCancelled()) {
        cancelled = true;
        break;
      }
      if (firstAudioMs === null) {
        firstAudioAt = Date.now();
        firstAudioMs = firstAudioAt - startedAt;
      }
      try {
        await options.play(audio);
        chunksPlayed += 1;
      } catch (error) {
        options.onPlayError?.(error, audio);
        cancelled = true;
        break;
      }
    }
  } finally {
    stopped = true;
    wakeProducer();
    wakeConsumer();
    // No se espera al productor: puede estar bloqueado en la cola de texto si
    // el cerebro sigue generando. El cierre de la cola lo hara terminar.
    void producer.catch(() => undefined);
  }

  return { firstAudioMs, firstAudioAt, chunksPlayed, chunksFailed, cancelled };
}
