import { splitMessage, truncate } from '../util/text.js';

/**
 * Motor puro de ritmo humano.
 *
 * No duerme, no programa timers y no conoce Discord: solo calcula tiempos y
 * segmentos para que el responder los ejecute después. El azar siempre se
 * inyecta con una función `() => number` para poder probar con secuencias fijas.
 */

export type ChannelActivity = 'quiet' | 'normal' | 'active';

/** Fuente de azar. Debe devolver valores en [0, 1). */
export type Rng = () => number;

/**
 * Equivalente estructural a `settings.humanity.timing`. Se define aquí para
 * que el motor no dependa de SettingsService ni de la base de datos.
 */
export interface TimingConfig {
  enabled: boolean;
  readDelayMinMs: number;
  readDelayMaxMs: number;
  perCharMs: number;
  typingCharsPerSecond: number;
  maxTypingMs: number;
  segmentPauseMs: number;
  burstChance: number;
  maxBurstMessages: number;
  doubleTextChance: number;
  selfCorrectChance: number;
  lateReplyChance: number;
  lateReplyMinMs: number;
  lateReplyMaxMs: number;
}

export interface ReadDelayInput {
  /** Longitud del mensaje entrante que se está leyendo. */
  chars: number;
  config: TimingConfig;
  rng?: Rng;
  /** Si el bot fue mencionado o llamado directamente. */
  mentioned?: boolean;
  activity?: ChannelActivity;
  /** Calidez de la relación, de 0 a 1. */
  warmth?: number;
  /** Hora local del usuario, de 0 a 23. */
  localHour?: number;
}

export interface PlannedSegment {
  text: string;
  typingMs: number;
  /** Pausa antes de enviar el siguiente segmento; el último siempre es 0. */
  pauseAfterMs: number;
}

export interface SegmentPlan {
  segments: PlannedSegment[];
  burst: boolean;
  /** Suma del tiempo de escritura de todos los segmentos. */
  typingMs: number;
  /** Suma de las pausas entre segmentos. */
  pauseMs: number;
}

export interface ResponseTurnInput {
  /** Respuesta que el bot va a enviar. */
  text: string;
  config: TimingConfig;
  rng?: Rng;
  /** Mensaje entrante; se usa para el retardo de lectura. */
  incomingText?: string;
  incomingChars?: number;
  mentioned?: boolean;
  activity?: ChannelActivity;
  warmth?: number;
  localHour?: number;
  /** Los tres límites permiten cancelar una decisión desde el llamador. */
  allowLateReply?: boolean;
  allowDoubleText?: boolean;
  allowSelfCorrect?: boolean;
}

export interface ResponseTurnPlan {
  segments: PlannedSegment[];
  readDelayMs: number;
  typingMs: number;
  /**
   * Suma de todas las esperas planificadas: lectura, escritura, pausas entre
   * segmentos y, si toca, la respuesta tardía.
   */
  totalDelayMs: number;
  lateReplyMs?: number;
  doubleText?: boolean;
  selfCorrect?: boolean;
  reason: string;
}

/** Máximo de caracteres que Discord acepta en un mensaje normal. */
const MAX_SEGMENT_CHARS = 1_900;
const MAX_BURST_MESSAGES = 5;
/** Por debajo de esto una ráfaga de frases cortas se siente artificial. */
const MIN_BURST_CHARS = 60;
/** Una primera frase así de corta puede ir sola como apertura. */
const SHORT_FIRST_UNIT_CHARS = 120;
/** Se parten unidades enormes para que el empaquetado no quede degenerado. */
const MAX_UNIT_CHARS = 1_000;
const NEUTRAL_RNG: Rng = () => 0.5;

/**
 * RNG determinista (mulberry32). Misma semilla, misma secuencia.
 */
