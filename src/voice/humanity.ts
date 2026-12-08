/**
 * Señales de conversación humana para la voz.
 *
 * Son heurísticas baratas y deterministas: no pretenden "entender" el texto,
 * solo evitar las reacciones más robóticas (contestar cada "mmm", responder
 * siempre con la misma entonación, ignorar el clima de la conversación).
 */
import type { BotMood } from '../memory/store.js';
import type { ConversationMood } from '../util/mood.js';
import { detectStyle, type SpeechStyle } from './prosody.js';

export type UtteranceKind =
  | 'question'
  | 'greeting'
  | 'laughter'
  | 'affection'
  | 'complaint'
  | 'insult'
  | 'farewell'
  | 'backchannel'
  | 'statement';

const LAUGHTER_RE = /^(?:(?:ja){2,}|(?:je){2,}|(?:ji){2,}|(?:jo){2,}|(?:js){2,}|lol|xd+)$/u;
const QUESTION_RE =
  /[?¿]|\b(?:cómo|como|cuándo|cuando|dónde|donde|quién|quien|por qué|por que|cuál|cual|podés|podes|puedes|tenés|tenes|tienes|sabés|sabes)\b/iu;
const GREETING_RE = /^(?:hola|holis|buenas|buen día|buen dia|qué tal|que tal|hey|ey|qué onda|que onda)\b/iu;
const FAREWELL_RE = /\b(?:chau|chao|adiós|adios|nos vemos|hasta luego|hasta pronto|me voy|tengo que irme|me tengo que ir)\b/iu;
const AFFECTION_RE =
  /\b(?:te quiero|te extraño|te extrano|te amo|gracias|gracias por|eres lo más|eres lo mas|sos lo más|sos lo mas|te pasaste|me hiciste el día|me hiciste el dia)\b/iu;
const INSULT_RE =
  /\b(?:boludo|boluda|pelotudo|pelotuda|idiota|tarado|tarada|pendejo|pendeja|estúpido|estupido|forro|forra|culo|mierda|la concha|hijo de puta|callate|cállate)\b/iu;
const COMPLAINT_RE =
  /\b(?:estoy (?:mal|triste|cansad[oa]|agotad[oa]|enojad[oa]|hart[oa])|me siento (?:mal|triste|solo|sola)|me duele|tuve un día de mierda|tuve un dia de mierda|no aguanto|problema|preocupad[oa]|ansios[oa]|deprimid[oa])\b/iu;

const BACKCHANNEL_WORDS = new Set([
  'm',
  'mm',
  'mmm',
  'mmmm',
  'eh',
  'ehh',
  'uh',
  'uhh',
  'ah',
  'oh',
  'hm',
  'hmm',
  'hmmm',
  'aja',
  'ajam',
  'ajá',
  'ya',
  'ok',
  'oka',
  'okay',
  'dale',
  'claro',
  'bueno',
  'genial',
  'perfecto',
  'exacto',
  'obvio',
  'sip',
  'nop',
  'eso',
  'listo',
  'vale',
  'bien',
  'joya',
]);

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Risas puras: "jaja", "jajaja", "jeje", "lol", "xd"... */
export function isLaughterTranscript(text: string): boolean {
  const clean = normalize(text).replace(/\s+/g, '');
  return clean.length > 0 && LAUGHTER_RE.test(clean);
}

/**
 * Muletillas de escucha ("mmm", "ajá", "ya", "ok", "claro"). No incluye "sí" ni
 * "no" porque pueden ser respuestas reales a una pregunta.
 */
export function isBackchannelTranscript(text: string): boolean {
  const clean = normalize(text);
  if (!clean || /[?¿]/.test(text) || isLaughterTranscript(text)) return false;
  const words = clean.split(' ').filter(Boolean);
  if (words.length === 0 || words.length > 3) return false;
  return words.every((word) => BACKCHANNEL_WORDS.has(word));
}

