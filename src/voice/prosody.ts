/**
 * Prosodia para voz: convierte texto de chat en un guion hablado natural.
 *
 * El modulo es puro (sin red, disco ni reloj) para poder probarlo de forma
 * determinista. Las tasas devueltas usan el formato que acepta Edge TTS:
 * `+5%` para rate/volume y `+8Hz` para pitch.
 */

export type SpeechStyle = 'neutral' | 'warm' | 'excited' | 'tired' | 'serious';

export interface HumanizeSpeechOptions {
  style?: SpeechStyle;
  maxChars?: number;
  /**
   * Inserta comas y pausas heurísticas. Se puede desactivar para un TTS que ya
   * interpreta bien la puntuación original.
   */
  pauseInsertion?: boolean;
}

export interface SpeechScript {
  text: string;
  rate: string;
  pitch: string;
  volume: string;
}

interface StyleProsody {
  rate: number;
  pitch: number;
  volume: number;
}

const STYLE_PROSODY: Record<SpeechStyle, StyleProsody> = {
  neutral: { rate: 0, pitch: 0, volume: 0 },
  warm: { rate: -3, pitch: 2, volume: 0 },
  excited: { rate: 12, pitch: 6, volume: 5 },
  tired: { rate: -12, pitch: -4, volume: -4 },
  serious: { rate: -4, pitch: -4, volume: 0 },
};

/** Abreviaturas de chat que se pueden expandir sin cambiar el significado. */
const ABBREVIATIONS: Record<string, string> = {
  q: 'que',
  qe: 'que',
  xq: 'porque',
  xke: 'porque',
  pq: 'porque',
  porq: 'porque',
  xfa: 'por favor',
  porfa: 'por favor',
  porfis: 'por favor',
  tb: 'también',
  tmb: 'también',
  tmbn: 'también',
  tbn: 'también',
  dsp: 'después',
  desp: 'después',
  dps: 'después',
  mñn: 'mañana',
  mnn: 'mañana',
  bn: 'bien',
  bno: 'bueno',
  grax: 'gracias',
  grx: 'gracias',
  hla: 'hola',
  asiq: 'así que',
  finde: 'fin de semana',
  msj: 'mensaje',
  msg: 'mensaje',
  ntp: 'no te preocupes',
  tqm: 'te quiero mucho',
};

const OPENER_RE =
  /(^|[.!?]\s+)(oye|oigan|mira|miren|pues|entonces|che|la verdad|por cierto|además|ademas|igual|obvio|venga|dale|escucha|escúchame|escuchame)\b(?!\s*[,.;:!?…])/giu;
const CONTRASTIVE_RE =
  /([^\s,;.!?…])\s+(pero|aunque|sino|sin embargo|no obstante|en cambio)\b/giu;
const WORD_RE = /\p{L}[\p{L}\p{M}]*/gu;

const EMOJI_STYLES: Partial<Record<Exclude<SpeechStyle, 'neutral'>, string>> = {
  warm: '❤🧡💛💚💙💜🤍🤗🥰😊🙂😌😘💕💖🫶',
  excited: '😂🤣🔥🎉🥳💥😍🤩😆😁😃😄🙌👏⚡🚀',
  tired: '😴😪🥱💤😞😔😩😫🫠',
  serious: '😐😑🤨😠😤😡😬😢😭⚠',
};

const WORD_STYLES: Partial<Record<Exclude<SpeechStyle, 'neutral'>, RegExp>> = {
  warm:
    /\b(gracias|te quiero|abrazo|abrazos|carino|amig[oa]|buenas|buenos dias|buenas noches|me alegra|que lindo|por favor|cuidade|bendiciones|feliz cumpleanos|te extrano)\b/g,
  excited:
    /\b(genial|increible|buenisimo|espectacular|brutal|wow|guau|jaja\w*|jeje\w*|lol|epico|vamos|dale|felicidades|feliz|emocionad[oa]|ansios[oa])\b/g,
  tired:
    /\b(cansad[oa]|agotad[oa]|sueno|dormir|acostar|aburrid[oa]|pesad[oa]|flojera|resaca|trasnochad[oa]|no puedo mas|uff|uf)\b/g,
  serious:
    /\b(importante|serio|seria|urgente|problema|problemas|cuidado|atencion|disculpa|perdon|norma|regla|reglas|seguridad|riesgo|peligro|enferm[oa]|hospital|triste|preocupad[oa]|enojad[oa]|molest[oa]|necesito hablar|tenemos que hablar)\b/g,
};

