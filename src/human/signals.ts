import { truncate } from '../util/text.js';
import { zonedParts, zonedTimeToUtc } from '../scheduler/time.js';

/**
 * Extracción barata y conservadora de señales sociales del texto.
 *
 * No sustituye a una extracción con IA: sirve para que el bot reaccione a
 * cumpleaños, gustos, límites y promesas incluso cuando el modelo no está
 * disponible o el presupuesto está agotado.
 */

export interface ProfileHints {
  timezone?: string;
  birthday?: string;
  pronouns?: string;
  language?: string;
  interests?: string[];
  dislikes?: string[];
  boundaries?: string;
  communicationStyle?: string;
}

export interface CommitmentHint {
  description: string;
  kind: 'promise' | 'open_loop' | 'follow_up' | 'bot_promise';
  dueAt?: number;
  followUpAt?: number;
}

export interface ConsentHints {
  dmConsent?: boolean;
  proactiveConsent?: boolean;
  memoryConsent?: boolean;
  voiceConsent?: boolean;
}

const MONTHS: Record<string, number> = {
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  setiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
};

const WEEKDAYS: Record<string, number> = {
  domingo: 0,
  lunes: 1,
  martes: 2,
  miércoles: 3,
  miercoles: 3,
  jueves: 4,
  viernes: 5,
  sábado: 6,
  sabado: 6,
};

const MONTH_PATTERN = Object.keys(MONTHS).join('|');
const WEEKDAY_PATTERN = Object.keys(WEEKDAYS).join('|');

const BIRTHDAY_PATTERNS = [
  new RegExp(`\\bmi cumplea(?:ñ|n)os (?:es|fue) (?:el )?(\\d{1,2}) de (${MONTH_PATTERN})\\b`, 'i'),
  new RegExp(`\\bcumplo a(?:ñ|n)os (?:el )?(\\d{1,2}) de (${MONTH_PATTERN})\\b`, 'i'),
  new RegExp(`\\bnac(?:í|i) (?:el )?(\\d{1,2}) de (${MONTH_PATTERN})\\b`, 'i'),
];

const TIMEZONE_PATTERNS = [
  /\bmi zona horaria es\s+([A-Za-z_\/+-]{3,40})\b/i,
  /\bestoy en (?:la )?zona horaria\s+([A-Za-z_\/+-]{3,40})\b/i,
  /\b(?:UTC|GMT)\s?([+-]\d{1,2}(?::\d{2})?)\b/i,
];

const PRONOUN_PATTERNS = [
  /\bmis pronombres son\s+([^.,;\n]{2,40})/i,
  /\bpronombres?:\s*([^.,;\n]{2,40})/i,
  /\bme gusta que me digan\s+([^.,;\n]{2,40})/i,
];

const INTEREST_PATTERNS = [
  /\bme gustan?\s+([^.;\n]{2,100})/i,
  /\bme encantan?\s+([^.;\n]{2,100})/i,
  /\bsoy fan de\s+([^.;\n]{2,100})/i,
  /\bme interesa(?:n)?\s+([^.;\n]{2,100})/i,
];

const DISLIKE_PATTERNS = [
  /\bno me gustan?\s+([^.;\n]{2,100})/i,
  /\bodio\s+([^.;\n]{2,100})/i,
  /\bme molesta(?:n)?\s+([^.;\n]{2,100})/i,
];

const BOUNDARY_PATTERNS = [
  /\bno me hables de\s+([^.;\n]{2,140})/i,
  /\bevita(?:r)? (?:hablar|tocar) (?:de|el tema de)\s+([^.;\n]{2,140})/i,
  /\bno toques el tema de\s+([^.;\n]{2,140})/i,
];

const STYLE_PATTERNS = [
  /\bprefiero que me hables\s+([^.;\n]{2,100})/i,
  /\bháblame\s+(formal|informal|directo|con cariño|con humor|sin emojis)\b/i,
];

