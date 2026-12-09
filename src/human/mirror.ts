import { truncate } from '../util/text.js';

/**
 * Espejo de estilo del chat.
 *
 * Funciones puras: reciben los últimos mensajes y devuelven rasgos agregados
 * para que el bot escriba con una forma parecida a la del canal. No identifica
 * personas ni copia muletillas concretas; solo mide longitud, emojis,
 * mayúsculas, puntuación final, risas y ráfagas.
 */

export interface ChatSample {
  role: 'user' | 'assistant';
  content: string;
  userId?: string;
}

export interface ChatStyle {
  samples: number;
  medianWords: number;
  p80Words: number;
  emojiRate: number;
  lowercaseStartRate: number;
  noFinalPunctuationRate: number;
  laughter: string[];
  multiMessageRate: number;
  botMedianWords: number;
}

const LAUGHTER_FORMS = ['jaja', 'jeje', 'jsjs', 'lol', 'xd'] as const;

const LAUGHTER_PATTERNS: Record<(typeof LAUGHTER_FORMS)[number], RegExp> = {
  jaja: /\bjaja+\b/gi,
  jeje: /\bjeje+\b/gi,
  jsjs: /\b(?:js){2,}\b/gi,
  lol: /\blol+\b/gi,
  xd: /\bxd+\b/gi,
};

const DESCRIBE_HEADER = '[Cómo se escribe aquí]';
const DESCRIBE_CLOSING =
  'Adáptate sin imitar a nadie en concreto ni copiar muletillas ajenas.';
const MAX_DESCRIBE = 420;

interface PreparedSample {
  role: 'user' | 'assistant';
  userId: string;
  weight: number;
  words: number;
  emoji: boolean;
  lowercaseStart: boolean;
  noFinalPunctuation: boolean;
  content: string;
}

function visibleContent(content: string): string {
  return content.replace(/```[\s\S]*?```/g, ' ').trim();
}

