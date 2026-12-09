import type { Db } from '../memory/db.js';
import { truncate } from '../util/text.js';

/**
 * Estado emocional con matices, en dos ejes (valencia y activación).
 *
 * No pretende simular emociones humanas: es una señal de tono persistente y
 * acotada. Las emociones matizan cómo habla el bot, nunca se usan para
 * presionar, culpar ni retener a nadie. El estado decae hacia un punto neutro
 * con una semivida configurable.
 */

export interface EmotionState {
  scope: string;
  /** -1 (muy negativo) .. 1 (muy positivo). */
  valence: number;
  /** 0 (apagada) .. 1 (muy activada). */
  arousal: number;
  label: string;
  cause?: string;
  updatedAt: number;
}

export interface EmotionEvent {
  scope?: string;
  valenceDelta: number;
  arousalDelta?: number;
  cause?: string;
}

export type EmotionSignal =
  | 'praise'
  | 'thanks'
  | 'affection'
  | 'joke'
  | 'insult'
  | 'ignored'
  | 'conflict'
  | 'sad_news'
  | 'good_news'
  | 'boredom';

const NEUTRAL_AROUSAL = 0.5;
/** Suelo de valencia: muchas señales negativas no hunden al bot en una espiral. */
const NEGATIVE_FLOOR = -0.6;
const DEFAULT_HALF_LIFE_HOURS = 6;
const MAX_CAUSE = 160;

type Statement = ReturnType<Db['prepare']>;

