import { normalize, truncate } from '../util/text.js';
import { isSensitiveTopic } from './opinions.js';

/**
 * Lectura y permiso del humor. Módulo puro: no toca red, ni SQLite, ni el
 * reloj, y no escribe chistes. Solo dice si un mensaje suena a broma, si esta
 * respuesta admite un tono ligero y, como mucho, deja una frase breve para que
 * el modelo decida el contenido. El chiste lo escribe siempre el modelo.
 *
 * Invariantes:
 * - Nunca se bromea sobre salud, duelo, violencia, menores ni personas
 *   concretas ausentes, aunque el mensaje lleve un emoji.
 * - No se encadenan dos bromas seguidas.
 * - Un ánimo bajo o una conversación seria apagan el permiso.
 * - Todo es determinista: la misma entrada da la misma salida.
 */

export type HumorFlavor = 'dry' | 'playful' | 'absurd' | 'wholesome';

export interface HumorDetection {
  /** 0..1: cuánto parece un chiste, ironía o exageración. */
  score: number;
  /** Marcas encontradas, para diagnóstico. */
  signals: string[];
  /** El mensaje parece una broma dirigida a alguien, no una afirmación literal. */
  joking: boolean;
}

export interface HumorLicenseInput {
  /** Mensaje entrante. */
  incoming: string;
  /** ¿Es DM, mención o respuesta al bot? */
  direct: boolean;
  /** Calidez y familiaridad de la relación (0..1 cada una); null si no se sabe. */
  warmth?: number | null;
  familiarity?: number | null;
  /** Valencia del ánimo del bot (-1..1) y activación (0..1). */
  moodValence?: number;
  moodArousal?: number;
  /** Presión para callar / conversación seria (0..1). */
  pressure?: number;
  /** El último mensaje del bot ya fue un chiste o sonó a broma. */
  botJustJoked?: boolean;
  /** Hay malas noticias, conflicto o petición seria en el aire. */
  serious?: boolean;
  /** Número de turnos humanos seguidos sin que el bot hable. */
  humanTurns?: number;
}

export interface HumorLicense {
  allowed: boolean;
  /** 0..1: cuánto se presta a una broma (no es una probabilidad que se use a ciegas). */
  strength: number;
  flavor: HumorFlavor;
  /** Frase corta para el prompt (máx. 220 caracteres) o ''. */
  instruction: string;
  reason: string;
}

const JOKE_THRESHOLD = 0.5;
const PRESSURE_BLOCK = 0.6;
const ALLOW_THRESHOLD = 0.5;

const WARMTH_TRUST = 0.6;
const FAMILIARITY_TRUST = 0.5;
const WARM_CARE = 0.75;
const MIN_TRUST = 0.4;
const LOW_MOOD = -0.2;
const GROUP_TURNS = 3;
const MAX_INSTRUCTION = 220;

const BASE_NEUTRAL = 0.15;
const BASE_JOKING = 0.55;
const TRUST_BONUS = 0.35;
const DIRECT_BONUS = 0.15;
const GOOD_MOOD_BONUS = 0.1;
const GROUP_PENALTY = 0.3;

/** Risas escritas en español e inglés. */
const LAUGHTER =
  /\b(?:ja(?:ja)+|je(?:je)+|ji(?:ji)+|js(?:js)+|ha(?:ha)+|he(?:he)+|hi(?:hi)+|xd+|lol|lmao|rofl)\b/;
const LAUGHTER_GLOBAL = new RegExp(LAUGHTER.source, 'g');

const EXAGGERATION_SOURCE =
  '\\b(?:literalmente|mil|millon(?:es)?|infinit[oa]s?|infinitamente|muero|morirme|exploto|explotando|brutal|bestial|demasiadisimo|nivel dios)\\b';
const EXAGGERATION = new RegExp(EXAGGERATION_SOURCE, 'g');
const EXAGGERATION_ONE = new RegExp(EXAGGERATION_SOURCE);

const EXPLICIT_JOKE =
  /\b(?:es (?:una )?broma|era (?:una )?broma|es cona|estoy de cona|es un chiste|just kidding|kidding|joking|jk)\b/;
const SOFT_JOKE = /\b(?:en serio|te crees|no te crees|ya va|no me digas)\b/;
const DENIES_JOKE = /\bno es (?:una )?broma\b/;
const IRONY = /(?:\/s\b|\bsarcasmo\b|\bsarcastic[oa]?\b|\bironia\b|\bironic[oa]\b|notese el sarcasmo|nada mas ironico)/;

