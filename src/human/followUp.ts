import type { MessageRecord } from '../memory/store.js';
import { jaccard, normalize, tokenize } from '../util/text.js';

/**
 * Decisión pura sobre retomes y segundos mensajes. No toca Discord, ni SQLite,
 * ni azar: recibe el historial del canal y devuelve si conviene volver a
 * escribir, con qué intención y por qué. Un humano que no recibe respuesta
 * suelta el tema; el bot debe hacer lo mismo.
 */

export type FollowUpTrigger =
  | 'after_reply' // acaba de responder y quiere añadir un segundo mensaje
  | 'conversation_check' // chequeo programado tras su respuesta
  | 'silence' // el canal quedó callado
  | 'scheduled'; // retome que el propio bot programó

export interface FollowUpInput {
  /** Historial del canal en orden ascendente. */
  history: MessageRecord[];
  trigger: FollowUpTrigger;
  now?: number;
  isDM: boolean;
  /** El último mensaje humano fue un cierre (despedida, "ok", "gracias"). Lo calcula quien llama. */
  closed?: boolean;
  /** Horario silencioso activo. */
  quietHours?: boolean;
  /** Presión para callar del análisis de dinámica (0..1). */
  pressure?: number;
  /** Proporción de comentarios del bot que alguien retoma (0..1) o null. */
  engagement?: number | null;
  /** Calidez de la relación con la persona (0..1). */
  warmth?: number;
}

export type FollowUpMode = 'none' | 'new_thought' | 'gentle_check_in';

export interface FollowUpDecision {
  allowed: boolean;
  mode: FollowUpMode;
  /** Código corto estable: ver lista abajo. */
  reason: string;
  /** Mensajes del bot posteriores al último mensaje humano. */
  unansweredBotMessages: number;
  /** Retomes previos sin respuesta: bloques del bot tras el último humano, menos el bloque de la respuesta original. */
  priorAttempts: number;
  /** Tope de retomes sin respuesta que se toleran en este contexto. */
  maxAttempts: number;
  /** Ms desde el último mensaje humano; undefined si no hay. */
  lastHumanAgeMs?: number;
  /** Ms desde el último mensaje del bot; undefined si no hay. */
  lastBotAgeMs?: number;
  /** Última pregunta del bot que quedó sin respuesta, si la hay (texto recortado a 200). */
  openQuestion?: string;
  /** Si no está permitido por ser pronto, momento a partir del cual podría serlo. */
  earliestAt?: number;
  /** Frases breves en español para el modelo y los logs. Máximo 5. */
  notes: string[];
}

