/**
 * Decisión pura de la FORMA de la respuesta antes de generarla: registro,
 * longitud orientativa, partición en mensajes y permiso para un doble mensaje.
 *
 * No toca Discord, ni SQLite, ni azar, ni reloj. Recibe el mensaje entrante y
 * unas pocas señales de contexto y devuelve cómo conviene contestar. La idea es
 * espejar al interlocutor: a un mensaje corto, una línea; a una pregunta de
 * fondo, una respuesta desarrollada pero en un solo mensaje.
 */

export type ReplyRegister = 'one_liner' | 'short' | 'medium' | 'long';

export interface ReplyShapeInput {
  /** Texto del mensaje al que se responde. */
  incoming: string;
  isDM: boolean;
  /** Mención, respuesta al bot o MD. */
  direct: boolean;
  /** Longitud en caracteres de los últimos mensajes humanos del canal (más reciente al final). */
  recentHumanLengths: number[];
  /** Longitud en caracteres de los últimos mensajes del bot (más reciente al final). */
  recentBotLengths: number[];
  /** Mensajes del bot en su último turno (cuántos envió seguidos la última vez). */
  lastBotTurnMessages?: number;
  /** Humanos activos en la conversación. */
  humans?: number;
  /** Presión para callar del análisis de dinámica, 0..1. */
  pressure?: number;
  /** Proporción de comentarios del bot que alguien retoma, 0..1 o null. */
  engagement?: number | null;
  /** Energía del bot, 0..1. */
  energy?: number;
  /** Tope absoluto configurado (settings.behavior.maxResponseChars). */
  hardMaxChars?: number;
}

export interface ReplySignals {
  question: boolean;
  /** Pregunta o planteo de fondo. */
  deep: boolean;
  /** Pide explícitamente explicación o detalle. */
  asksForDetail: boolean;
  /** Desahogo o tema sensible. */
  emotional: boolean;
  /** Charla ligera, risa, reacción. */
  casual: boolean;
}

export interface ReplyShape {
  register: ReplyRegister;
  /** Longitud orientativa total de la respuesta, en caracteres. */
  targetChars: number;
  /** Tope total de caracteres. */
  maxChars: number;
  /** Mensajes en los que se puede partir la respuesta (1..3). */
  maxMessages: number;
  /** Se permite un segundo mensaje espontáneo justo después. */
  allowDoubleText: boolean;
  /** Señales detectadas en el mensaje entrante. */
  signals: ReplySignals;
  /** Instrucción breve en español lista para inyectar en el prompt del respondedor. */
  guidance: string;
  /** Motivos en español para logs. Máximo 5. */
  notes: string[];
}

/** De más corto a más largo. */
const REGISTER_ORDER: ReplyRegister[] = ['one_liner', 'short', 'medium', 'long'];

/** Tope de longitud por registro. Para one_liner y short también es el espejo máximo. */
const TARGET_BY_REGISTER: Record<ReplyRegister, number> = {
  one_liner: 110,
  short: 320,
  medium: 650,
  long: 1_100,
};

const LONG_TARGET_CHARS = 1_100;
const MIN_TARGET_CHARS = 50;
const MAX_CHARS_FACTOR = 1.5;

// Espejo del registro.
// Espejo ampliado: una persona escribe más que el mensaje que recibe.
const MIRROR_FACTOR = 2.2;
const MEDIUM_FACTOR = 1.1;
const MEDIUM_MIN_CHARS = 260;

// Ajustes dinámicos.
const OVERTALK_PRESSURE = 0.5;
const OVERTALK_TARGET_FACTOR = 0.7;
const BOT_HUMAN_RATIO = 2.5;
const MIN_RATIO_SAMPLES = 3;
/** Piso del denominador: una charla de mensajes muy cortos no vuelve "hablador" a un bot normal. */
const RATIO_BASELINE_CHARS = 40;
const LOW_ENERGY = 0.35;
const LOW_ENERGY_FACTOR = 0.8;
const GROUP_HUMANS = 3;
const WELCOME_ENGAGEMENT = 0.75;
const WELCOME_TARGET_FACTOR = 1.15;