const SCARE_QUOTE = /["“”«»']([^"“”«»']{1,40})["“”«»']/gu;
const SCARE_WORD =
  /\b(?:genial|perfecto|increible|maravilloso|fantastico|seguro|claro|obvio|buenisimo|divino)\b/;

const ABSURD_COMPARISON = /\bcomo si\b/;
const HYPE_COMPARISON = /\bmas\s+\p{L}+\s+que\b/u;
const EXCLAMATION = /!{3,}/;
const REPEATED_QUESTION = /\?{2,}/;

const STRONG_LAUGH_EMOJI = /[\u{1F602}\u{1F923}]/u;
const MILD_LAUGH_EMOJI = /[\u{1F605}\u{1F60F}\u{1F61C}\u{1F643}\u{1F92A}\u{1F639}]/u;

/** Preguntas que reclaman una respuesta seria, no seguir la broma. */
const SERIOUS_QUESTION =
  /\b(?:me estas diciendo|estas diciendo que|lo dices en serio|lo dices de verdad|hablas en serio|es (?:una )?broma|me lo dices en serio)\b/;

/** Malas noticias: bloquean el humor aunque lleguen con un emoji. */
const BAD_NEWS =
  /\b(?:muerte|murio|murieron|falleci\w*|funeral|entierro|duelo|enfermedad\w*|enferm[oa]s?|cancer|tumor|diagnostic\w*|hospital\w*|accidente\w*|urgencias|uci|despid(?:ieron|o|os|an|e)|despedid[oa]|perdio el (?:trabajo|empleo)|grave)\b/;

/** Temas sobre los que nunca se bromea. */
const MINORS =
  /\b(?:menor(?:es)?|nin[oa]s?|nene|nena|adolescente|chaval(?:es)?|criatura|bebe|bebes|kid|kids|child|children)\b/;
const VIOLENCE =
  /\b(?:violencia|violent[oa]|golpe(?:s|ar|aron|o)?|maltrato|abuso|abusar|agred\w*|asesin\w*|matar|mataron|mato|arma|armas|cuchillo|pistola|dispar\w*|suicid\w*|autolesion\w*|acoso|acosar)\b/;
const ABSENT_PERSON =
  /\bmi (?:madre|padre|mama|papa|hermano|hermana|abuelo|abuela|tio|tia|primo|prima|novio|novia|esposo|esposa|pareja|jefe|jefa|companer[oa]|amig[oa]|hij[oa]|profesor[oa]|vecin[oa])\b/;

/** Peticiones de acción concreta: no se contesta solo con una reacción. */
const ACTION_REQUEST =
  /\b(?:puedes|podrias|me (?:pasas|mandas|envias|dices|ayudas|explicas|buscas|recuerdas)|pasame|mandame|enviame|dime|dame|haz|hazme|necesito|quiero que|ayudame|recuerdame|busca|explica|revisa|comprueba|calcula|abre|cierra|pon|quita|reserva|apunta)\b/;

const FLAVOR_INSTRUCTION: Record<HumorFlavor, string> = {
  dry: 'Se presta a un comentario seco y breve, sin explicar la gracia ni reírte de tu propia salida.',
  playful: 'Puedes seguirle la broma con algo corto y propio; no la repitas ni la expliques.',
  absurd: 'Se presta a una salida exagerada y breve, sin pasarte ni explicarla.',
  wholesome: 'Se presta a un comentario cálido y ligero; acompaña sin burlarte de nadie.',
};
const SERIOUS_INSTRUCTION = 'No es momento de bromas: responde en serio.';
const JUST_JOKED_INSTRUCTION =
  'Acabas de hacer una broma: no encadenes otra; deja respirar la conversación.';

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function numeric(value: number | null | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 0..1 o null si no se conoce. */
function unitOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : null;
}

/** Malas noticias, violencia, menores o terceras personas: sin bromas. */
function hasUnsafeTopic(normalized: string): boolean {
  return (
    BAD_NEWS.test(normalized) ||
    MINORS.test(normalized) ||
    VIOLENCE.test(normalized) ||
    ABSENT_PERSON.test(normalized)
  );
}

/** Pregunta que pide una respuesta seria, no una broma. */
function isSeriousQuestion(text: string): boolean {
  if (!text.includes('?') && !text.includes('¿')) return false;
  const normalized = normalize(text);
  if (LAUGHTER.test(normalized)) return false;
  return SERIOUS_QUESTION.test(normalized);
}

/** Cuenta exageraciones: la primera pesa más que las siguientes. */
function exaggerationWeight(matches: number): number {
  return Math.min(0.5, 0.3 + 0.1 * (matches - 1));
}