export interface DraftCheck {
  ok: boolean;
  /** Código corto: 'duplicate' | 'repeated_question' | 'fake_excuse' | 'empty'. */
  reason?: string;
  /** Explicación en español para devolver al modelo como error de herramienta. */
  message?: string;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Ventana de análisis: solo miramos el último día. */
const WINDOW_MS = DAY_MS;
/** Dos mensajes del bot son el mismo bloque si los separan menos de 5 min. */
const BOT_BLOCK_GAP_MS = 5 * MINUTE_MS;
const MAX_NOTES = 5;

/** Un bloque de respuesta con 2 mensajes ya es suficiente. */
const AFTER_REPLY_MAX_MESSAGES = 2;
/** Un bloque de respuesta que pasa de 500 caracteres ya es suficiente. */
const AFTER_REPLY_MAX_CHARS = 500;
/** Con esta presión ya no se añade un segundo mensaje tras responder. */
const PRESSURE_AFTER_REPLY = 0.5;
/** Con esta presión no se tolera ningún retome. */
const PRESSURE_SILENCE = 0.6;
/** Engagement por debajo de esto desaconseja cualquier retome. */
const LOW_ENGAGEMENT = 0.25;
/** En MD, esta calidez permite un segundo retome. */
const WARM_DM = 0.6;
const MAX_ATTEMPTS = 2;

/** Espera mínima antes de retomar, según el contexto. */
const BASE_WAIT_DM_MS = 10 * MINUTE_MS;
const BASE_WAIT_GUILD_MS = 20 * MINUTE_MS;
/** Pasado este tiempo, retomar ya no es continuar la charla. */
const STALE_DM_MS = DAY_MS;
const STALE_GUILD_MS = 6 * HOUR_MS;

/** En el validador solo miramos los 8 mensajes más recientes del bot. */
const MAX_DRAFT_MESSAGES = 8;
const OPEN_QUESTION_MAX = 200;
const REPEATED_QUESTION_SIMILARITY = 0.6;
const DUPLICATE_SIMILARITY = 0.7;
const MIN_DUPLICATE_WORDS = 4;

/**
 * Explicaciones típicas con las que el bot finge un fallo técnico para repetir
 * una pregunta. Se comparan sobre texto normalizado: sin acentos ni mayúsculas.
 */
export const FAKE_EXCUSE_PATTERNS: readonly RegExp[] = [
  /se me corto/,
  /se corto (el|la) (mensaje|pregunta|frase)/,
  /me quedo (una frase|la frase|algo) a medias/,
  /quedo a medias/,
  /no se (envio|mando)/,
  /se me fue el mensaje/,
  /(lo|la) dejo enter[oa]/,
  /^como te decia/,
  /retomo lo que/,
  /te lo repito/,
  /repito la pregunta/,
];

function plural(count: number, singular: string, pluralWord: string): string {
  return count === 1 ? singular : pluralWord;
}

/** Duración en español, con la unidad más útil y sin decimales. */
function humanAge(ms: number): string {
  if (ms < HOUR_MS) return `${Math.max(1, Math.round(ms / MINUTE_MS))} min`;
  if (ms < DAY_MS) return `${Math.max(1, Math.floor(ms / HOUR_MS))} h`;
  return `${Math.max(1, Math.floor(ms / DAY_MS))} d`;
}

/** Entradas user/assistant de la ventana, en orden ascendente. */
function buildWindow(history: MessageRecord[], now: number, windowMs: number): MessageRecord[] {
  return history
    .filter((entry) => {
      if (entry.role !== 'user' && entry.role !== 'assistant') return false;
      const age = now - entry.createdAt;
      return age >= 0 && age <= windowMs;
    })
    .sort((a, b) => a.createdAt - b.createdAt);
}

function lastIndexWhere<T>(items: T[], predicate: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item !== undefined && predicate(item)) return index;
  }
  return -1;
}

/** Frases de un texto; conserva el signo de cierre. */
function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

/** Agrupa los mensajes del bot por huecos de menos de 5 min. */
function countBotBlocks(messages: MessageRecord[]): number {
  let blocks = 0;
  let previousAt: number | undefined;
  for (const message of messages) {
    if (previousAt !== undefined && message.createdAt - previousAt < BOT_BLOCK_GAP_MS) {
      previousAt = message.createdAt;
      continue;
    }
    blocks += 1;
    previousAt = message.createdAt;
  }
  return blocks;
}

/** Última frase interrogativa de los mensajes del bot, recortada a 200 caracteres. */
function lastOpenQuestion(messages: MessageRecord[]): string | undefined {
  let question: string | undefined;
  for (const message of messages) {
    for (const sentence of splitSentences(message.content)) {
      if (sentence.includes('?')) question = sentence.slice(0, OPEN_QUESTION_MAX);
    }
  }
  return question;
}

function computeMaxAttempts(input: FollowUpInput): number {
  const pressure = input.pressure ?? 0;
  const engagement = input.engagement ?? null;
  const warmth = input.warmth ?? 0;
  // El castigo manda sobre la confianza: si hay presión o nadie retoma, cero.
  if (pressure >= PRESSURE_SILENCE) return 0;
  if (engagement !== null && engagement < LOW_ENGAGEMENT) return 0;
  if (input.isDM && warmth >= WARM_DM) return MAX_ATTEMPTS;
  return 1;
}