// Derivados.
const LONG_MULTI_MESSAGES_CHARS = 900;
const MAX_MESSAGES_CAP = 3;
const DOUBLE_TEXT_PRESSURE = 0.3;
const DOUBLE_TEXT_LAST_TURN_MAX = 1;

// Umbrales de señales.
const DEEP_LENGTH = 220;
const DEEP_REASONING_LENGTH = 120;
const DEEP_QUESTION_MARKS = 2;
const CASUAL_MAX_LENGTH = 80;
const ONE_LINER_MAX_LENGTH = 12;
const MAX_NOTES = 5;

const INTERROGATIVE_START =
  /^(que|como|por que|cuando|donde|quien|quienes|cual|cuales|cuanto|cuanta|cuantos|cuantas)\b/;

/** Frases que piden desarrollo explícito. */
const DETAIL_MARKERS = [
  'explica',
  'explicame',
  'explicacion',
  'detalla',
  'detallame',
  'con detalle',
  'en detalle',
  'a fondo',
  'paso a paso',
  'desarrolla',
  'cuentame mas',
  'por que exactamente',
  'como funciona',
  'resume',
  'resumen',
  'lista',
  'dame ejemplos',
  'ejemplos',
  'profundiza',
  'desglosa',
];

/** Vocabulario de desahogo o tema sensible. */
const EMOTIONAL_MARKERS = [
  'me siento',
  'estoy triste',
  'no puedo mas',
  'me duele',
  'murio',
  'fallecio',
  'terminamos',
  'me dejo',
  'ansiedad',
  'deprimid',
  'llorando',
  'tengo miedo',
  'estoy mal',
];

/** Conectores de razonamiento que sugieren un planteo de fondo. */
const REASONING_CONNECTORS = ['porque', 'entonces', 'pero', 'ademas', 'sin embargo', 'o sea'];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Normaliza a minúsculas y sin acentos para comparar frases. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Mediana de una lista; 0 si está vacía. No muta la entrada. */
export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** Detecta las señales del mensaje entrante. */
export function detectSignals(incoming: string): ReplySignals {
  const normalized = normalizeText(incoming);
  const trimmed = normalized.trim();

  // Solo los cierres '?' cuentan para "varias preguntas": una sola pregunta en
  // español ya usa '¿' y '?' y no debería volverse un planteo de fondo.
  const questionMarks = (incoming.match(/\?/g) ?? []).length;
  const question = /[?¿]/.test(incoming) || INTERROGATIVE_START.test(trimmed);

  const asksForDetail = DETAIL_MARKERS.some((marker) => trimmed.includes(marker));
  const emotional = EMOTIONAL_MARKERS.some((marker) => trimmed.includes(marker));

  const hasReasoning = REASONING_CONNECTORS.some((connector) => trimmed.includes(connector));
  const deep =
    incoming.length >= DEEP_LENGTH ||
    questionMarks >= DEEP_QUESTION_MARKS ||
    (question && incoming.length >= DEEP_REASONING_LENGTH && hasReasoning);

  const casual =
    !deep && !emotional && !asksForDetail && incoming.length <= CASUAL_MAX_LENGTH;

  return { question, deep, asksForDetail, emotional, casual };
}

function registerIndex(register: ReplyRegister): number {
  return REGISTER_ORDER.indexOf(register);
}

/** Baja un escalón de registro; one_liner ya no baja más. */
function lowerRegister(register: ReplyRegister): ReplyRegister {
  const index = registerIndex(register);
  return REGISTER_ORDER[Math.max(0, index - 1)] ?? register;
}