/**
 * Detecta si un mensaje suena a broma, ironía o exageración. El resultado es
 * diagnóstico: no decide por sí solo que haya que bromear.
 */
export function detectHumor(text: string): HumorDetection {
  const signals: string[] = [];
  if (typeof text !== 'string' || !text.trim()) {
    return { score: 0, signals, joking: false };
  }

  const normalized = normalize(text);
  let score = 0;
  const add = (label: string, weight: number): void => {
    signals.push(label);
    score += weight;
  };

  const hasLaughter = LAUGHTER.test(normalized);
  if (hasLaughter) add('risas escritas', 0.55);

  if (STRONG_LAUGH_EMOJI.test(text)) add('emoji de risa', 0.5);
  else if (MILD_LAUGH_EMOJI.test(text)) add('emoji pícaro', 0.3);

  const exaggerations = [...normalized.matchAll(EXAGGERATION)].length;
  if (exaggerations > 0) add('exageración', exaggerationWeight(exaggerations));

  const deniesJoke = DENIES_JOKE.test(normalized);
  if (!deniesJoke && EXPLICIT_JOKE.test(normalized)) add('frase de broma', 0.5);
  if (!deniesJoke && SOFT_JOKE.test(normalized)) add('señal de broma suave', 0.3);

  if (IRONY.test(normalized)) add('ironía', 0.4);

  const quotes = [...text.matchAll(SCARE_QUOTE)];
  const ironicQuote = quotes.some((match) => {
    const inner = normalize(match[1] ?? '');
    return inner.length > 0 && (EXAGGERATION_ONE.test(inner) || SCARE_WORD.test(inner));
  });
  if (ironicQuote) add('comillas irónicas', 0.3);

  if (ABSURD_COMPARISON.test(normalized)) add('comparación absurda', 0.3);
  else if (HYPE_COMPARISON.test(normalized)) add('comparación exagerada', 0.2);

  if (EXCLAMATION.test(text) || REPEATED_QUESTION.test(text)) add('puntuación expresiva', 0.25);

  const badNews = BAD_NEWS.test(normalized);
  if (badNews) signals.push('malas noticias');

  const seriousQuestion = isSeriousQuestion(text);
  if (seriousQuestion) signals.push('pregunta seria');

  // Una mala noticia no se lee como chiste aunque traiga un emoji.
  if (badNews) score = Math.min(score, 0.35);
  score = round2(clamp(score, 0, 1));

  const joking = score >= JOKE_THRESHOLD && !seriousQuestion && !badNews;
  return { score, signals, joking };
}

interface FlavorContext {
  warmth: number | null;
  familiarity: number | null;
  valence: number;
  arousal: number;
  allowed: boolean;
}

function chooseFlavor(detection: HumorDetection, context: FlavorContext): HumorFlavor {
  const trust =
    (context.familiarity !== null && context.familiarity >= FAMILIARITY_TRUST) ||
    (context.warmth !== null && context.warmth >= WARMTH_TRUST);
  const exaggerates =
    detection.signals.includes('exageración') ||
    detection.signals.includes('comparación absurda') ||
    detection.signals.includes('comparación exagerada');

  if (context.valence < LOW_MOOD) return 'wholesome';
  if (context.allowed && exaggerates && trust) return 'absurd';
  if (context.warmth !== null && context.warmth >= WARM_CARE && !detection.joking) {
    return 'wholesome';
  }

  const energetic =
    detection.joking ||
    context.arousal >= 0.5 ||
    detection.signals.includes('risas escritas') ||
    detection.signals.includes('emoji de risa') ||
    detection.signals.includes('emoji pícaro') ||
    detection.signals.includes('puntuación expresiva');
  if (energetic) return 'playful';

  if (trust && context.arousal < 0.5) return 'dry';
  return context.allowed ? 'playful' : 'dry';
}

/**
 * Decide si esta respuesta admite un tono ligero, con qué sabor y hasta dónde.
 * Un `allowed: false` no impide ser cálido: impide hacer una broma.
 */