/** Clasificación social aproximada de lo que acaba de decir la persona. */
export function classifyUserUtterance(text: string): UtteranceKind {
  const clean = normalize(text);
  if (!clean) return 'statement';
  if (isLaughterTranscript(text)) return 'laughter';
  if (isBackchannelTranscript(text)) return 'backchannel';
  if (QUESTION_RE.test(text)) return 'question';
  if (GREETING_RE.test(clean)) return 'greeting';
  if (FAREWELL_RE.test(clean)) return 'farewell';
  if (AFFECTION_RE.test(clean)) return 'affection';
  if (INSULT_RE.test(clean)) return 'insult';
  if (COMPLAINT_RE.test(clean)) return 'complaint';
  return 'statement';
}

export interface BackchannelPolicyInput {
  now: number;
  /** Humanos presentes en la llamada. Las muletillas son solo 1:1. */
  groupSize: number;
  lastBackchannelAt?: number;
  lastBotSpeechAt?: number;
  botSpeaking?: boolean;
  lastKind?: UtteranceKind | string;
  cooldownMs?: number;
}

/**
 * Decide si toca una muletilla de escucha ("mmm", "ya", "claro").
 * No es contenido de respuesta: es acompanamiento. Solo en 1:1, con
 * cooldown, sin pisar al bot y sin interrumpir momentos serios.
 */
export function shouldBackchannel(input: BackchannelPolicyInput): boolean {
  const cooldown = input.cooldownMs ?? 12_000;
  if (input.botSpeaking) return false;
  if (input.groupSize !== 1) return false;
  if (input.lastBackchannelAt && input.now - input.lastBackchannelAt < cooldown) {
    return false;
  }
  if (input.lastBotSpeechAt && input.now - input.lastBotSpeechAt < 4_000) {
    return false;
  }
  if (
    input.lastKind === 'complaint' ||
    input.lastKind === 'insult' ||
    input.lastKind === 'farewell'
  ) {
    return false;
  }
  return true;
}

export interface VoiceStyleInput {
  transcript: string;
  conversationMood?: ConversationMood;
  botMood?: Pick<BotMood, 'valence' | 'energy' | 'irritation'>;
  /** Calidez de la relación con quien habla, de 0 a 1. */
  warmth?: number;
  kind?: UtteranceKind;
}

/**
 * Elige la entonación base. La emoción explícita del hablante manda; después
 * pesan el clima de la conversación, el ánimo persistente y la relación.
 */
export function pickVoiceStyle(input: VoiceStyleInput): SpeechStyle {
  const heard = detectStyle(input.transcript);
  if (heard !== 'neutral') return heard;
  const kind = input.kind ?? classifyUserUtterance(input.transcript);
  if (kind === 'laughter') return 'excited';
  if (kind === 'complaint' || kind === 'insult') return 'serious';
  if (input.conversationMood === 'tense' || input.conversationMood === 'serious') {
    return 'serious';
  }
  if (input.conversationMood === 'warm' || input.conversationMood === 'playful') {
    return 'warm';
  }
  const mood = input.botMood;
  if (mood) {
    if (mood.energy < 0.3) return 'tired';
    if (mood.irritation > 0.65) return 'serious';
    if (mood.valence > 0.72 && (input.warmth ?? 0) >= 0.6) return 'warm';
  }
  return 'neutral';
}

/** Descripción breve del ánimo propio para el prompt; no se anuncia en voz. */
export function describeBotMood(mood: Pick<BotMood, 'valence' | 'energy' | 'irritation'>): string {
  return [
    mood.valence > 0.65 ? 'buen ánimo' : mood.valence < 0.35 ? 'ánimo bajo' : 'ánimo neutro',
    mood.energy > 0.65 ? 'con energía' : mood.energy < 0.3 ? 'cansada' : 'energía media',
    mood.irritation > 0.6 ? 'irritada' : mood.irritation > 0.35 ? 'algo molesta' : 'tranquila',
  ].join(', ');
}