function cleanedForWords(content: string): string {
  return content
    .replace(/<@!?\d+>/g, ' ')
    .replace(/<@&\d+>/g, ' ')
    .replace(/<#\d+>/g, ' ')
    .replace(/<a?:[A-Za-z0-9_]+:\d+>/g, ' ')
    .replace(/<https?:\/\/\S+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function countWords(content: string): number {
  const clean = cleanedForWords(content);
  if (!clean) return 0;
  return clean.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

function hasEmoji(content: string): boolean {
  return /\p{Extended_Pictographic}/u.test(content) || /<a?:[A-Za-z0-9_]+:\d+>/.test(content);
}

function startsLowercase(content: string): boolean {
  const letter = /[\p{L}]/u.exec(cleanedForWords(content))?.[0];
  if (!letter) return false;
  return letter === letter.toLowerCase() && letter !== letter.toUpperCase();
}

function endsWithoutPunctuation(content: string): boolean {
  const clean = visibleContent(content);
  return !/[.!?…]["'”’)]*\s*$/u.test(clean);
}

function isIgnorable(raw: string): boolean {
  const content = raw.trim();
  if (!content) return true;
  // Solo un enlace, aunque venga entre <>.
  if (/^(?:<https?:\/\/\S+>|https?:\/\/\S+)$/.test(content)) return true;
  // Solo adjuntos o etiquetas entre corchetes: [imagen], [adjunto], [sticker]...
  if (/^(?:\s*\[[^\]]*\]\s*)+$/.test(content)) return true;
  return false;
}

function prepare(sample: ChatSample, authorId: string): PreparedSample | null {
  if (!sample || typeof sample.content !== 'string') return null;
  if (sample.role !== 'user' && sample.role !== 'assistant') return null;
  if (isIgnorable(sample.content)) return null;
  const content = visibleContent(sample.content);
  if (!content) return null;
  const words = countWords(content);
  const emojiOnly = words === 0 && hasEmoji(content);
  if (words === 0 && !emojiOnly) return null;

  const userId = typeof sample.userId === 'string' ? sample.userId.trim() : '';
  const weight = sample.role === 'user' && authorId && userId === authorId ? 2 : 1;
  return {
    role: sample.role,
    userId,
    weight,
    words,
    emoji: hasEmoji(content),
    lowercaseStart: startsLowercase(content),
    noFinalPunctuation: endsWithoutPunctuation(content),
    content,
  };
}

function weightedMedian(samples: PreparedSample[], pick: (sample: PreparedSample) => number): number {
  const values: number[] = [];
  for (const sample of samples) {
    const repeats = sample.weight === 2 ? 2 : 1;
    for (let index = 0; index < repeats; index += 1) values.push(pick(sample));
  }
  return medianOf(values);
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

function percentile80(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.8) - 1));
  return sorted[index];
}

function weightedRate(
  samples: PreparedSample[],
  predicate: (sample: PreparedSample) => boolean,
): number {
  let total = 0;
  let hits = 0;
  for (const sample of samples) {
    total += sample.weight;
    if (predicate(sample)) hits += sample.weight;
  }
  return total > 0 ? hits / total : 0;
}

function weightedWords(samples: PreparedSample[]): number[] {
  const values: number[] = [];
  for (const sample of samples) {
    const repeats = sample.weight === 2 ? 2 : 1;
    for (let index = 0; index < repeats; index += 1) values.push(sample.words);
  }
  return values;
}

function detectLaughter(samples: PreparedSample[]): string[] {
  const counts = new Map<string, number>();
  for (const sample of samples) {
    for (const form of LAUGHTER_FORMS) {
      const matches = sample.content.match(LAUGHTER_PATTERNS[form]);
      if (!matches || matches.length === 0) continue;
      counts.set(form, (counts.get(form) ?? 0) + matches.length * sample.weight);
    }
  }
  return LAUGHTER_FORMS.filter((form) => (counts.get(form) ?? 0) > 0)
    .sort(
      (a, b) =>
        (counts.get(b) ?? 0) - (counts.get(a) ?? 0) ||
        LAUGHTER_FORMS.indexOf(a) - LAUGHTER_FORMS.indexOf(b),
    )
    .slice(0, 3);
}

function multiMessageRate(samples: PreparedSample[]): number {
  interface Turn {
    userId: string;
    weight: number;
    length: number;
  }
  const turns: Turn[] = [];
  let current: Turn | null = null;
  for (const sample of samples) {
    if (sample.role !== 'user') {
      current = null;
      continue;
    }
    if (current && current.userId === sample.userId) {
      current.length += 1;
      continue;
    }
    current = { userId: sample.userId, weight: sample.weight, length: 1 };
    turns.push(current);
  }
  if (turns.length === 0) return 0;
  let total = 0;
  let multi = 0;
  for (const turn of turns) {
    total += turn.weight;
    if (turn.length > 1) multi += turn.weight;
  }
  return total > 0 ? multi / total : 0;
}

/** Analiza los mensajes y devuelve un perfil agregado del canal. */
export function analyzeChatStyle(
  messages: ChatSample[],
  options: { authorId?: string } = {},
): ChatStyle {
  const authorId = typeof options.authorId === 'string' ? options.authorId.trim() : '';
  const prepared = (Array.isArray(messages) ? messages : [])
    .map((sample) => prepare(sample, authorId))
    .filter((sample): sample is PreparedSample => sample !== null);

  const human = prepared.filter((sample) => sample.role === 'user');
  const bot = prepared.filter((sample) => sample.role === 'assistant');

  return {
    samples: human.length,
    medianWords: weightedMedian(human, (sample) => sample.words),
    p80Words: percentile80(weightedWords(human)),
    emojiRate: weightedRate(human, (sample) => sample.emoji),
    lowercaseStartRate: weightedRate(human, (sample) => sample.lowercaseStart),
    noFinalPunctuationRate: weightedRate(human, (sample) => sample.noFinalPunctuation),
    laughter: detectLaughter(human),
    multiMessageRate: multiMessageRate(prepared),
    botMedianWords: weightedMedian(bot, (sample) => sample.words),
  };
}

function lengthLine(style: ChatStyle): string {
  const normal = Math.max(1, Math.round(style.medianWords));
  if (style.medianWords <= 8) {
    return `Mensajes cortos: lo normal son ~${normal} palabras; no contestes con párrafos salvo que te pregunten algo que lo pida.`;
  }
  if (style.medianWords <= 18) {
    return `Mensajes breves: lo normal son ~${normal} palabras; ve al grano.`;
  }
  if (style.medianWords <= 35) {
    return `Mensajes de longitud media: ~${normal} palabras suele bastar.`;
  }
  return `Aquí se escriben mensajes largos: ~${normal} palabras es lo normal; puedes desarrollar un poco más.`;
}

/** Bloque corto para el prompt, o '' si no hay muestra suficiente. */
export function describeChatStyle(style: ChatStyle): string {
  if (!style || style.samples < 4) return '';

  const lines: string[] = [lengthLine(style)];
  if (style.emojiRate < 0.15) {
    lines.push('Casi nadie usa emojis; úsalos poco o nada.');
  } else if (style.emojiRate > 0.5) {
    lines.push('Aquí se usan emojis con frecuencia.');
  }

  if (style.lowercaseStartRate > 0.6 && style.noFinalPunctuationRate > 0.6) {
    lines.push('Se escribe en minúsculas y sin punto final; puedes soltarte igual.');
  }

  const laughterLine =
    style.laughter.length > 0
      ? `La risa aquí es ${style.laughter.map((form) => `“${form}”`).join('/')}.`
      : '';
  if (laughterLine) lines.push(laughterLine);

  if (
    style.botMedianWords > 0 &&
    style.medianWords >= 3 &&
    style.botMedianWords > style.medianWords * 2
  ) {
    lines.push('Vienes escribiendo bastante más largo que el resto; acorta.');
  }

  if (lines.length > 4) {
    const laughterIndex = lines.indexOf(laughterLine);
    if (laughterIndex >= 0) lines.splice(laughterIndex, 1);
  }
  const body = lines.slice(0, 4).join('\n');
  const room = MAX_DESCRIBE - DESCRIBE_HEADER.length - DESCRIBE_CLOSING.length - 2;
  const trimmed = body.length > room ? truncate(body, Math.max(0, room)) : body;
  const output = `${DESCRIBE_HEADER}\n${trimmed}\n${DESCRIBE_CLOSING}`;
  return output.length <= MAX_DESCRIBE ? output : output.slice(0, MAX_DESCRIBE);
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * Presupuesto de longitud para la respuesta. Si el mensaje entrante es largo
 * (o no hay muestra), es generoso; si el canal es de mensajes cortos, aprieta.
 */
export function replyLengthBudget(
  style: ChatStyle,
  incomingWords: number,
): { targetWords: number; maxWords: number } {
  const incoming = Number.isFinite(incomingWords) ? Math.max(0, incomingWords) : 0;
  if (!style || style.samples < 4 || incoming > 40) {
    return { targetWords: 40, maxWords: 220 };
  }
  const targetWords = clamp(Math.round((style.medianWords + incoming) / 2), 4, 60);
  const maxWords = clamp(Math.max(targetWords * 3, style.p80Words * 2), 12, 220);
  return { targetWords, maxWords };
}