const COMMITMENT_PATTERNS: Array<{ pattern: RegExp; kind: CommitmentHint['kind'] }> = [
  { pattern: /\bte aviso\b/i, kind: 'promise' },
  { pattern: /\bte cuento\b/i, kind: 'open_loop' },
  { pattern: /\bmañana te (?:aviso|cuento|digo|escribo|mando|paso)\b/i, kind: 'promise' },
  { pattern: /\bquedamos (?:en|que)\b/i, kind: 'promise' },
  { pattern: /\bprometo\b/i, kind: 'promise' },
  { pattern: /\bme comprometo\b/i, kind: 'promise' },
  { pattern: /\bpendiente (?:de|con)\b/i, kind: 'open_loop' },
  { pattern: /\bluego te (?:digo|cuento|aviso|escribo|mando)\b/i, kind: 'promise' },
  { pattern: /\bdespués te (?:digo|cuento|aviso|escribo|mando)\b/i, kind: 'promise' },
  { pattern: /\bal rato te (?:digo|cuento|aviso|escribo|mando)\b/i, kind: 'promise' },
  { pattern: /\b(?:al rato|luego|después|mas tarde|más tarde)\s+(?:hablamos|seguimos|continuamos|retomamos|seguir|retomar)\b/i, kind: 'open_loop' },
  { pattern: /\b(?:hablamos|seguimos|continuamos|retomamos)\s+(?:al rato|luego|después|mas tarde|más tarde)\b/i, kind: 'open_loop' },
  { pattern: /\bte (?:escribo|mando|busco) (?:luego|mañana|al rato|después)\b/i, kind: 'promise' },
  { pattern: /\bte paso (?:el|la|los|las|un|una)\b/i, kind: 'promise' },
  { pattern: /\bte tengo (?:una|un|el|la)\b/i, kind: 'open_loop' },
];

const RELATIVE_TIME = /\ben\s+(\d{1,4})\s+(minutos?|horas?|días?|dias?|semanas?)\b/i;

/** Un "al rato" suelto también es una charla que queda pendiente. */
const SOFT_DELAY = /^(?:al rato|al ratito|ahorita|lueguito|luego|después|mas tarde|más tarde)[.!…]*$/i;

const CONSENT_PATTERNS: Array<{ pattern: RegExp; key: keyof ConsentHints; value: boolean }> = [
  {
    pattern: /\bno me (?:escribas|mandes|env[ií]es)[^.\n]{0,40}\b(?:dm|privado|mensaje directo)\b/i,
    key: 'dmConsent',
    value: false,
  },
  {
    pattern: /\b(?:puedes|pod[eé]s) (?:escribirme|mandarme|enviarme)[^.\n]{0,40}\b(?:dm|privado|mensaje directo)\b/i,
    key: 'dmConsent',
    value: true,
  },
  {
    pattern: /\bno (?:tomes|tengas) (?:la )?iniciativa\b|\bno me (?:hables|escribas) sin que te hable\b/i,
    key: 'proactiveConsent',
    value: false,
  },
  {
    pattern: /\b(?:puedes|pod[eé]s) (?:tomar|tener) (?:la )?iniciativa\b|\b(?:háblame|hablame) tú(?![a-záéíóúñ0-9_])/i,
    key: 'proactiveConsent',
    value: true,
  },
  {
    // Revocación explícita sobre la memoria que el bot guarda de la persona.
    // «olvida esto» / «olvida lo que dije» no revocan el consentimiento: son
    // peticiones sobre un dato concreto.
    pattern:
      /\bno\s+me\s+(?:guardes|recuerdes|memorices)\b|\bno\s+(?:quiero|hace\s+falta)\s+que\s+(?:me\s+)?(?:guardes|recuerdes|memorices)\b|\bno\s+(?:guardes|recuerdes|memorices)\s+(?:nada\s+)?(?:de|sobre)\s+m[ií](?![\p{L}\p{N}_])|\b(?:olv[ií]dame|forget\s+me)\b|\bolv[ií]da\s+(?:todo\s+)?(?:lo\s+que\s+(?:sabes|recuerdas)\s+de\s+m[ií](?![\p{L}\p{N}_])|lo\s+m[ií]o|mis\s+datos)(?![\p{L}\p{N}_])|\bborra(?:r)?\s+(?:todo\s+)?(?:lo\s+que\s+sabes\s+de\s+m[ií](?![\p{L}\p{N}_])|mis\s+datos)(?![\p{L}\p{N}_])/iu,
    key: 'memoryConsent',
    value: false,
  },
  {
    // Opt-in solo con fórmulas sobre la memoria del bot. «Recuerda que mañana
    // tengo examen» es hablar de sus cosas, no dar permiso de memoria.
    pattern:
      /\b(?:puedes|pod[eé]s)\s+(?:volver\s+a\s+)?recordarme(?:\s+lo\s+que\s+(?:hablamos|te\s+cuento|te\s+digo))?\s*[.!]*$|\b(?:puedes|pod[eé]s)\s+(?:volver\s+a\s+)?recordar\s+lo\s+m[ií]o\b|\b(?:puedes|pod[eé]s)\s+guardar\s+(?:lo\s+que\s+te\s+digo|mis\s+datos|(?:cosas|datos)\s+(?:de|sobre)\s+m[ií])(?![a-záéíóúñ0-9_])|\bguarda\s+mis\s+datos\b|\bs[ií]\s*,?\s+(?:recuérdame|recuerdame)\b|\bvuelve\s+a\s+recordar\s+lo\s+m[ií]o\b/i,
    key: 'memoryConsent',
    value: true,
  },
  {
    pattern: /\b(?:puedes|pod[eé]s) (?:hablar|unirte)[^.\n]{0,30}\b(?:voz|llamada)\b/i,
    key: 'voiceConsent',
    value: true,
  },
  {
    pattern: /\bno (?:entres|un[ií]te)[^.\n]{0,30}\b(?:voz|llamada)\b/i,
    key: 'voiceConsent',
    value: false,
  },
];