export function createSeededRng(seed: number): Rng {
  let state = Number.isFinite(seed) ? seed >>> 0 : 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Retardo de lectura acotado a [readDelayMinMs, readDelayMaxMs].
 * La longitud, la actividad, una mención, la calidez y la hora mueven el
 * resultado dentro de ese rango; nunca lo superan.
 */
export function computeReadDelay(input: ReadDelayInput): number {
  const { config } = input;
  if (!config.enabled) return 0;

  const min = Math.max(0, safeNumber(config.readDelayMinMs));
  const max = Math.max(min, safeNumber(config.readDelayMaxMs));
  if (max <= 0) return 0;

  const span = max - min;
  if (span === 0) return Math.round(min);

  const chars = Math.max(0, safeNumber(input.chars));
  const perChar = clamp(safeNumber(config.perCharMs), 0, 200);
  const lengthFactor = clamp((chars * perChar) / span, 0, 1);
  const position = 0.12 + lengthFactor * 0.68;

  // Un canal activo invita a contestar antes; uno tranquilo tarda más en notarse.
  const activityFactor = input.activity === 'quiet' ? 1.2 : input.activity === 'active' ? 0.85 : 1;
  // Si la llaman, la persona suele mirar y contestar antes.
  const mentionFactor = input.mentioned ? 0.45 : 1;
  const warmth = clamp(safeNumber(input.warmth, 0.5), 0, 1);
  const warmthFactor = 1 - warmth * 0.25;

  const hour = normalizeHour(input.localHour);
  const hourFactor = hour === undefined ? 1 : hour >= 23 || hour < 7 ? 1.25 : hour < 9 ? 1.1 : 1;

  const jitter = 0.85 + nextRandom(input.rng ?? NEUTRAL_RNG) * 0.3;
  const factor = clamp(
    position * activityFactor * mentionFactor * warmthFactor * hourFactor * jitter,
    0,
    1,
  );

  return Math.round(min + span * factor);
}

/**
 * Tiempo de escritura según caracteres y velocidad configurada, con jitter
 * humano y recorte en `maxTypingMs`.
 */
export function computeTypingMs(
  chars: number,
  config: TimingConfig,
  rng: Rng = NEUTRAL_RNG,
): number {
  if (!config.enabled) return 0;

  const count = Math.max(0, Math.floor(safeNumber(chars)));
  if (count === 0) return 0;

  const max = Math.max(0, safeNumber(config.maxTypingMs, 8_000));
  if (max === 0) return 0;

  const speed = clamp(safeNumber(config.typingCharsPerSecond, 18), 1, 100);
  const base = (count / speed) * 1_000;
  const jitter = 0.85 + nextRandom(rng) * 0.3;

  return Math.round(clamp(base * jitter, 0, max));
}

/**
 * Divide una respuesta en segmentos naturales y calcula su ritmo.
 *
 * - Si no hay ráfaga, la respuesta corta se conserva tal cual.
 * - Si hay ráfaga, agrupa frases/líneas/párrafos y respeta bloques de código,
 *   enlaces, URLs y marcas markdown básicas.
 * - El número de segmentos queda siempre entre 1 y `maxBurstMessages`.
 */
export function planSegments(
  text: string,
  config: TimingConfig,
  rng: Rng = NEUTRAL_RNG,
): SegmentPlan {
  const clean = normalizeText(text);
  if (clean.length === 0) return emptySegmentPlan();

  const maxSegments = normalizeMaxBurst(config.maxBurstMessages);

  if (!config.enabled) {
    return buildSegmentPlan(fitForDiscord(clean, maxSegments), config, false, rng);
  }

  const burstChance = clamp01(config.burstChance);
  const source = capForSegments(clean, maxSegments);
  const units = splitNaturalUnits(source);
  const canBurst =
    maxSegments > 1 &&
    units.length > 1 &&
    clean.length >= MIN_BURST_CHARS &&
    burstChance > 0;
  // Una respuesta larga se manda en varios mensajes: es como habla una
  // persona, no un bloque de texto. El resto de veces, ráfaga solo por azar.
  const longReply = clean.length >= 420;
  const burst = longReply || (canBurst && nextRandom(rng) < burstChance);

  if (!burst) {
    return buildSegmentPlan(fitForDiscord(clean, maxSegments), config, false, rng);
  }

  // Primera línea breve cuando aporta: deja la primera frase sola si es corta.
  let first: string | undefined;
  const rest = [...units];
  if (rest.length >= 2 && (rest[0]?.length ?? 0) <= SHORT_FIRST_UNIT_CHARS) {
    first = rest.shift();
  }

  const groupsWanted = Math.max(
    1,
    Math.min(maxSegments - (first ? 1 : 0), rest.length),
  );
  const groups = balancedGroups(rest, groupsWanted);

  // Si el empaquetado no cabe en Discord, se degrada a un reparto por texto.
  if (groups.some((group) => group.length > MAX_SEGMENT_CHARS)) {
    return buildSegmentPlan(fitForDiscord(clean, maxSegments), config, false, rng);
  }

  const texts = (first ? [first, ...groups] : groups).slice(0, maxSegments);
  if (texts.length <= 1) {
    // Respuesta larga sin unidades claras: se parte por longitud para que no
    // salga como un bloque único.
    if (longReply) {
      const parts = splitMessage(
        clean,
        Math.max(200, Math.ceil(clean.length / Math.min(3, maxSegments))),
      );
      if (parts.length > 1) {
        return buildSegmentPlan(parts.slice(0, maxSegments), config, true, rng);
      }
    }
    return buildSegmentPlan(fitForDiscord(clean, maxSegments), config, false, rng);
  }

  return buildSegmentPlan(texts, config, true, rng);
}

/**
 * Planifica un turno completo: lectura, segmentos, respuesta tardía,
 * double-text y autocorrección. No espera: solo devuelve la decisión.
 */
export function planResponseTurn(input: ResponseTurnInput): ResponseTurnPlan {
  const text = typeof input.text === 'string' ? input.text : '';
  const { config } = input;
  const rng = input.rng ?? NEUTRAL_RNG;

  if (normalizeText(text).length === 0) {
    return {
      segments: [],
      readDelayMs: 0,
      typingMs: 0,
      totalDelayMs: 0,
      reason: 'sin texto',
    };
  }

  const incomingChars = Math.max(
    0,
    safeNumber(input.incomingChars, input.incomingText?.length ?? 0),
  );
  const readDelayMs = computeReadDelay({
    chars: incomingChars,
    config,
    rng,
    mentioned: input.mentioned,
    activity: input.activity,
    warmth: input.warmth,
    localHour: input.localHour,
  });
  const plan = planSegments(text, config, rng);

  if (plan.segments.length === 0) {
    return {
      segments: [],
      readDelayMs: 0,
      typingMs: 0,
      totalDelayMs: 0,
      reason: 'sin texto',
    };
  }

  let lateReplyMs: number | undefined;
  if (input.allowLateReply !== false && shouldLateReply(config, rng)) {
    lateReplyMs = randomBetween(config.lateReplyMinMs, config.lateReplyMaxMs, rng);
  }

  const doubleText =
    input.allowDoubleText !== false &&
    shouldDoubleText(config, rng, { warmth: input.warmth })
      ? true
      : undefined;
  const selfCorrect =
    input.allowSelfCorrect !== false && shouldSelfCorrect(config, rng)
      ? true
      : undefined;

  const totalDelayMs =
    readDelayMs + plan.typingMs + plan.pauseMs + (lateReplyMs ?? 0);

  const reasons: string[] = [];
  if (!config.enabled) {
    reasons.push('ritmo desactivado');
  } else if (plan.burst) {
    reasons.push(`ráfaga de ${plan.segments.length} mensajes`);
  } else if (plan.segments.length === 1) {
    reasons.push('un mensaje');
  } else {
    reasons.push(`${plan.segments.length} mensajes`);
  }
  if (lateReplyMs !== undefined) reasons.push('respuesta tardía');
  if (doubleText) reasons.push('doble mensaje');
  if (selfCorrect) reasons.push('autocorrección');

  return {
    segments: plan.segments,
    readDelayMs,
    typingMs: plan.typingMs,
    totalDelayMs,
    lateReplyMs,
    doubleText,
    selfCorrect,
    reason: reasons.join(', '),
  };
}

/** Decide si el turno se contesta más tarde, respetando enabled y límites. */
export function shouldLateReply(
  config: TimingConfig,
  rng: Rng = NEUTRAL_RNG,
  allowed = true,
): boolean {
  if (!allowed || !config.enabled) return false;
  const chance = clamp01(config.lateReplyChance);
  if (chance <= 0) return false;
  if (Math.max(safeNumber(config.lateReplyMinMs), safeNumber(config.lateReplyMaxMs)) <= 0) {
    return false;
  }
  return nextRandom(rng) < chance;
}

/**
 * Decide si mandar un segundo mensaje con otro pensamiento.
 * Solo se permite en conversaciones cálidas (warmth >= 0.5) cuando se conoce
 * la calidez; el planificador emite como máximo un double-text por turno.
 */
export function shouldDoubleText(
  config: TimingConfig,
  rng: Rng = NEUTRAL_RNG,
  options: { warmth?: number; allowed?: boolean } = {},
): boolean {
  if (options.allowed === false || !config.enabled) return false;
  if (options.warmth !== undefined && clamp01(options.warmth) < 0.5) return false;
  const chance = clamp01(config.doubleTextChance);
  if (chance <= 0) return false;
  return nextRandom(rng) < chance;
}

/** Decide si el turno puede autocorregirse más tarde. */
export function shouldSelfCorrect(
  config: TimingConfig,
  rng: Rng = NEUTRAL_RNG,
  allowed = true,
): boolean {
  if (!allowed || !config.enabled) return false;
  const chance = clamp01(config.selfCorrectChance);
  if (chance <= 0) return false;
  return nextRandom(rng) < chance;
}

function emptySegmentPlan(): SegmentPlan {
  return { segments: [], burst: false, typingMs: 0, pauseMs: 0 };
}

function buildSegmentPlan(
  rawTexts: string[],
  config: TimingConfig,
  burst: boolean,
  rng: Rng,
): SegmentPlan {
  const texts = rawTexts.map((text) => text.trim()).filter(Boolean);
  const segments: PlannedSegment[] = [];
  let typingMs = 0;
  let pauseMs = 0;

  for (let index = 0; index < texts.length; index += 1) {
    const text = texts[index] ?? '';
    const typing = computeTypingMs(text.length, config, rng);
    const pauseAfterMs = index < texts.length - 1 ? computeSegmentPause(config, rng) : 0;
    typingMs += typing;
    pauseMs += pauseAfterMs;
    segments.push({ text, typingMs: typing, pauseAfterMs });
  }

  return {
    segments,
    burst: burst && segments.length > 1,
    typingMs,
    pauseMs,
  };
}

function computeSegmentPause(config: TimingConfig, rng: Rng): number {
  if (!config.enabled) return 0;
  const base = Math.max(0, safeNumber(config.segmentPauseMs));
  if (base === 0) return 0;
  const jitter = 0.75 + nextRandom(rng) * 0.5;
  return Math.round(base * jitter);
}

/** Ajusta un texto largo al máximo de mensajes, sin pasarse de Discord. */
function fitForDiscord(text: string, maxSegments: number): string[] {
  const clean = normalizeText(text);
  if (clean.length === 0) return [];
  if (clean.length <= MAX_SEGMENT_CHARS) return [clean];

  const source = capForSegments(clean, maxSegments);
  const units = splitNaturalUnits(source);
  if (units.length > 0) {
    const groups = balancedGroups(units, Math.min(maxSegments, units.length));
    if (
      groups.length > 0 &&
      groups.length <= maxSegments &&
      groups.every((group) => group.length <= MAX_SEGMENT_CHARS)
    ) {
      return groups;
    }
  }

  return fallbackFit(source, maxSegments);
}

/** Último recurso para textos patológicos que no se dejan agrupar. */
function fallbackFit(text: string, maxSegments: number): string[] {
  const clean = normalizeText(text);
  if (clean.length === 0) return [];

  const limit = Math.max(1, maxSegments * MAX_SEGMENT_CHARS - 1);
  const source = clean.length > limit ? truncate(clean, limit) : clean;
  const chunks = mergeChunks(splitMessage(source, MAX_SEGMENT_CHARS));
  if (chunks.length <= maxSegments) return chunks;

  return hardSplit(source, maxSegments);
}

function capForSegments(text: string, maxSegments: number): string {
  const limit = maxSegments * MAX_SEGMENT_CHARS;
  if (text.length <= limit) return text;
  return truncate(text, Math.max(1, limit - 1));
}

function mergeChunks(chunks: string[]): string[] {
  const groups: string[] = [];
  let current = '';

  for (const chunk of chunks) {
    if (!chunk) continue;
    if (!current) {
      current = chunk;
      continue;
    }
    const candidate = `${current}\n${chunk}`;
    if (candidate.length <= MAX_SEGMENT_CHARS) {
      current = candidate;
    } else {
      groups.push(current);
      current = chunk;
    }
  }

  if (current) groups.push(current);
  return groups;
}

function hardSplit(text: string, count: number): string[] {
  if (count <= 1) return [truncate(text, MAX_SEGMENT_CHARS)];
  const size = Math.max(1, Math.ceil(text.length / count));
  const parts: string[] = [];
  let rest = text;

  for (let index = 0; index < count && rest.length > 0; index += 1) {
    if (index === count - 1) {
      parts.push(
        rest.length <= MAX_SEGMENT_CHARS ? rest : truncate(rest, MAX_SEGMENT_CHARS),
      );
      break;
    }
    let cut = rest.lastIndexOf(' ', size);
    if (cut < Math.floor(size * 0.5)) cut = size;
    const piece = rest.slice(0, cut).trim();
    if (piece) parts.push(piece);
    rest = rest.slice(cut).trimStart();
  }

  return parts.filter(Boolean);
}

/**
 * Reparte unidades contiguas en `groupCount` grupos equilibrados usando
 * programación dinámica. Conserva el orden y no parte ninguna unidad.
 */
function balancedGroups(units: string[], groupCount: number): string[] {
  const total = units.length;
  if (total === 0) return [];
  const groups = Math.max(1, Math.min(Math.floor(groupCount), total));
  if (groups === 1) return [units.join('\n')];
  if (groups === total) return units.slice();

  const prefix: number[] = new Array<number>(total + 1).fill(0);
  for (let index = 0; index < total; index += 1) {
    prefix[index + 1] = (prefix[index] ?? 0) + (units[index]?.length ?? 0);
  }

  // Coste de unir units[start..end), contando un salto de línea por unión.
  const cost = (start: number, end: number): number =>
    (prefix[end] ?? 0) - (prefix[start] ?? 0) + Math.max(0, end - start - 1);

  const dp: number[][] = Array.from({ length: groups + 1 }, () =>
    new Array<number>(total + 1).fill(Number.POSITIVE_INFINITY),
  );
  const cut: number[][] = Array.from({ length: groups + 1 }, () =>
    new Array<number>(total + 1).fill(-1),
  );
  dp[0]![0] = 0;

  for (let group = 1; group <= groups; group += 1) {
    for (let end = group; end <= total; end += 1) {
      for (let start = group - 1; start < end; start += 1) {
        const previous = dp[group - 1]?.[start] ?? Number.POSITIVE_INFINITY;
        if (!Number.isFinite(previous)) continue;
        const value = Math.max(previous, cost(start, end));
        if (value < (dp[group]?.[end] ?? Number.POSITIVE_INFINITY)) {
          dp[group]![end] = value;
          cut[group]![end] = start;
        }
      }
    }
  }

  const result: string[] = [];
  let end = total;
  for (let group = groups; group >= 1; group -= 1) {
    const start = cut[group]?.[end] ?? -1;
    if (start < 0) return [units.join('\n')];
    result.unshift(units.slice(start, end).join('\n'));
    end = start;
  }
  return result;
}

/**
 * Divide en frases/líneas/párrafos sin tocar URLs, enlaces, código inline,
 * bloques de código ni tramos en negrita/tachado.
 */
function splitNaturalUnits(text: string): string[] {
  const { masked, tokens } = maskProtected(text);
  const paragraphs = masked
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  const units: string[] = [];

  for (const paragraph of paragraphs) {
    const lines = paragraph
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of lines) {
      for (const sentence of splitSentences(line)) {
        const restored = restoreProtected(sentence, tokens).trim();
        if (!restored) continue;
        for (const piece of splitOversizedUnit(restored)) {
          const trimmed = piece.trim();
          if (trimmed) units.push(trimmed);
        }
      }
    }
  }

  return units;
}