export function humanizeSpeech(text: string, options: HumanizeSpeechOptions = {}): SpeechScript {
  const style: SpeechStyle =
    options.style && options.style in STYLE_PROSODY ? options.style : 'neutral';
  const prosody = STYLE_PROSODY[style];
  const speech: SpeechScript = {
    text: '',
    rate: signed(prosody.rate, '%'),
    pitch: signed(prosody.pitch, 'Hz'),
    volume: signed(prosody.volume, '%'),
  };

  let clean = prepareText(text);
  if (!clean) return speech;

  clean = expandAbbreviations(clean);
  if (options.pauseInsertion !== false) clean = insertPauses(clean);
  clean = normalizePunctuation(clean);
  clean = applyMaxChars(clean, options.maxChars);

  speech.text = clean;
  return speech;
}

/**
 * Heuristica barata (sin IA) para elegir el tono de la voz. No necesita ser
 * perfecta: solo evita que todo suene igual.
 */
export function detectStyle(text: string): SpeechStyle {
  if (!text || !text.trim()) return 'neutral';
  const folded = fold(text);
  const scores: Record<SpeechStyle, number> = {
    neutral: 0,
    warm: 0,
    excited: 0,
    tired: 0,
    serious: 0,
  };

  for (const [style, emojis] of Object.entries(EMOJI_STYLES) as Array<
    [Exclude<SpeechStyle, 'neutral'>, string]
  >) {
    let count = 0;
    for (const char of text) {
      if (emojis.includes(char)) count += 1;
    }
    if (count > 0) scores[style] += Math.min(6, count * 2);
  }

  for (const [style, pattern] of Object.entries(WORD_STYLES) as Array<
    [Exclude<SpeechStyle, 'neutral'>, RegExp]
  >) {
    const matches = folded.match(pattern);
    if (matches) scores[style] += Math.min(6, matches.length * 2);
  }

  const exclamations = (text.match(/[!¡]/g) ?? []).length;
  if (exclamations >= 2) scores.excited += 3;
  else if (exclamations === 1) scores.excited += 1;

  const caps = text.match(/\b[A-ZÁÉÍÓÚÜÑ]{4,}\b/g) ?? [];
  if (caps.length > 0) scores.excited += Math.min(3, caps.length);

  if (/(?:\.{3,}|…)/.test(text)) scores.tired += 1;

  let best: SpeechStyle = 'neutral';
  let bestScore = 1;
  // En empate gana el tono mas sobrio para no exagerar.
  for (const style of ['serious', 'tired', 'excited', 'warm'] as const) {
    if (scores[style] > bestScore) {
      best = style;
      bestScore = scores[style];
    }
  }
  return best;
}