export function extractConsentHints(text: string): ConsentHints {
  const clean = normalizeText(text);
  if (!clean) return {};
  const hints: ConsentHints = {};
  for (const entry of CONSENT_PATTERNS) {
    if (entry.pattern.test(clean)) hints[entry.key] = entry.value;
  }
  return hints;
}

export function extractProfileHints(text: string): ProfileHints {
  const clean = normalizeText(text);
  if (!clean) return {};
  const hints: ProfileHints = {};

  for (const pattern of BIRTHDAY_PATTERNS) {
    const match = pattern.exec(clean);
    if (!match) continue;
    const day = Number(match[1]);
    const month = MONTHS[(match[2] ?? '').toLowerCase()];
    if (month && day >= 1 && day <= 31) hints.birthday = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    break;
  }

  for (const pattern of TIMEZONE_PATTERNS) {
    const match = pattern.exec(clean);
    if (!match) continue;
    const value = match[1]?.trim();
    if (!value) continue;
    hints.timezone = value.startsWith('+') || value.startsWith('-') ? `UTC${value}` : value;
    break;
  }

  for (const pattern of PRONOUN_PATTERNS) {
    const match = pattern.exec(clean);
    if (match?.[1]) {
      hints.pronouns = truncate(match[1].trim(), 40);
      break;
    }
  }

  const interests = collectMatches(clean, INTEREST_PATTERNS, 5).filter(
    (value) => !/^que\b/i.test(value),
  );
  if (interests.length > 0) hints.interests = interests;
  const dislikes = collectMatches(clean, DISLIKE_PATTERNS, 5);
  if (dislikes.length > 0) hints.dislikes = dislikes;

  for (const pattern of BOUNDARY_PATTERNS) {
    const match = pattern.exec(clean);
    if (match?.[1]) {
      hints.boundaries = truncate(match[1].trim(), 200);
      break;
    }
  }

  for (const pattern of STYLE_PATTERNS) {
    const match = pattern.exec(clean);
    if (match?.[1]) {
      hints.communicationStyle = truncate(match[1].trim(), 100);
      break;
    }
  }

  return hints;
}

export function extractCommitments(
  text: string,
  now = Date.now(),
  timeZone?: string,
): CommitmentHint[] {
  const clean = normalizeText(text);
  if (!clean) return [];
  const hint = COMMITMENT_PATTERNS.find((entry) => entry.pattern.test(clean));
  if (!hint) {
    if (clean.length <= 24 && SOFT_DELAY.test(clean)) {
      const dueAt = estimateDueAt(clean, now, timeZone) ?? now + 90 * 60_000;
      return [
        {
          description: 'Retomar la charla que quedó para más tarde',
          kind: 'open_loop',
          dueAt,
          followUpAt: dueAt,
        },
      ];
    }
    return [];
  }
  const dueAt = estimateDueAt(clean, now, timeZone);
  return [
    {
      description: truncate(clean, 240),
      kind: hint.kind,
      dueAt,
      followUpAt: dueAt ?? now + 24 * 60 * 60_000,
    },
  ];
}

/** Próxima vez que sean las h:min en esa zona (hoy o mañana). */
function nextLocalTime(
  now: number,
  hour: number,
  minute: number,
  timeZone: string,
): number | undefined {
  try {
    const parts = zonedParts(new Date(now), timeZone);
    let at = zonedTimeToUtc(parts.year, parts.month, parts.day, hour, minute, timeZone);
    if (at <= now) {
      // Avanza un día de calendario local, no 24 h: en DST el día puede
      // durar 23 o 25 horas y "mañana a las 9" debe seguir siendo a las 9.
      const nextDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
      at = zonedTimeToUtc(
        nextDay.getUTCFullYear(),
        nextDay.getUTCMonth() + 1,
        nextDay.getUTCDate(),
        hour,
        minute,
        timeZone,
      );
    }
    return at;
  } catch {
    return undefined;
  }
}