/** Decide si un retome o segundo mensaje es razonable ahora. */
export function decideFollowUp(input: FollowUpInput): FollowUpDecision {
  const now = input.now ?? Date.now();
  const window = buildWindow(input.history, now, WINDOW_MS);

  const lastHumanIndex = lastIndexWhere(window, (entry) => entry.role === 'user');
  const lastHuman = lastHumanIndex >= 0 ? window[lastHumanIndex] : undefined;
  const lastBot = window.filter((entry) => entry.role === 'assistant').at(-1);

  // Mensajes del bot posteriores al último humano (o todos si no hubo humano).
  const afterHuman = lastHumanIndex >= 0 ? window.slice(lastHumanIndex + 1) : window;
  const botAfterHuman = afterHuman.filter((entry) => entry.role === 'assistant');

  const unansweredBotMessages = botAfterHuman.length;
  const blocks = countBotBlocks(botAfterHuman);
  const priorAttempts = lastHuman ? Math.max(0, blocks - 1) : blocks;
  const openQuestion = lastOpenQuestion(botAfterHuman);
  const maxAttempts = computeMaxAttempts(input);

  const lastHumanAgeMs = lastHuman ? now - lastHuman.createdAt : undefined;
  const lastBotAgeMs = lastBot ? now - lastBot.createdAt : undefined;

  const notes: string[] = [];
  const note = (text: string): void => {
    if (notes.length < MAX_NOTES) notes.push(text);
  };

  const make = (
    allowed: boolean,
    mode: FollowUpMode,
    reason: string,
    earliestAt?: number,
  ): FollowUpDecision => ({
    allowed,
    mode,
    reason,
    unansweredBotMessages,
    priorAttempts,
    maxAttempts,
    lastHumanAgeMs,
    lastBotAgeMs,
    openQuestion,
    ...(earliestAt !== undefined ? { earliestAt } : {}),
    notes,
  });

  // 1. Horario silencioso: solo se salta al responder a alguien.
  if (input.quietHours && input.trigger !== 'after_reply') {
    note('horario silencioso: no escribas ahora');
    return make(false, 'none', 'quiet_hours');
  }

  // 2. La persona ya cerró la charla.
  if (input.closed) {
    note('la conversación quedó cerrada: no la reabras');
    return make(false, 'none', 'closed');
  }

  // 3. Segundo mensaje justo después de responder.
  if (input.trigger === 'after_reply') {
    const chars = botAfterHuman.reduce((total, entry) => total + entry.content.length, 0);
    if (unansweredBotMessages >= AFTER_REPLY_MAX_MESSAGES || chars > AFTER_REPLY_MAX_CHARS) {
      note(
        `ya escribiste ${unansweredBotMessages} ${plural(unansweredBotMessages, 'mensaje', 'mensajes')} en esta respuesta`,
      );
      if (chars > AFTER_REPLY_MAX_CHARS) note('y suman más de 500 caracteres: no hace falta más');
      return make(false, 'none', 'already_said_enough');
    }
    if ((input.pressure ?? 0) >= PRESSURE_AFTER_REPLY) {
      note('hay presión para callar: no añadas otro mensaje ahora');
      return make(false, 'none', 'talking_too_much');
    }
    note('acabas de responder; un comentario breve nuevo encaja, sin repetir la pregunta');
    return make(true, 'new_thought', 'room_for_a_thought');
  }

  // 4. Chequeo, silencio o retome programado.
  const lastEntry = window.at(-1);
  if (lastEntry?.role === 'user') {
    if (input.trigger === 'scheduled') {
      note('no hay nada sin contestar: puedes hablar de algo nuevo');
      return make(true, 'new_thought', 'scheduled_topic');
    }
    note('la última persona en hablar no te dejó nada pendiente');
    return make(false, 'none', 'not_last_speaker');
  }

  if (priorAttempts >= maxAttempts) {
    if (maxAttempts === 0) {
      note('nadie retoma lo que dices: ahora no suma insistir');
      if (unansweredBotMessages > 0) {
        note(
          `ya escribiste ${unansweredBotMessages} ${plural(unansweredBotMessages, 'mensaje', 'mensajes')} sin respuesta`,
        );
      }
      return make(false, 'none', 'not_welcome_now');
    }
    note(`ya insististe ${priorAttempts} ${plural(priorAttempts, 'vez', 'veces')}; no vuelvas a hacerlo`);
    if (unansweredBotMessages > 0) {
      note(
        `ya escribiste ${unansweredBotMessages} ${plural(unansweredBotMessages, 'mensaje', 'mensajes')} sin que nadie conteste`,
      );
    }
    if (openQuestion) note('tu pregunta sigue sin respuesta: no la repitas con otras palabras');
    return make(false, 'none', 'already_insisted');
  }

  const baseWait = input.isDM ? BASE_WAIT_DM_MS : BASE_WAIT_GUILD_MS;
  const waitMs = baseWait * 2 ** priorAttempts;
  // Un retome que el propio bot programó ya eligió su momento: no se le
  // impone la espera mínima, solo el tope de intentos y la caducidad.
  const waits = input.trigger !== 'scheduled';
  if (waits && lastBot && lastBotAgeMs !== undefined && lastBotAgeMs < waitMs) {
    note(`todavía es pronto: espera al menos ${Math.round(waitMs / MINUTE_MS)} min`);
    if (priorAttempts > 0) note('cada retome sin respuesta obliga a esperar el doble');
    return make(false, 'none', 'too_soon', lastBot.createdAt + waitMs);
  }

  if (lastHumanAgeMs !== undefined) {
    const staleMs = input.isDM ? STALE_DM_MS : STALE_GUILD_MS;
    if (lastHumanAgeMs > staleMs) {
      note(
        `la última respuesta humana fue hace ${humanAge(lastHumanAgeMs)}: retomarlo sería empezar de nuevo`,
      );
      return make(false, 'none', 'stale');
    }
  }

  // Si el bot escribió y nadie contestó, se deja así: nada de volver media hora
  // después con «me quedo por aquí por si te pasas».
  if (input.trigger === 'conversation_check' && unansweredBotMessages > 0) {
    note('nadie contestó tu último mensaje: se deja así');
    return make(false, 'none', 'left_unanswered');
  }

  // Permitido: un único empujón amable.
  const mode: FollowUpMode = openQuestion ? 'gentle_check_in' : 'new_thought';
  if (unansweredBotMessages > 0) {
    note(
      `ya escribiste ${unansweredBotMessages} ${plural(unansweredBotMessages, 'mensaje', 'mensajes')} sin que nadie conteste`,
    );
  }
  if (priorAttempts > 0) {
    note(
      `ya insististe ${priorAttempts} ${plural(priorAttempts, 'vez', 'veces')}; este sería el último retome`,
    );
  }
  if (lastHumanAgeMs !== undefined) {
    note(`la última respuesta humana fue hace ${humanAge(lastHumanAgeMs)}`);
  }
  if (mode === 'gentle_check_in') {
    note('no repitas la pregunta ni inventes que algo se cortó: un comentario breve nuevo o nada');
  }
  if (notes.length === 0) note('puedes escribir algo breve y nuevo');

  return make(true, mode, 'one_nudge');
}