interface MaskedText {
  masked: string;
  tokens: string[];
}

/**
 * Sustituye tramos delicados por marcadores sin puntuación para que el
 * separador de frases no pueda partirlos. El contenido real se restaura luego.
 */
const PROTECTED_PATTERN =
  /(```[\s\S]*?```|~~~[\s\S]*?~~~|``[^`\n]+``|`[^`\n]+`|!?\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/[^\s<>]+|\*\*\*[^*\n]+\*\*\*|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|_[^_\n]+_|\|\|[^|\n]+\|\|)/g;

function maskProtected(text: string): MaskedText {
  const tokens: string[] = [];
  const masked = text.replace(PROTECTED_PATTERN, (match) => {
    const index = tokens.push(match) - 1;
    return `\u0001${index}\u0002`;
  });
  return { masked, tokens };
}

function restoreProtected(text: string, tokens: string[]): string {
  return text.replace(/\u0001(\d+)\u0002/g, (_match, index: string) => {
    return tokens[Number(index)] ?? '';
  });
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+(?=[¿¡A-ZÁÉÍÓÚÑÜ0-9"«(“\u0001])/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function splitOversizedUnit(unit: string): string[] {
  if (unit.length <= MAX_UNIT_CHARS) return [unit];
  return splitMessage(unit, MAX_UNIT_CHARS);
}

function normalizeText(text: string): string {
  return typeof text === 'string' ? text.replace(/\r\n/g, '\n').trim() : '';
}

function normalizeMaxBurst(value: number): number {
  const amount = Math.floor(safeNumber(value, 1));
  return Math.min(MAX_BURST_MESSAGES, Math.max(1, amount));
}

function normalizeHour(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return ((Math.floor(value) % 24) + 24) % 24;
}

function randomBetween(min: number, max: number, rng: Rng): number {
  const low = Math.max(0, safeNumber(min));
  const high = Math.max(low, safeNumber(max));
  if (high <= low) return Math.round(low);
  return Math.round(low + (high - low) * nextRandom(rng));
}

function nextRandom(rng: Rng): number {
  const value = rng();
  if (!Number.isFinite(value)) return 0.5;
  return clamp(value, 0, 0.999_999_999);
}

function safeNumber(value: number | undefined, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number | undefined): number {
  return clamp(safeNumber(value), 0, 1);
}