export function estimateDueAt(
  text: string,
  now = Date.now(),
  timeZone?: string,
): number | undefined {
  const relative = RELATIVE_TIME.exec(text);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = (relative[2] ?? '').toLowerCase();
    if (!Number.isFinite(amount) || amount <= 0) return undefined;
    if (unit.startsWith('minuto')) return now + amount * 60_000;
    if (unit.startsWith('hora')) return now + amount * 3_600_000;
    if (unit.startsWith('día') || unit.startsWith('dia')) return now + amount * 86_400_000;
    if (unit.startsWith('semana')) return now + amount * 7 * 86_400_000;
  }

  if (timeZone) {
    const exact = /\ba las? (\d{1,2})(?::(\d{2}))?\s*(?:de la (mañana|tarde|noche))?\b/i.exec(text);
    if (exact) {
      let hour = Number(exact[1]);
      const minute = Number(exact[2] ?? '0');
      const part = (exact[3] ?? '').toLowerCase();
      if ((part === 'tarde' || part === 'noche') && hour < 12) hour += 12;
      if (part === 'mañana' && hour === 12) hour = 0;
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute < 60) {
        const at = nextLocalTime(now, hour, minute, timeZone);
        if (at) return at;
      }
    }
    if (/\bdespués de comer\b/i.test(text)) return nextLocalTime(now, 15, 0, timeZone);
    if (/\bdespués de cenar\b/i.test(text)) return nextLocalTime(now, 21, 30, timeZone);
    if (/\bdespués de desayunar\b/i.test(text)) return nextLocalTime(now, 10, 0, timeZone);
  }
  if (/\ben un rato\b/i.test(text)) return now + 45 * 60_000;
  if (/\bal rato\b|\bal ratito\b|\bahorita\b|\blueguito\b/i.test(text)) {
    return now + 90 * 60_000;
  }
  if (/\bluego\b/i.test(text)) return now + 2 * 3_600_000;
  if (/\bdespués\b/i.test(text)) return now + 3 * 3_600_000;
  if (/\besta (?:noche|nochecita)\b/i.test(text)) return now + 6 * 3_600_000;
  if (/\besta (?:tarde|tardecita)\b/i.test(text)) return now + 4 * 3_600_000;
  if (/\b(?:hoy|más tarde|mas tarde)\b/i.test(text) && !/\bmañana\b/i.test(text)) {
    return now + 3 * 3_600_000;
  }
  if (/\bpasado mañana\b/i.test(text)) return now + 2 * 86_400_000;
  if (/\bmañana\b/i.test(text)) return now + 86_400_000;

  const weekday = new RegExp(`\\b(?:el |este |próximo |proximo )?(${WEEKDAY_PATTERN})\\b`, 'i').exec(text);
  if (weekday) {
    const target = WEEKDAYS[(weekday[1] ?? '').toLowerCase()];
    if (target !== undefined) {
      const date = new Date(now);
      let delta = (target - date.getDay() + 7) % 7;
      if (delta === 0) delta = 7;
      return now + delta * 86_400_000;
    }
  }

  const absolute = new RegExp(`\\b(?:el )?(\\d{1,2}) de (${MONTH_PATTERN})\\b`, 'i').exec(text);
  if (absolute) {
    const day = Number(absolute[1]);
    const month = MONTHS[(absolute[2] ?? '').toLowerCase()];
    if (month && day >= 1 && day <= 31) {
      const date = new Date(now);
      let year = date.getFullYear();
      const candidate = new Date(year, month - 1, day, 12, 0, 0, 0);
      if (candidate.getTime() < now) year += 1;
      return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
    }
  }

  return undefined;
}

function collectMatches(text: string, patterns: RegExp[], limit: number): string[] {
  const values: string[] = [];
  for (const pattern of patterns) {
    const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g');
    for (const match of text.matchAll(global)) {
      const value = truncate((match[1] ?? '').replace(/\s+/g, ' ').trim(), 80);
      if (value.length >= 2 && !values.some((existing) => existing.toLowerCase() === value.toLowerCase())) {
        values.push(value);
      }
      if (values.length >= limit) return values;
    }
  }
  return values;
}

function normalizeText(text: string): string {
  return text
    .replace(/<@!?\d+>/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