export function humorLicense(input: HumorLicenseInput): HumorLicense {
  const incoming = typeof input.incoming === 'string' ? input.incoming : '';
  const detection = detectHumor(incoming);
  const direct = input.direct === true;

  const warmth = unitOrNull(input.warmth);
  const familiarity = unitOrNull(input.familiarity);
  const valence = clamp(numeric(input.moodValence, 0), -1, 1);
  const arousal = clamp(numeric(input.moodArousal, 0), 0, 1);
  const pressure = clamp(numeric(input.pressure, 0), 0, 1);
  const humanTurns = Math.max(0, Math.floor(numeric(input.humanTurns, 0)));

  const sensitive = isSensitiveTopic(incoming);
  const unsafe = hasUnsafeTopic(normalize(incoming));
  const seriousQuestion = direct && isSeriousQuestion(incoming);
  const lowMood = valence < LOW_MOOD;

  let blocked: string | null = null;
  if (input.serious === true) blocked = 'serious';
  else if (sensitive) blocked = 'sensitive_topic';
  else if (unsafe) blocked = 'unsafe_topic';
  else if (seriousQuestion) blocked = 'serious_question';
  else if (pressure >= PRESSURE_BLOCK) blocked = 'pressure';
  else if (input.botJustJoked === true) blocked = 'just_joked';
  else if (lowMood) blocked = 'low_mood';

  let raw = detection.joking ? BASE_JOKING : BASE_NEUTRAL;
  if (warmth !== null && warmth >= WARMTH_TRUST) raw += TRUST_BONUS;
  if (familiarity !== null && familiarity >= FAMILIARITY_TRUST) raw += TRUST_BONUS;
  if (direct) raw += DIRECT_BONUS;
  if (arousal >= 0.5 && valence >= 0.2) raw += GOOD_MOOD_BONUS;

  const groupPenalty = !direct && humanTurns >= GROUP_TURNS;
  if (groupPenalty) raw -= GROUP_PENALTY;

  const strength = round2(clamp(raw, 0, 1));
  const allowed = blocked === null && strength >= ALLOW_THRESHOLD;

  const flavor = chooseFlavor(detection, { warmth, familiarity, valence, arousal, allowed });

  let instruction = '';
  if (allowed) {
    instruction = FLAVOR_INSTRUCTION[flavor];
  } else if (blocked === 'just_joked') {
    instruction = JUST_JOKED_INSTRUCTION;
  } else if (blocked !== null) {
    instruction = SERIOUS_INSTRUCTION;
  }
  instruction = truncate(instruction, MAX_INSTRUCTION);

  let reason: string;
  if (blocked !== null) reason = blocked;
  else if (allowed) reason = detection.joking ? 'follow_the_joke' : 'room_to_joke';
  else if (groupPenalty) reason = 'group_too_big';
  else reason = 'no_trust_yet';

  return { allowed, strength, flavor, instruction, reason };
}

/** Un mensaje pide una acción concreta (no basta con una reacción). */
function asksForAction(normalized: string): boolean {
  return ACTION_REQUEST.test(normalized);
}

/** El mensaje es solo risa, emoji o puntuación: no aporta contenido. */
function isPureSocial(text: string): boolean {
  const rest = normalize(text)
    .replace(LAUGHTER_GLOBAL, ' ')
    .replace(/[\p{Extended_Pictographic}]/gu, ' ')
    .replace(/[^a-z0-9]+/g, ' ');
  return rest.trim().length === 0;
}

/**
 * Momento de reacción: reaccionar con risa o emoji sin robar la palabra.
 * Solo se sugiere cuando la broma ya está sobre la mesa, hay confianza media,
 * no hay una petición concreta y no se va a responder con contenido.
 */
export function humorReaction(input: {
  incoming: string;
  direct: boolean;
  hasReply: boolean;
  warmth?: number | null;
}): { suggest: boolean; kind: 'laugh' | 'emoji' | 'none'; reason: string } {
  const incoming = typeof input.incoming === 'string' ? input.incoming : '';
  const detection = detectHumor(incoming);
  if (!detection.joking) return { suggest: false, kind: 'none', reason: 'no_joke' };

  const direct = input.direct === true;
  const warmth = unitOrNull(input.warmth);
  // Sin dato de calidez, una llamada directa se considera confianza media.
  const trust = warmth === null ? (direct ? 0.5 : 0) : warmth;
  if (trust < MIN_TRUST) return { suggest: false, kind: 'none', reason: 'low_trust' };

  const kind: 'laugh' | 'emoji' = detection.signals.includes('risas escritas')
    ? 'laugh'
    : 'emoji';

  const normalized = normalize(incoming);
  if (asksForAction(normalized)) return { suggest: false, kind: 'none', reason: 'asks_action' };
  if (input.hasReply && !isPureSocial(incoming)) {
    return { suggest: false, kind: 'none', reason: 'reply_planned' };
  }

  return {
    suggest: true,
    kind,
    reason: kind === 'laugh' ? 'laugh_along' : 'react_to_joke',
  };
}