/** Registro base según las señales, en el orden del contrato. */
function baseRegister(signals: ReplySignals, length: number): ReplyRegister {
  if (signals.asksForDetail) return 'long';
  if (signals.deep) return 'medium';
  if (signals.emotional) return length >= DEEP_LENGTH ? 'medium' : 'short';
  if (signals.casual && length <= ONE_LINER_MAX_LENGTH) return 'one_liner';
  return 'short';
}

/** Longitud orientativa inicial por registro, espejando al interlocutor. */
function mirrorTarget(register: ReplyRegister, incomingLength: number, humanMedian: number): number {
  const cap = TARGET_BY_REGISTER[register];
  if (register === 'long') return LONG_TARGET_CHARS;
  if (register === 'medium') {
    return clamp(incomingLength * MEDIUM_FACTOR, MEDIUM_MIN_CHARS, cap);
  }
  const mirrored = Math.max(incomingLength, humanMedian) * MIRROR_FACTOR;
  return clamp(mirrored, MIN_TARGET_CHARS, cap);
}

function decideMaxMessages(
  register: ReplyRegister,
  maxChars: number,
  signals: ReplySignals,
  isDM: boolean,
  direct: boolean,
): number {
  if (register === 'long') return maxChars > LONG_MULTI_MESSAGES_CHARS ? MAX_MESSAGES_CAP : 2;
  if (register === 'medium') return 1;
  if (register === 'short') return signals.casual && (isDM || direct) ? 2 : 1;
  return 1;
}

function buildGuidance(
  register: ReplyRegister,
  signals: ReplySignals,
  maxMessages: number,
  talksTooMuch: boolean,
): string {
  let text: string;
  if (register === 'one_liner') {
    text = 'Contesta con una sola línea corta, como quien responde al vuelo. Un solo mensaje.';
  } else if (register === 'short') {
    text =
      maxMessages > 1
        ? 'Responde como en una charla real: dos o tres frases con una idea completa, y si hace falta sepáralo en dos mensajes. Comenta, opina o añade un detalle; nada de telegramas de tres palabras.'
        : 'Responde como en una charla real: dos o tres frases con una idea completa, en un solo mensaje. Comenta, opina o añade un detalle concreto; evita el estilo telegráfico y el relleno.';
  } else if (register === 'medium') {
    text =
      'La pregunta es de fondo: desarrolla una idea central en un solo mensaje de uno o dos párrafos. ' +
      'No repitas la misma idea con otras palabras ni la partas en varios mensajes.';
  } else {
    text = 'Te pidieron detalle: puedes extenderte, ordenado y sin relleno.';
  }

  if (talksTooMuch) text += ' Vienes escribiendo más que los demás: recorta.';
  if (signals.emotional) text += ' Acompaña primero; no des una charla.';
  if (maxMessages === 1 && register !== 'one_liner' && !/un solo mensaje/i.test(text)) {
    text += ' Un solo mensaje.';
  }
  return text;
}

function addNote(notes: string[], note: string): void {
  if (notes.length < MAX_NOTES) notes.push(note);
}