/** Similitud Jaccard, evitando que dos frases sin palabras útiles cuenten como iguales. */
function similarity(a: string, b: string): number {
  if (tokenize(a).length === 0 || tokenize(b).length === 0) return 0;
  return jaccard(a, b);
}

/**
 * Valida el texto de un retome contra lo que el bot ya dijo: no se repite una
 * pregunta sin respuesta, no se copia un mensaje y no se inventa un fallo.
 */
export function validateFollowUpDraft(
  draft: string,
  history: MessageRecord[],
  options?: { now?: number; windowMs?: number },
): DraftCheck {
  const now = options?.now ?? Date.now();
  const windowMs = options?.windowMs ?? WINDOW_MS;

  if (draft.trim().length === 0) {
    return { ok: false, reason: 'empty', message: 'El mensaje está vacío: escribe algo o no digas nada.' };
  }

  const normalized = normalize(draft);
  for (const pattern of FAKE_EXCUSE_PATTERNS) {
    if (pattern.test(normalized)) {
      return {
        ok: false,
        reason: 'fake_excuse',
        message:
          'No inventes que algo se cortó o quedó a medias: nada se interrumpió. Di algo nuevo o no digas nada.',
      };
    }
  }

  const previousBot = buildWindow(history, now, windowMs)
    .filter((entry) => entry.role === 'assistant')
    .slice(-MAX_DRAFT_MESSAGES);

  const draftQuestions = splitSentences(draft).filter((sentence) => sentence.includes('?'));
  if (draftQuestions.length > 0) {
    const priorQuestions = previousBot.flatMap((entry) =>
      splitSentences(entry.content).filter((sentence) => sentence.includes('?')),
    );
    for (const question of draftQuestions) {
      for (const prior of priorQuestions) {
        if (similarity(question, prior) >= REPEATED_QUESTION_SIMILARITY) {
          return {
            ok: false,
            reason: 'repeated_question',
            message:
              'Ya hiciste esa pregunta y no la contestaron: no la repitas. Di algo distinto o no digas nada.',
          };
        }
      }
    }
  }

  for (const entry of previousBot) {
    if (entry.content.trim().split(/\s+/u).length < MIN_DUPLICATE_WORDS) continue;
    if (similarity(draft, entry.content) >= DUPLICATE_SIMILARITY) {
      return {
        ok: false,
        reason: 'duplicate',
        message: 'Ya dijiste algo muy parecido: no te repitas. Di algo distinto o no digas nada.',
      };
    }
  }

  return { ok: true };
}
