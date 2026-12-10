import { isSensitiveTopic } from './opinions.js';
import { normalize, truncate } from '../util/text.js';

/**
 * Curiosidad conversacional: decide si conviene preguntar algo, sobre qué tema
 * y con qué tono. No redacta la pregunta final; el modelo la escribe con sus
 * palabras.
 *
 * Módulo puro: sin red, sin SQLite, sin reloj ni azar. Solo mira la entrada.
 * Nunca inventa un tema ni un dato de la persona: usa un interés conocido, lo
 * que la persona preguntó, o nada. Después de una pregunta del bot se espera;
 * la curiosidad no debe convertirse en interrogatorio.
 */

export interface CuriosityInput {
  /** Mensaje entrante. */
  incoming: string;
  /** ¿Es DM, mención o respuesta al bot? */
  direct: boolean;
  /** La persona preguntó algo al bot en este turno. */
  askedBot: boolean;
  /** El bot ya preguntó algo en su mensaje anterior. */
  botAskedLast?: boolean;
  /** Cuántos turnos del bot han pasado desde la última pregunta suya. */
  turnsSinceBotQuestion?: number;
  /** Intereses y notas conocidos de la persona (vacío si no hay). */
  knownInterests?: readonly string[];
  /** Temas de los que ya se habló mucho; no insistir. */
  exhaustedTopics?: readonly string[];
  /** Calidez y familiaridad de la relación (0..1); null si no se sabe. */
  warmth?: number | null;
  familiarity?: number | null;
  /** Presión para callar (0..1) y si hay conflicto o tema serio. */
  pressure?: number;
  serious?: boolean;
  /** Personas humanas en la conversación (1 = charla privada o 1:1). */
  humans?: number;
}

export interface CuriosityDecision {
  /** ¿Merece la pena preguntar algo en este turno? */
  ask: boolean;
  /** Tema o aspecto sobre el que preguntar, en 2-8 palabras, o ''. */
  topic: string;
  /** Por qué (código corto estable: 'reciprocate', 'deepen', 'invite', 'none', …). */
  reason: string;
  /** Indicación de tono para el prompt (máx. 180 caracteres) o ''. */
  instruction: string;
}

/** Con esta presión o más, callar también es conversar. */
const PRESSURE_BLOCK = 0.5;
/** Tras una pregunta del bot se deja respirar: tres turnos o más. */
const MIN_TURNS_SINCE_BOT_QUESTION = 3;
/** Familiaridad mínima para profundizar en un interés conocido. */
const DEEPEN_FAMILIARITY = 0.45;
/** En grupo se exige bastante más familiaridad antes de preguntar. */
const GROUP_HIGH_FAMILIARITY = 0.6;
/** Calidez mínima para invitar a hablar en una charla 1:1. */
const INVITE_WARMTH = 0.4;
/** Tres personas o más ya es grupo. */
const GROUP_HUMANS = 3;
/** Por debajo de esta familiaridad no se pregunta por lo personal. */
const EARLY_FAMILIARITY = 0.3;

const MAX_TOPIC_WORDS = 8;
const MAX_TOPIC_CHARS = 64;
const MAX_INSTRUCTION_CHARS = 180;
const MAX_BLOCK_CHARS = 300;
const CLOSING_LINE =
  'Una pregunta, no un interrogatorio; si la persona no la contesta, no insistas.';

/**
 * Temas que no conviene preguntar aunque no estén en la lista de opiniones:
 * salud, dinero, religión, política, familia, edad y cuerpo.
 */
const UNWELCOME_PATTERNS: readonly RegExp[] = [
  /\b(?:salud|enfermedad|enferm[oa]s?|sintoma|sintomas|medic[oa]s?|medicin[ao]|doctor(?:a)?|hospital|cirugia|diagnostic\w*|terapia|ansiedad|depresion|dolor|vacun\w*|medicament\w*|peso|dieta|adelgazar|gordo|gorda|flac[oa]|cuerpo|altura|estatura|fisico|tatuaje|piercing)\b/,
  /\b(?:dinero|sueldo|salario|ingresos|ahorro|ahorros|deuda|deudas|plata|riqueza|rico|rica|banco|hipoteca|prestamo|inversion|inversiones|cripto|bitcoin|cuanto ganas|cuanto cobras|cuanto tienes)\b/,
  /\b(?:religion|religios[oa]s?|iglesia|dios|creyente|reza|fe|catolic\w*|cristian\w*|musulman\w*|judio|judia|ateo|atea|biblia|coran)\b/,
  /\b(?:politica|politic[oa]s?|voto|votos|votar|eleccion|elecciones|partido|partidos|gobierno|presidente|presidenta|candidat[oa]s?)\b/,
  /\b(?:familia|familiar|mama|papa|madre|padre|hermano|hermana|hijo|hija|hijos|hijas|esposa|esposo|abuelo|abuela|suegro|suegra)\b/,
  /\b(?:edad|anos|cumpleanos|cumple|viej[oa]s?|cuantos anos)\b/,
];

