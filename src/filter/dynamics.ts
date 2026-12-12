import type { MessageRecord } from '../memory/store.js';

/**
 * Análisis puro de la dinámica viva de una conversación. No toca Discord, ni
 * SQLite, ni azar: recibe historial + mensaje actual y devuelve a quién va
 * dirigido el mensaje y qué umbral proactivo conviene exigir.
 */

export interface DynamicsCurrentMessage {
  userId: string;
  content: string;
  /** ID del mensaje al que responde con la respuesta de Discord, si la hay. */
  replyToId?: string;
  /** Mención @ al bot, o lo llamó por nombre/apodo. */
  mentionsBot: boolean;
  /** Responde con la respuesta de Discord a un mensaje del bot. */
  replyToBot: boolean;
  /** Menciona con @ solo a otras personas. */
  mentionsOnlyOthers: boolean;
  isDM: boolean;
}

export interface Addressee {
  /** bot: va para el bot; human: va para otra persona; open: al canal o indeterminado. */
  target: 'bot' | 'human' | 'open';
  /** explicit: mención o respuesta de Discord; inferred: deducido del flujo. */
  confidence: 'explicit' | 'inferred';
  /** Nombre visible de la otra persona si target es human y se conoce. */
  name?: string;
  userId?: string;
}

export interface ConversationDynamics {
  addressee: Addressee;
  /** Humanos distintos que hablaron en la ventana (incluye al autor actual). */
  humans: number;
  /** Proporción de mensajes del bot en la ventana, 0..1. */
  botShare: number;
  /** Cuota justa del bot: 1 / (humans + 1). */
  fairShare: number;
  /** Turnos humanos consecutivos más recientes a los que el bot contestó sin dejar pasar ninguno. */
  botStreak: number;
  /** Mensajes del bot en la ventana. */
  botMessages: number;
  /** Proporción de mensajes recientes del bot que alguien retomó, 0..1; null si no hay muestra suficiente. */
  engagement: number | null;
  /** Los humanos se están hablando entre sí (respuestas de Discord entre ellos o alternancia sin pasar por el bot). */
  humanExchange: boolean;
  /** Saludo o pregunta abierta al canal: una invitación directa a participar. */
  directInvitation: boolean;
  /** Ms desde el último mensaje del bot en la ventana; undefined si no habló. */
  lastBotAgeMs?: number;
  /** Presión para callar, 0..1. */
  pressure: number;
  /** Umbral dinámico de score para intervenir sin ser llamado. */
  minProactiveScore: number;
  /** Frases breves en español que explican los factores, para el juez y los logs. */
  notes: string[];
}

export interface DynamicsOptions {
  now?: number;
  /** Ventana de análisis; por defecto 15 min. */
  windowMs?: number;
  /** Umbral base según la política del canal. Por defecto 0.45. */
  baseScore?: number;
}

/** Un turno es una racha consecutiva del mismo role. */
export interface Turn {
  role: 'user' | 'assistant';
  entries: MessageRecord[];
  /** Índice inclusivo del primer mensaje dentro de la ventana. */
  from: number;
  /** Índice inclusivo del último mensaje dentro de la ventana. */
  to: number;
}

export interface EngagementResult {
  engagement: number | null;
  /** Turnos del bot que se pueden evaluar (sin el turno final si nadie habló después). */
  evaluated: number;
  /** Turnos del bot que alguien retomó. */
  resumed: number;
}

const DEFAULT_WINDOW_MS = 15 * 60_000;
const DEFAULT_BASE_SCORE = 0.38;
/** Un humano cuenta como interlocutor reciente si habló hace menos de 3 min. */
const RECENT_HUMAN_MS = 3 * 60_000;
/** El bot acaba de hablar si lo hizo hace menos de 45 s. */
const JUST_SPOKE_MS = 45_000;
/** Silencio largo del bot: 8 min. */
const QUIET_GAP_MS = 8 * 60_000;
/** Últimos mensajes humanos que se miran para detectar intercambio. */
const EXCHANGE_LOOKBACK = 6;
const SCORE_FLOOR = 0.25;
const SCORE_CEIL = 0.92;
const MAX_NOTES = 6;