interface EmotionRow {
  scope: string;
  valence: number;
  arousal: number;
  label: string;
  cause: string | null;
  updated_at: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function numeric(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeScope(scope: string | undefined): string {
  return typeof scope === 'string' ? scope.trim() : '';
}

/**
 * Limpia la causa: quita menciones, canales, roles e IDs largos, colapsa
 * espacios y trunca. La causa acaba en el prompt, así que no debe llevar
 * identificadores de Discord ni datos privados.
 */
function cleanCause(cause: string | undefined): string | undefined {
  if (typeof cause !== 'string') return undefined;
  const clean = cause
    .replace(/<@!?\d+>/g, ' ')
    .replace(/<@&\d+>/g, ' ')
    .replace(/<#\d+>/g, ' ')
    .replace(/\b\d{17,20}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return undefined;
  return truncate(clean, MAX_CAUSE);
}

/**
 * Etiqueta breve a partir de valencia y activación. Es una función pura: la
 * misma pareja de números da siempre la misma palabra.
 */
export function emotionLabel(valence: number, arousal: number): string {
  const v = clamp(numeric(valence, 0), -1, 1);
  const a = clamp(numeric(arousal, NEUTRAL_AROUSAL), 0, 1);
  if (v >= 0.55) return a >= 0.62 ? 'entusiasmada' : 'contenta';
  if (v >= 0.18) return a >= 0.68 ? 'animada' : 'contenta';
  if (v <= -0.2) return a >= 0.55 ? 'molesta' : 'dolida';
  if (v <= -0.06) {
    if (a >= 0.55) return 'preocupada';
    return a <= 0.35 ? 'aburrida' : 'triste';
  }
  if (a <= 0.3) return 'cansada';
  if (a >= 0.68) return 'alerta';
  return 'tranquila';
}

/** Deltas pequeños y acotados para cada señal. Ninguno llega a 0.25 en valor absoluto. */
export function signalDelta(signal: EmotionSignal): {
  valenceDelta: number;
  arousalDelta: number;
} {
  switch (signal) {
    case 'praise':
      return { valenceDelta: 0.18, arousalDelta: 0.08 };
    case 'thanks':
      return { valenceDelta: 0.12, arousalDelta: 0.02 };
    case 'affection':
      return { valenceDelta: 0.22, arousalDelta: 0.06 };
    case 'joke':
      return { valenceDelta: 0.14, arousalDelta: 0.12 };
    case 'insult':
      return { valenceDelta: -0.25, arousalDelta: 0.12 };
    case 'ignored':
      return { valenceDelta: -0.12, arousalDelta: -0.08 };
    case 'conflict':
      return { valenceDelta: -0.18, arousalDelta: 0.18 };
    case 'sad_news':
      return { valenceDelta: -0.15, arousalDelta: -0.06 };
    case 'good_news':
      return { valenceDelta: 0.2, arousalDelta: 0.1 };
    case 'boredom':
      return { valenceDelta: -0.06, arousalDelta: -0.15 };
  }
}

interface SignalRule {
  signal: EmotionSignal;
  patterns: RegExp[];
}

// Texto normalizado: minúsculas y sin acentos, para reglas simples en español
// e inglés. No intenta entender ironía ni contexto: es una señal barata.
const SIGNAL_RULES: SignalRule[] = [
  {
    signal: 'praise',
    patterns: [
      /\b(?:eres|sos|seras|you are|you're)\s+(?:muy\s+|tan\s+|super\s+)?(?:genial|increible|asombros[ao]|brutal|la mejor|el mejor|buen[ao]|lind[ao]|great|amazing|awesome|the best)\b/,
      /\b(?:bien hecho|buen trabajo|excelente trabajo|gran trabajo|great job|nice work|te quedo genial|te salio genial)\b/,
    ],
  },
  {
    signal: 'thanks',
    patterns: [
      /\b(?:gracias|muchas gracias|mil gracias|te lo agradezco|agradecid[ao]|thanks|thank you|thx)\b/,
    ],
  },
  {
    signal: 'affection',
    patterns: [
      /\b(?:te quiero|te amo|te extrano|te extrane|te extranaba|i love you|i miss you|me caes (?:muy )?bien|eres adorable|te adoro|te aprecio)\b/,
    ],
  },
  {
    signal: 'joke',
    patterns: [
      /\b(?:jaja+|jeje+|jiji+|lol|lmao|haha+|me haces reir|me hiciste reir|que gracios[ao]|eres gracios[ao]|muy gracioso)\b/,
      /[😂🤣😆😅]/u,
    ],
  },
  {
    signal: 'insult',
    patterns: [
      /\b(?:idiota|estupid[ao]|imbecil|tont[ao]|inutil|miserable|patetic[oa]|stupid|dumb|idiot|useless|shut up|callate|vete a la mierda|eres una mierda)\b/,
    ],
  },
  {
    signal: 'ignored',
    patterns: [
      /\b(?:te ignoro|te ignore|te dejo en visto|te deje en visto|no te estoy hablando|paso de ti|ignore you)\b/,
    ],
  },
  {
    signal: 'conflict',
    patterns: [
      /\b(?:no tienes razon|estas equivocad[ao]|te equivocas|estoy enojad[ao] contigo|estoy enfadad[ao] contigo|me molesta|pelea|discusion|you are wrong|you're wrong|angry with you|fight)\b/,
    ],
  },
  {
    signal: 'sad_news',
    patterns: [
      /\b(?:murio|fallecio|estoy triste|me siento mal|estoy deprimid[ao]|perdi mi trabajo|malas noticias|sad news|bad news|passed away|died|i feel sad|i'm sad)\b/,
    ],
  },
  {
    signal: 'good_news',
    patterns: [
      /\b(?:buenas noticias|consegui trabajo|consegui el trabajo|aprobe|me ascendieron|ganamos|good news|i got the job|i passed|we won|great news)\b/,
    ],
  },
  {
    signal: 'boredom',
    patterns: [/\b(?:estoy aburrid[ao]|que aburrido|no hay nada que hacer|bored|boring)\b/],
  },
];

function normalizeForRules(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Detecta señales emocionales en un mensaje dirigido al bot. Devuelve una lista
 * sin repetir, en el orden estable de las reglas. Es deliberadamente
 * conservadora y no sustituye a una lectura del modelo.
 */
export function detectEmotionSignals(text: string): EmotionSignal[] {
  if (typeof text !== 'string' || !text.trim()) return [];
  const clean = normalizeForRules(text);
  const found: EmotionSignal[] = [];
  for (const rule of SIGNAL_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(clean))) found.push(rule.signal);
  }
  return found;
}

/**
 * Emociones con decaimiento hacia neutro.
 *
 * El ámbito `''` es global; un servidor usa su guildId. El estado vive en
 * `emotion_state` y nunca se consulta para manipular a una persona: solo
 * aporta tono al prompt.
 */
export class EmotionService {
  private readonly halfLifeHours: number;
  /** Prepared statements cacheados: el SQL es fijo, los valores van aparte. */
  private readonly statements = new Map<string, Statement>();

  constructor(
    private readonly db: Db,
    options: { halfLifeHours?: number } = {},
  ) {
    const halfLife = options.halfLifeHours;
    this.halfLifeHours =
      typeof halfLife === 'number' && Number.isFinite(halfLife) && halfLife > 0
        ? halfLife
        : DEFAULT_HALF_LIFE_HOURS;
  }

  /** Estado actual con decaimiento aplicado. No escribe en la base. */
  get(scope = '', now = Date.now()): EmotionState {
    const key = normalizeScope(scope);
    const row = this.stmt(
      'SELECT scope, valence, arousal, label, cause, updated_at FROM emotion_state WHERE scope = ?',
    ).get(key) as EmotionRow | undefined;

    if (!row) {
      return {
        scope: key,
        valence: 0,
        arousal: NEUTRAL_AROUSAL,
        label: emotionLabel(0, NEUTRAL_AROUSAL),
        updatedAt: now,
      };
    }

    const elapsedHours = Math.max(0, now - row.updated_at) / 3_600_000;
    const factor = Math.pow(2, -elapsedHours / this.halfLifeHours);
    const rawValence = clamp(row.valence * factor, -1, 1);
    const rawArousal = clamp(
      NEUTRAL_AROUSAL + (row.arousal - NEUTRAL_AROUSAL) * factor,
      0,
      1,
    );
    // Redondeo a neutro cuando la diferencia ya es imperceptible: tras 24 h
    // sin eventos el bot vuelve prácticamente a su línea base.
    const valence = Math.abs(rawValence) < 0.03 ? 0 : rawValence;
    const arousal = Math.abs(rawArousal - NEUTRAL_AROUSAL) < 0.02
      ? NEUTRAL_AROUSAL
      : rawArousal;

    return {
      scope: key,
      valence,
      arousal,
      label: emotionLabel(valence, arousal),
      cause: row.cause ?? undefined,
      updatedAt: row.updated_at,
    };
  }

  /** Decae el estado actual, aplica el evento, acota y guarda. */
  apply(event: EmotionEvent, now = Date.now()): EmotionState {
    const scope = normalizeScope(event.scope);
    const current = this.get(scope, now);
    const valence = clamp(
      current.valence + numeric(event.valenceDelta, 0),
      NEGATIVE_FLOOR,
      1,
    );
    const arousal = clamp(
      current.arousal + numeric(event.arousalDelta, 0),
      0,
      1,
    );
    const cause =
      event.cause !== undefined ? cleanCause(event.cause) : cleanCause(current.cause);
    return this.save({ scope, valence, arousal, cause, updatedAt: now });
  }

  /** Agrupa varias señales en un solo evento y lo aplica. */
  applySignals(
    signals: EmotionSignal[],
    scope = '',
    cause?: string,
    now = Date.now(),
  ): EmotionState {
    const key = normalizeScope(scope);
    if (!Array.isArray(signals) || signals.length === 0) return this.get(key, now);
    let valenceDelta = 0;
    let arousalDelta = 0;
    for (const signal of signals) {
      const delta = signalDelta(signal);
      valenceDelta += delta.valenceDelta;
      arousalDelta += delta.arousalDelta;
    }
    return this.apply(
      {
        scope: key,
        valenceDelta,
        arousalDelta,
        ...(cause !== undefined ? { cause } : {}),
      },
      now,
    );
  }

  reset(scope = ''): void {
    this.stmt('DELETE FROM emotion_state WHERE scope = ?').run(normalizeScope(scope));
  }

  /**
   * Frase corta para el prompt. '' cuando el estado es prácticamente neutro.
   * Siempre es una instrucción de tono, nunca una excusa para culpar o
   * presionar a nadie.
   */
  describe(scope = '', now = Date.now()): string {
    const state = this.get(scope, now);
    if (
      Math.abs(state.valence) < 0.08 &&
      Math.abs(state.arousal - NEUTRAL_AROUSAL) < 0.08
    ) {
      return '';
    }

    if (state.valence >= 0.12) {
      if (state.arousal >= 0.62) {
        return 'Hoy andas contenta y con energía; se te nota en el tono sin decirlo explícitamente.';
      }
      return 'Hoy andas de buen ánimo; se te nota en el tono sin decirlo explícitamente.';
    }

    if (state.valence <= -0.12) {
      if (state.arousal >= 0.55) {
        return 'Algo te dejó molesta hace un rato; puedes estar más seca, pero sin atacar ni reprochar.';
      }
      if (state.arousal <= 0.4) {
        return 'Algo te dejó con el ánimo bajo; responde con calma, sin dramatizar ni culpar a nadie.';
      }
      return 'Algo te dejó dolida hace un rato; cuida el tono, sin reprochar ni usarlo para presionar.';
    }

    if (state.arousal <= 0.35) {
      return 'Estás más apagada de lo normal; no hace falta fingir energía, pero tampoco cortar la charla.';
    }
    if (state.arousal >= 0.68) {
      return 'Estás con la energía un poco alta; mantén el ritmo sin atropellar a nadie.';
    }
    return '';
  }

  private save(state: Omit<EmotionState, 'label'>): EmotionState {
    const label = emotionLabel(state.valence, state.arousal);
    const cause = state.cause !== undefined ? cleanCause(state.cause) : undefined;
    this.stmt(
      `INSERT INTO emotion_state(scope, valence, arousal, label, cause, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope) DO UPDATE SET
         valence = excluded.valence,
         arousal = excluded.arousal,
         label = excluded.label,
         cause = excluded.cause,
         updated_at = excluded.updated_at`,
    ).run(
      state.scope,
      state.valence,
      state.arousal,
      label,
      cause ?? null,
      state.updatedAt,
    );
    return {
      scope: state.scope,
      valence: state.valence,
      arousal: state.arousal,
      label,
      ...(cause ? { cause } : {}),
      updatedAt: state.updatedAt,
    };
  }

  private stmt(sql: string): Statement {
    const cached = this.statements.get(sql);
    if (cached) return cached;
    const prepared = this.db.prepare(sql);
    this.statements.set(sql, prepared);
    return prepared;
  }
}