/**
 * Preguntas personales que solo se hacen cuando ya hay confianza: relaciones,
 * trabajo, estudios y ubicación.
 */
const EARLY_PERSONAL_PATTERNS: readonly RegExp[] = [
  /\b(?:novi[oa]|pareja|casado|casada|solter[oa]|divorci\w*|relacion|relaciones|enamorad[oa]|cita|citas|ex|sales con|sale con|estas con|esta con)\b/,
  /\b(?:trabajo|trabajas|trabaja|empleo|jefe|jefa|empresa|oficio|profesion|dedicas|carrera profesional|negocio|curro)\b/,
  /\b(?:estudios|estudias|estudia|universidad|facultad|colegio|escuela|instituto|carrera|grado|master|doctorado|tesis|notas)\b/,
  /\b(?:vives|vive|ciudad|barrio|direccion|pais|ubicacion|mudaste|mudanza|de donde eres|donde estas|donde vives)\b/,
];

/** Palabras que no aportan tema: interrogativos y muletillas de pregunta. */
const QUESTION_WORDS = new Set([
  'que',
  'como',
  'cuando',
  'donde',
  'quien',
  'quienes',
  'cual',
  'cuales',
  'cuanto',
  'cuanta',
  'cuantos',
  'cuantas',
  'por',
  'para',
  'viste',
  'sabes',
  'conoces',
  'opinas',
  'piensas',
  'crees',
  'hay',
  'es',
  'son',
  'tal',
  'dime',
  'cuentame',
  'hola',
  'buenas',
  'buenos',
  'dias',
  'tardes',
  'noches',
]);

/** Conectores que no deben cerrar un tema recortado. */
const TRAILING_CONNECTORS = new Set([
  'de',
  'del',
  'la',
  'el',
  'los',
  'las',
  'un',
  'una',
  'unos',
  'unas',
  'y',
  'o',
  'u',
  'a',
  'en',
  'con',
  'por',
  'para',
  'sobre',
  'que',
  'al',
]);

/** Muletillas iniciales que no forman parte del tema. */
const LEADING_FILLERS =
  /^(?:(?:oye|che|hola|buenas|perdona|disculpa|una pregunta|pregunta|dime|cu[eé]ntame|sabes|conoces|y)\b[\s,¿¡]*)+/iu;

/** Arranque interrogativo que se puede quitar sin perder el tema. */
const LEADING_QUESTION = new RegExp(
  '^(?:' +
    'qu[eé]\\s+(?:opinas|piensas|crees|sabes|conoces|te\\s+parece|hay|es|son|significa|significan|haces|hizo|pas[oó]|tal)\\b(?:\\s+(?:de|sobre|con|del|acerca\\s+de))?' +
    '|(?:c[oó]mo|cu[aá]ndo|d[oó]nde|qui[eé]n(?:es)?|cu[aá]l(?:es)?|cu[aá]nt[oa]s?|por\\s+qu[eé]|para\\s+qu[eé]|viste|has\\s+visto|escuchaste|has\\s+escuchado|lees|has\\s+le[ií]do|hiciste|vas\\s+a|juegas)' +
    ')\\b[,\\s¿¡]*',
  'iu',
);

/** Palabras con las que la gente cierra una charla. */
const CLOSING_WORDS = new Set([
  'ok',
  'okay',
  'okey',
  'oki',
  'vale',
  'dale',
  'listo',
  'genial',
  'perfecto',
  'gracias',
  'adios',
  'chao',
  'chau',
  'bye',
  'nos',
  'vemos',
  'hasta',
  'luego',
  'pronto',
  'manana',
  'buenas',
  'noches',
  'dias',
  'tardes',
  'cuidate',
  'gusto',
  'un',
  'hablamos',
  'ya',
  'me',
  'voy',
  'piro',
  'entonces',
  'bueno',
  'pues',
  'si',
  'sip',
  'claro',
  'seguro',
  'de',
  'acuerdo',
  'total',
  'mil',
  'te',
  'lo',
  'agradezco',
  'por',
  'todo',
  'igual',
  'tambien',
  'lol',
  'xd',
]);

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function ratioOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