// Ajustes de umbral.
const QUOTA_MAX = 0.2;
const QUOTA_SLOPE = 0.8;
const STREAK_FROM = 3;
const STREAK_MAX = 0.15;
const STREAK_SLOPE = 0.05;
const ENGAGEMENT_LOW = 0.5;
const ENGAGEMENT_HIGH = 0.75;
const ENGAGEMENT_WEIGHT = 0.15;
const ENGAGEMENT_BONUS = 0.05;
const HUMAN_EXPLICIT_BONUS = 0.3;
const HUMAN_INFERRED_BONUS = 0.15;
const BOT_INFERRED_PENALTY = 0.12;
const EXCHANGE_BONUS = 0.05;
const QUIET_GAP_PENALTY = 0.05;
const JUST_SPOKE_PENALTY = 0.08;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Entradas dentro de la ventana, solo user/assistant, en orden ascendente. */
export function buildWindow(
  history: MessageRecord[],
  now: number,
  windowMs: number,
): MessageRecord[] {
  return history
    .filter((entry) => {
      if (entry.role !== 'user' && entry.role !== 'assistant') return false;
      const age = now - entry.createdAt;
      return age >= 0 && age <= windowMs;
    })
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Agrupa la ventana en turnos de role consecutivo. */
export function groupTurns(entries: MessageRecord[]): Turn[] {
  const turns: Turn[] = [];
  entries.forEach((entry, index) => {
    const role = entry.role === 'assistant' ? 'assistant' : 'user';
    const last = turns[turns.length - 1];
    if (last && last.role === role) {
      last.entries.push(entry);
      last.to = index;
      return;
    }
    turns.push({ role, entries: [entry], from: index, to: index });
  });
  return turns;
}

/**
 * Turnos humanos seguidos que el bot respondió. Se salta el turno humano final
 * sin respuesta (no corta la racha).
 */
export function computeBotStreak(turns: Turn[]): number {
  let index = turns.length - 1;
  if (index >= 0 && turns[index]?.role === 'user') index -= 1;
  let streak = 0;
  while (index >= 1 && turns[index]?.role === 'assistant' && turns[index - 1]?.role === 'user') {
    streak += 1;
    index -= 2;
  }
  return streak;
}

/**
 * Turnos del bot que alguien retomó. Se evalúa por turno: basta que un mensaje
 * del turno sea respondido o que el mismo humano retome el hilo sin referencia
 * cruzada.
 */
export function computeEngagement(
  turns: Turn[],
  window: MessageRecord[],
  history: MessageRecord[],
): EngagementResult {
  const lastTurn = turns[turns.length - 1];
  const evaluableTurns = lastTurn?.role === 'assistant' ? turns.slice(0, -1) : turns;
  const botTurns = evaluableTurns.filter((turn) => turn.role === 'assistant');
  if (botTurns.length < 2) {
    return { engagement: null, evaluated: botTurns.length, resumed: 0 };
  }

  let resumed = 0;
  for (const turn of botTurns) {
    const botIds = new Set(turn.entries.map((entry) => entry.id));
    const after = window.slice(turn.to + 1).filter((entry) => entry.role === 'user');
    if (after.length === 0) continue;

    const repliedDirectly = after.some(
      (entry) => entry.replyToId !== undefined && botIds.has(entry.replyToId),
    );
    if (repliedDirectly) {
      resumed += 1;
      continue;
    }

    const before = window
      .slice(0, turn.from)
      .filter((entry) => entry.role === 'user')
      .at(-1);
    const firstAfter = after[0];
    const sameHuman = Boolean(before && firstAfter && firstAfter.userId === before.userId);
    const crossReply = firstAfter ? repliesToOtherHuman(firstAfter, history) : false;
    if (sameHuman && !crossReply) resumed += 1;
  }

  return { engagement: resumed / botTurns.length, evaluated: botTurns.length, resumed };
}

/** True si el mensaje responde a un mensaje de OTRO humano. */
function repliesToOtherHuman(entry: MessageRecord, history: MessageRecord[]): boolean {
  if (!entry.replyToId) return false;
  const target = history.find((candidate) => candidate.id === entry.replyToId);
  return Boolean(target && target.role === 'user' && target.userId !== entry.userId);
}

function humanLabel(entry: MessageRecord): string {
  return entry.authorName ?? entry.userId;
}

/** Decide a quién va dirigido el mensaje actual. */
export function resolveAddressee(
  window: MessageRecord[],
  history: MessageRecord[],
  current: DynamicsCurrentMessage,
  now: number,
): Addressee {
  // 1. Llamada directa.
  if (current.isDM || current.mentionsBot || current.replyToBot) {
    return { target: 'bot', confidence: 'explicit' };
  }

  // 2. Respuesta de Discord a otra persona (salvo que se responda a sí mismo).
  if (current.replyToId) {
    const referenced = history.find((entry) => entry.id === current.replyToId);
    if (!referenced) return { target: 'human', confidence: 'explicit' };
    if (referenced.role === 'assistant') return { target: 'bot', confidence: 'explicit' };
    if (referenced.role === 'user' && referenced.userId !== current.userId) {
      return {
        target: 'human',
        confidence: 'explicit',
        name: humanLabel(referenced),
        userId: referenced.userId,
      };
    }
    if (referenced.role !== 'user') return { target: 'human', confidence: 'explicit' };
    // Se responde a sí mismo: no cuenta, sigue el flujo.
  }

  // 3. Menciones a otras personas.
  if (current.mentionsOnlyOthers) {
    return { target: 'human', confidence: 'explicit' };
  }

  // 4. Flujo inferido.
  const last = window.at(-1);
  if (!last) return { target: 'open', confidence: 'inferred' };

  if (last.role === 'assistant') {
    // Último humano antes del bloque final del bot.
    let index = window.length - 1;
    while (index >= 0 && window[index]?.role === 'assistant') index -= 1;
    const lastHuman = index >= 0 ? window[index] : undefined;
    if (lastHuman && lastHuman.userId === current.userId) {
      return { target: 'bot', confidence: 'inferred' };
    }
    if (lastHuman && now - lastHuman.createdAt < RECENT_HUMAN_MS) {
      return {
        target: 'human',
        confidence: 'inferred',
        name: humanLabel(lastHuman),
        userId: lastHuman.userId,
      };
    }
    return { target: 'open', confidence: 'inferred' };
  }

  if (last.userId !== current.userId && now - last.createdAt < RECENT_HUMAN_MS) {
    return {
      target: 'human',
      confidence: 'inferred',
      name: humanLabel(last),
      userId: last.userId,
    };
  }
  return { target: 'open', confidence: 'inferred' };
}

/** Humanos hablando entre sí: respuestas cruzadas o alternancia sin el bot. */
function computeHumanExchange(
  window: MessageRecord[],
  history: MessageRecord[],
  humans: number,
  addressee: Addressee,
): boolean {
  if (humans < 2) return false;
  if (addressee.target === 'human' && addressee.confidence === 'explicit') return true;

  const humanEntries = window.filter((entry) => entry.role === 'user');
  const recent = humanEntries.slice(-EXCHANGE_LOOKBACK);
  if (recent.some((entry) => repliesToOtherHuman(entry, history))) return true;

  let changes = 0;
  for (let index = 1; index < recent.length; index += 1) {
    if (recent[index - 1]?.userId !== recent[index]?.userId) changes += 1;
  }
  return changes >= 2;
}

function addNote(notes: string[], note: string): void {
  if (notes.length < MAX_NOTES) notes.push(note);
}

function plural(count: number, singular: string, pluralWord: string): string {
  return count === 1 ? singular : pluralWord;
}

export function analyzeConversationDynamics(
  history: MessageRecord[],
  current: DynamicsCurrentMessage,
  options: DynamicsOptions = {},
): ConversationDynamics {
  const now = options.now ?? Date.now();
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const baseScore = options.baseScore ?? DEFAULT_BASE_SCORE;

  const window = buildWindow(history, now, windowMs);
  const addressee = resolveAddressee(window, history, current, now);
  // Invitación directa: un saludo o una pregunta al canal, sin destinatario
  // humano explícito. Es la señal que más se perdía: Matt saludaba y Neisa
  // se quedaba callada porque la charla «iba entre otros».
  const currentText = String(current.content ?? '').trim();
  const greeting =
    /^\s*(hola+|buenas|buenos d[ií]as|buen d[ií]a|qu[eé] tal|saludos|hey|hello|hi|guten morgen|morning|buenas tardes|buenas noches)\b/i.test(
      currentText,
    );
  const openQuestion = /\?\s*$/.test(currentText);
  const directInvitation = (greeting || openQuestion) && addressee.target !== 'human';

  // Conteos directos.
  const humanIds = new Set<string>();
  let botMessages = 0;
  for (const entry of window) {
    if (entry.role === 'assistant') botMessages += 1;
    else humanIds.add(entry.userId);
  }
  humanIds.add(current.userId);
  const humans = humanIds.size;
  const botShare = window.length === 0 ? 0 : botMessages / window.length;
  const fairShare = 1 / (humans + 1);
  const lastBot = window.filter((entry) => entry.role === 'assistant').at(-1);
  const lastBotAgeMs = lastBot ? now - lastBot.createdAt : undefined;

  const turns = groupTurns(window);
  const botStreak = computeBotStreak(turns);
  const { engagement, evaluated, resumed } = computeEngagement(turns, window, history);
  const humanExchange = computeHumanExchange(window, history, humans, addressee);

  const notes: string[] = [];
  const calledExplicitly = addressee.target === 'bot' && addressee.confidence === 'explicit';

  let minProactiveScore: number;
  let pressure: number;

  if (calledExplicitly) {
    // Lo llamaron: no se ajusta nada y no hay presión para callar.
    minProactiveScore = round2(clamp(baseScore, SCORE_FLOOR, SCORE_CEIL));
    pressure = 0;
    addNote(notes, 'te llaman directamente');
  } else {
    let score = baseScore;

    // Destinatario.
    if (addressee.target === 'human' && addressee.confidence === 'explicit') {
      score += HUMAN_EXPLICIT_BONUS;
      if (addressee.name) {
        addNote(notes, `el mensaje responde a ${addressee.name}, no a ti`);
      } else if (current.mentionsOnlyOthers) {
        addNote(notes, 'el mensaje menciona a otras personas, no a ti');
      } else {
        addNote(notes, 'el mensaje va para otra persona, no para ti');
      }
    } else if (addressee.target === 'human') {
      score += HUMAN_INFERRED_BONUS;
      addNote(notes, `la charla sigue con ${addressee.name ?? 'otra persona'}, no contigo`);
    } else if (addressee.target === 'bot') {
      score -= BOT_INFERRED_PENALTY;
      addNote(notes, 'te acaban de contestar a ti');
    }

    // Saludo o pregunta al canal: bajar el listón para poder contestar.
    if (directInvitation) {
      score -= 0.18;
      addNote(notes, greeting ? 'es un saludo al canal' : 'es una pregunta abierta');
    }

    // Exceso de cuota.
    if (botMessages >= 2 && botShare > fairShare) {
      score += Math.min(QUOTA_MAX, (botShare - fairShare) * QUOTA_SLOPE);
      addNote(
        notes,
        `escribiste ${botMessages} de los últimos ${window.length} mensajes con ${humans} ${plural(humans, 'persona', 'personas')} hablando`,
      );
    }

    // Racha contestando a todo.
    if (botStreak >= STREAK_FROM) {
      score += Math.min(STREAK_MAX, (botStreak - 2) * STREAK_SLOPE);
      addNote(notes, `llevas ${botStreak} turnos seguidos contestando`);
    }

    // Nadie retoma lo que dice el bot.
    if (engagement !== null) {
      if (engagement < ENGAGEMENT_LOW) {
        score += (1 - engagement) * ENGAGEMENT_WEIGHT;
        addNote(notes, `nadie retomó tus últimos ${evaluated} comentarios`);
      } else if (engagement >= ENGAGEMENT_HIGH) {
        score -= ENGAGEMENT_BONUS;
        addNote(notes, `retomaron ${Math.round(engagement * 100)}% de tus últimos comentarios`);
      }
    }

    // Intercambio entre humanos que no pasa por el bot.
    if (humanExchange && addressee.target !== 'bot') {
      score += EXCHANGE_BONUS;
      addNote(notes, `${humans} personas se están hablando entre sí`);
    }

    // Hueco largo sin intervenir.
    const botWasQuiet = lastBotAgeMs === undefined || lastBotAgeMs > QUIET_GAP_MS;
    if (botWasQuiet && addressee.target === 'open') {
      score -= QUIET_GAP_PENALTY;
      addNote(notes, 'llevas rato sin intervenir');
    }

    // Acaba de hablar y no lo llaman.
    if (lastBotAgeMs !== undefined && lastBotAgeMs < JUST_SPOKE_MS && addressee.target !== 'bot') {
      score += JUST_SPOKE_PENALTY;
      addNote(notes, `acabas de hablar hace ${Math.max(1, Math.round(lastBotAgeMs / 1000))} s`);
    }

    minProactiveScore = round2(clamp(score, SCORE_FLOOR, SCORE_CEIL));
    const span = SCORE_CEIL - baseScore;
    pressure =
      span > 0 && minProactiveScore > baseScore
        ? round2(clamp01((minProactiveScore - baseScore) / span))
        : 0;
  }

  return {
    addressee,
    humans,
    botShare,
    fairShare,
    botStreak,
    botMessages,
    engagement,
    humanExchange,
    directInvitation,
    lastBotAgeMs,
    pressure,
    minProactiveScore,
    notes,
  };
}