function prepareText(input: string): string {
  if (typeof input !== 'string') return '';
  let text = input.normalize('NFC').replace(/\r\n?/g, '\n');

  text = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<a?:[A-Za-z0-9_~]+:\d+>/g, ' ')
    .replace(/<@[!&]?\d+>/g, ' ')
    .replace(/<#\d+>/g, ' ')
    .replace(/<t:\d+(?::[tTdDfFR])?>/g, ' ')
    .replace(/\bhttps?:\/\/[^\s]+/giu, ' ')
    .replace(/\bwww\.[^\s]+/giu, ' ')
    .replace(/\b(?:discord\.gg|discord(?:app)?\.com\/invite)\/[^\s]+/giu, ' ')
    .replace(
      /\b(?:[\p{L}\p{N}-]+\.)+(?:com|net|org|io|gg|es|mx|ar|co|tv|me|app|dev)(?:\/\S*)?/giu,
      ' ',
    )
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D\u20E3]/gu, ' ')
    .replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '')
    .replace(/[\u200B-\u200F\u2060\uFEFF]/g, '')
    .replace(/(^|\n)\s*[-+*]\s+/g, '$1')
    .replace(/(^|\n)\s*\d+[.)]\s+/g, '$1')
    .replace(/[*_~>#|]+/g, ' ')
    .replace(/@(everyone|here)\b/giu, ' ')
    .replace(/\b\d{15,25}\b/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/giu, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();

  return text;
}

function expandAbbreviations(text: string): string {
  return text.replace(WORD_RE, (word: string, offset: number, whole: string) => {
    const key = word.toLocaleLowerCase('es');
    const expansion = ABBREVIATIONS[key];
    if (!expansion) return word;
    // No tocar iniciales/nombres propios escritos en mayusculas.
    if (word.length === 1 && word !== key) return word;
    if (word.length > 1 && word === word.toLocaleUpperCase('es')) return word;

    const before = whole[offset - 1] ?? '';
    const after = whole[offset + word.length] ?? '';
    // Solo palabras sueltas: evita URLs, correos, handles y rutas.
    if (/[@_/\\-]/.test(before) || /[@_/\\-]/.test(after)) return word;
    if (/\d/.test(before) || /\d/.test(after)) return word;

    if (word[0] && word[0] === word[0].toLocaleUpperCase('es')) {
      return expansion.charAt(0).toLocaleUpperCase('es') + expansion.slice(1);
    }
    return expansion;
  });
}

function insertPauses(text: string): string {
  let result = text;

  // Un salto de linea es una pausa de frase, no una pausa larga sin sentido.
  result = result.replace(/\n+/g, (_match, offset: number, whole: string) => {
    const before = whole[offset - 1] ?? '';
    return /[.!?…]$/.test(before) ? ' ' : '. ';
  });

  result = result.replace(/(?<!\d)\s+[—–-]\s+(?!\d)/g, ', ');
  result = result.replace(/\s*;\s*/g, ', ');
  result = result.replace(/\s*\(\s*([^()]+?)\s*\)\s*/g, ', $1, ');

  result = result.replace(OPENER_RE, (_match, prefix: string, word: string) => `${prefix}${word},`);

  result = result.replace(
    CONTRASTIVE_RE,
    (match: string, before: string, conjunction: string, offset: number, whole: string) => {
      const prior = whole.slice(0, offset + before.length);
      const segment = prior.split(/[.!?…,;:]/).pop() ?? '';
      if (segment.trim().length < 8) return match;
      return `${before}, ${conjunction}`;
    },
  );

  result = result.replace(
    /\b(o sea|digamos|qué sé yo|que se yo)\b(?!\s*[,.;:!?…]|$)/giu,
    '$1,',
  );
  result = result.replace(/\b(eh|em|mmm+|hmm+)\b(?!\s*[,.;:!?…])/giu, '$1...');

  return result;
}

function normalizePunctuation(text: string): string {
  let result = text
    .replace(/[!¡]{2,}/g, '!')
    .replace(/\?{2,}/g, '?')
    .replace(/\.{4,}/g, '...')
    .replace(/,\s*,+/g, ',')
    .replace(/\s+([,.;:!?…])/g, '$1')
    .replace(/([,.;:!?…])(?=\S)/g, (match: string, punctuation: string, offset: number, whole: string) => {
      const previous = whole[offset - 1] ?? '';
      const next = whole[offset + 1] ?? '';
      if (
        (punctuation === '.' || punctuation === ',' || punctuation === ':') &&
        /\d/.test(previous) &&
        /\d/.test(next)
      ) {
        return match;
      }
      if (punctuation === '.' && next === '.') return match;
      return `${punctuation} `;
    })
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?…])/g, '$1')
    .replace(/[,;:]+$/g, '')
    .trim();

  if (result && !/[.!?…]$/.test(result)) result += '.';
  return result;
}

function applyMaxChars(text: string, maxChars?: number): string {
  if (maxChars === undefined || !Number.isFinite(maxChars)) return text;
  const limit = Math.floor(maxChars);
  if (limit <= 0) return '';
  if (text.length <= limit) return text;

  const window = text.slice(0, limit);
  const boundaries = [
    window.lastIndexOf('. '),
    window.lastIndexOf('? '),
    window.lastIndexOf('! '),
    window.lastIndexOf('... '),
    window.lastIndexOf(', '),
    window.lastIndexOf(' '),
  ];
  let cut = limit;
  for (const boundary of boundaries) {
    if (boundary >= Math.min(16, Math.floor(limit * 0.5))) {
      cut = boundary;
      break;
    }
  }

  let result = text.slice(0, cut).trimEnd();
  result = result.replace(/[,;:\s]+$/g, '');
  if (result.length >= limit) return result.slice(0, limit).trimEnd();
  if (/[.!?…]$/.test(result)) return result;
  return `${result}…`;
}

function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function signed(value: number, unit: '%' | 'Hz'): string {
  return `${value >= 0 ? '+' : '-'}${Math.abs(value)}${unit}`;
}