function signalSummary(signals: ReplySignals, length: number): string {
  let kind = 'mensaje normal';
  if (signals.asksForDetail) kind = 'pide detalle';
  else if (signals.deep) kind = 'pregunta de fondo';
  else if (signals.emotional) kind = 'desahogo o tema sensible';
  else if (signals.casual) kind = 'charla ligera';
  return `mensaje entrante de ${length} caracteres: ${kind}`;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Decide la forma de la respuesta. Función pura. */
export function decideReplyShape(input: ReplyShapeInput): ReplyShape {
  const { incoming, isDM, direct } = input;
  const signals = detectSignals(incoming);

  const notes: string[] = [];
  addNote(notes, signalSummary(signals, incoming.length));

  // Espejo humano: si no hay muestras, el propio mensaje entrante hace de referencia.
  const humanSamples = input.recentHumanLengths;
  const botSamples = input.recentBotLengths;
  const humanMedian = median(humanSamples.length > 0 ? humanSamples : [incoming.length]);

  let register = baseRegister(signals, incoming.length);
  let targetChars = mirrorTarget(register, incoming.length, humanMedian);

  // 1. Habla de más.
  const pressure = input.pressure;
  const botMedian = median(botSamples);
  const botRatio = botMedian / Math.max(humanMedian, RATIO_BASELINE_CHARS);
  const enoughSamples =
    humanSamples.length >= MIN_RATIO_SAMPLES && botSamples.length >= MIN_RATIO_SAMPLES;
  const pressureTalks = pressure !== undefined && pressure >= OVERTALK_PRESSURE;
  const ratioTalks = enoughSamples && botRatio > BOT_HUMAN_RATIO;
  // A una pregunta de fondo dirigida al bot se le responde desarrollada aunque
  // los demás escriban corto: ni se baja el registro ni se recorta por proporción.
  const preservesDeepAnswer = direct && signals.deep;
  const overtalkApplies = (pressureTalks || ratioTalks) && (pressureTalks || !preservesDeepAnswer);

  if (overtalkApplies) {
    // Se respeta el registro si pidieron detalle o si la pregunta de fondo va dirigida al bot.
    if (!signals.asksForDetail && !preservesDeepAnswer) register = lowerRegister(register);
    targetChars *= OVERTALK_TARGET_FACTOR;
    if (pressureTalks) {
      addNote(notes, `presión para callar ${pressure.toFixed(2)}: acorta la respuesta`);
    } else {
      addNote(notes, `tus últimos mensajes son ${round1(botRatio)}x los de los demás`);
    }
  }

  // 2. Poca energía: acorta sin cambiar el registro.
  if (input.energy !== undefined && input.energy < LOW_ENERGY) {
    targetChars *= LOW_ENERGY_FACTOR;
    addNote(notes, 'tu energía está baja: acorta');
  }

  // 3. Grupo grande sin llamada directa: como mucho, respuesta corta.
  const humans = input.humans ?? 0;
  if (humans >= GROUP_HUMANS && !direct) {
    if (registerIndex(register) > registerIndex('short')) register = 'short';
    addNote(notes, `${humans} personas en la conversación: respuesta corta`);
  }

  // 4. Bienvenido: lo que dice el bot se retoma y además lo llamaron.
  if (input.engagement != null && input.engagement >= WELCOME_ENGAGEMENT && direct) {
    targetChars *= WELCOME_TARGET_FACTOR;
    addNote(notes, 'retoman lo que dices: puedes extenderte algo');
  }

  // Coherencia: no más que la tabla del registro final ni menos que el mínimo.
  targetChars = Math.round(clamp(targetChars, MIN_TARGET_CHARS, TARGET_BY_REGISTER[register]));

  // Tope total: 1.5x lo orientativo, acotado por la configuración absoluta.
  let maxChars = Math.round(targetChars * MAX_CHARS_FACTOR);
  if (input.hardMaxChars !== undefined) {
    const hardMax = Math.max(MIN_TARGET_CHARS, Math.round(input.hardMaxChars));
    maxChars = Math.min(maxChars, hardMax);
  }
  maxChars = Math.max(maxChars, MIN_TARGET_CHARS);
  targetChars = Math.min(targetChars, maxChars);

  const maxMessages = decideMaxMessages(register, maxChars, signals, isDM, direct);

  const allowDoubleText =
    (register === 'one_liner' || register === 'short') &&
    signals.casual &&
    (pressure === undefined || pressure < DOUBLE_TEXT_PRESSURE) &&
    (input.lastBotTurnMessages === undefined ||
      input.lastBotTurnMessages <= DOUBLE_TEXT_LAST_TURN_MAX) &&
    (isDM || direct);
  if (allowDoubleText) {
    addNote(notes, 'puedes mandar un segundo mensaje espontáneo');
  }

  return {
    register,
    targetChars,
    maxChars,
    maxMessages,
    allowDoubleText,
    signals,
    guidance: buildGuidance(register, signals, maxMessages, overtalkApplies),
    notes,
  };
}