/** Palabras normalizadas: minúsculas y sin acentos. */
function words(text: string): string[] {
  return normalize(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

/** Quita código, menciones, emojis personalizados, URLs e IDs largos. */
function sanitizeText(text: string): string {
  if (typeof text !== 'string') return '';
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<?(?:@[!&]?|#)\d+>/g, ' ')
    .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b\d{15,21}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasMeaningfulWord(text: string): boolean {
  return words(text).some((word) => word.length >= 2 && !QUESTION_WORDS.has(word));
}

/** Tema corto y seguro: como mucho 8 palabras y 64 caracteres, sin conectores finales. */
function trimTopic(text: string): string {
  const list = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((word) => word.length > 0)
    .slice(0, MAX_TOPIC_WORDS);
  while (list.length > 0) {
    const last = list[list.length - 1] ?? '';
    if (!TRAILING_CONNECTORS.has(normalize(last))) break;
    list.pop();
  }
  let topic = '';
  for (const word of list) {
    const next = topic ? `${topic} ${word}` : word;
    if (next.length > MAX_TOPIC_CHARS) break;
    topic = next;
  }
  return topic.trim();
}

/** Deriva un tema de lo que la persona preguntó, sin copiar el mensaje entero. */
function topicFromQuestion(incoming: string): string {
  const cleaned = sanitizeText(incoming)
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .trim();
  if (!cleaned) return '';

  const stripped = cleaned.replace(LEADING_FILLERS, '').replace(LEADING_QUESTION, '').trim();
  // Si quitar el arranque deja una sola palabra, se conserva la pregunta limpia:
  // «cómo estás» funciona mejor como tema que «estás».
  const candidate = words(stripped).length >= 2 ? stripped : cleaned;
  const topic = trimTopic(candidate);
  return hasMeaningfulWord(topic) ? topic : '';
}

function isLaughter(word: string): boolean {
  return /^(?:ja|je|ji|jo|ju)+$/u.test(word);
}

/** ¿El mensaje fue un cierre (despedida, gracias, ok, risa suelta)? */
function isClosingMessage(incoming: string): boolean {
  const sanitized = sanitizeText(incoming);
  if (!sanitized.trim()) return true;
  if (/[?¿]/u.test(incoming)) return false;
  const clean = sanitized
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return true;
  const list = normalize(clean).split(' ').filter(Boolean);
  if (list.length === 0) return true;
  return list.every((word) => CLOSING_WORDS.has(word) || isLaughter(word));
}

/** ¿Ya se habló mucho de este tema? Compara por palabras, no por texto exacto. */
function isExhaustedTopic(topic: string, exhaustedTopics: readonly string[]): boolean {
  const topicTokens = new Set(words(topic).filter((word) => word.length >= 3));
  const normalizedTopic = normalize(topic);
  return exhaustedTopics.some((entry) => {
    if (typeof entry !== 'string') return false;
    if (topicTokens.size === 0) return normalize(entry) === normalizedTopic;
    const entryTokens = words(entry).filter((word) => word.length >= 3);
    if (entryTokens.length === 0) return normalize(entry) === normalizedTopic;
    return entryTokens.every((word) => topicTokens.has(word));
  });
}

/**
 * ¿Es una pregunta que no se debe hacer? Rechaza temas sensibles (los mismos
 * que las opiniones), salud, dinero, religión, política, familia, edad y
 * cuerpo, y lo personal (relaciones, trabajo, estudios, ubicación) cuando aún
 * no hay familiaridad.
 */
export function isUnwelcomeQuestion(
  topic: string,
  options: { familiarity?: number | null } = {},
): boolean {
  if (typeof topic !== 'string') return true;
  const clean = topic.replace(/\s+/g, ' ').trim();
  if (!clean) return true;
  if (/https?:\/\//iu.test(clean) || /\b\d{15,21}\b/u.test(clean)) return true;
  if (isSensitiveTopic(clean)) return true;

  const normalized = normalize(clean);
  if (!normalized) return true;
  if (UNWELCOME_PATTERNS.some((pattern) => pattern.test(normalized))) return true;

  const familiarity = ratioOrNull(options.familiarity) ?? 0;
  if (
    familiarity < EARLY_FAMILIARITY &&
    EARLY_PERSONAL_PATTERNS.some((pattern) => pattern.test(normalized))
  ) {
    return true;
  }
  return false;
}

/** Primer interés conocido que no esté agotado ni sea una pregunta incómoda. */
function pickInterest(input: CuriosityInput, familiarity: number): string {
  const seen = new Set<string>();
  for (const raw of input.knownInterests ?? []) {
    if (typeof raw !== 'string') continue;
    const topic = trimTopic(sanitizeText(raw));
    if (!topic || !hasMeaningfulWord(topic)) continue;
    const key = normalize(topic);
    if (seen.has(key)) continue;
    seen.add(key);
    if (isExhaustedTopic(topic, input.exhaustedTopics ?? [])) continue;
    if (isUnwelcomeQuestion(topic, { familiarity })) continue;
    return topic;
  }
  return '';
}

function buildInstruction(reason: string, topic: string): string {
  const text =
    reason === 'reciprocate'
      ? `Devuélvele la pregunta o pregúntale algo breve sobre ${topic}; una sola cosa y deja que la charla siga.`
      : `Puedes preguntarle algo breve sobre ${topic}: una sola cosa, y dejar que la conversación siga.`;
  return truncate(text, MAX_INSTRUCTION_CHARS);
}

function decline(reason: string): CuriosityDecision {
  return { ask: false, topic: '', reason, instruction: '' };
}

/** Decide si conviene mostrar curiosidad y sobre qué. Función pura y determinista. */
export function decideCuriosity(input: CuriosityInput): CuriosityDecision {
  const incoming = typeof input.incoming === 'string' ? input.incoming : '';
  const pressure = numberOr(input.pressure, 0);
  const familiarity = ratioOrNull(input.familiarity);
  const warmth = ratioOrNull(input.warmth);
  const humans = numberOr(input.humans, 1);
  const inGroup = humans >= GROUP_HUMANS;

  // 1. Bloqueos: no se pregunta en conflicto, con presión, recién preguntado
  //    o sin haber dejado pasar turnos.
  if (input.serious === true) return decline('serious');
  if (pressure >= PRESSURE_BLOCK) return decline('pressure');
  if (input.botAskedLast === true) return decline('already_asked');
  if (
    typeof input.turnsSinceBotQuestion === 'number' &&
    Number.isFinite(input.turnsSinceBotQuestion) &&
    input.turnsSinceBotQuestion < MIN_TURNS_SINCE_BOT_QUESTION
  ) {
    return decline('too_soon');
  }

  const interest = pickInterest(input, familiarity ?? 0);
  const questionTopic = topicFromQuestion(incoming);
  const safeQuestionTopic =
    questionTopic &&
    !isUnwelcomeQuestion(questionTopic, { familiarity }) &&
    !isExhaustedTopic(questionTopic, input.exhaustedTopics ?? [])
      ? questionTopic
      : '';

  // 2. Motivo: reciprocidad, profundizar en un interés o invitar a hablar.
  let reason: string;
  let topic: string;
  if (input.askedBot === true) {
    reason = 'reciprocate';
    topic = safeQuestionTopic || interest;
  } else if (
    familiarity !== null &&
    familiarity >= (inGroup ? GROUP_HIGH_FAMILIARITY : DEEPEN_FAMILIARITY) &&
    interest
  ) {
    reason = 'deepen';
    topic = interest;
  } else if (
    !inGroup &&
    warmth !== null &&
    warmth >= INVITE_WARMTH &&
    !isClosingMessage(incoming) &&
    interest
  ) {
    reason = 'invite';
    topic = interest;
  } else if (inGroup) {
    return decline('group_restraint');
  } else if (!interest) {
    return decline('no_topic');
  } else {
    return decline('not_close_enough');
  }

  if (!topic) return decline(questionTopic ? 'unwelcome' : 'no_topic');

  return {
    ask: true,
    topic,
    reason,
    instruction: buildInstruction(reason, topic),
  };
}

/** Bloque breve para el prompt, o '' si no hay nada útil que indicar. */
export function curiosityPromptBlock(decision: CuriosityDecision): string {
  if (!decision.ask) return '';
  const topic = (decision.topic ?? '').trim();
  const instruction = (decision.instruction ?? '').trim();
  if (!topic || !instruction) return '';
  const block = `[Curiosidad] ${instruction}\n${CLOSING_LINE}`;
  return truncate(block, MAX_BLOCK_CHARS);
}
