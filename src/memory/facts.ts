import { normalize } from '../util/text.js';

export type FactPredicate =
  | 'name'
  | 'birthday'
  | 'likes'
  | 'dislikes'
  | 'lives_in'
  | 'from'
  | 'age'
  | 'works_at'
  | 'works_as'
  | 'studies'
  | 'pet_name'
  | 'owns'
  | 'favorite'
  | 'note'
  | 'memory';

export interface ExtractedFact {
  predicate: FactPredicate;
  object: string;
  confidence: number;
  expiresAt?: number;
  raw: string;
}

interface Rule {
  predicate: FactPredicate;
  confidence: number;
  patterns: RegExp[];
}

const RULES: Rule[] = [
  {
    predicate: 'name',
    confidence: 0.85,
    patterns: [
      /^\s*me llamo\s+(.{2,60})$/i,
      /^\s*mi nombre es\s+(.{2,60})$/i,
      /^\s*(?:puedes|puede|van a)?\s*llamarme\s+(.{2,40})$/i,
      /^\s*my name is\s+(.{2,60})$/i,
      /^\s*i'?m\s+([A-Z][\w-]{1,30})\s*$/,
    ],
  },
  {
    predicate: 'birthday',
    confidence: 0.85,
    patterns: [
      /^\s*mi cumplea[nñ]os es(?: el)?\s+(.{3,60})$/i,
      /^\s*cumplo a[nñ]os(?: el)?\s+(.{3,60})$/i,
      /^\s*my birthday is(?: on)?\s+(.{3,60})$/i,
    ],
  },
  {
    predicate: 'likes',
    confidence: 0.72,
    patterns: [
      /^\s*me gustan?\s+(.{2,100})$/i,
      /^\s*me encanta(?:n)?\s+(.{2,100})$/i,
      /^\s*i (?:really )?like\s+(.{2,100})$/i,
      /^\s*i love\s+(.{2,100})$/i,
    ],
  },
  {
    predicate: 'dislikes',
    confidence: 0.72,
    patterns: [
      /^\s*no me gustan?\s+(.{2,100})$/i,
      /^\s*odio\s+(.{2,100})$/i,
      /^\s*detesto\s+(.{2,100})$/i,
      /^\s*i (?:really )?(?:hate|don'?t like)\s+(.{2,100})$/i,
    ],
  },
  {
    predicate: 'lives_in',
    confidence: 0.78,
    patterns: [/^\s*vivo en\s+(.{2,80})$/i, /^\s*i live in\s+(.{2,80})$/i],
  },
  {
    predicate: 'from',
    confidence: 0.75,
    patterns: [/^\s*soy de\s+(.{2,80})$/i, /^\s*i'?m from\s+(.{2,80})$/i],
  },
  {
    predicate: 'age',
    confidence: 0.8,
    patterns: [
      /^\s*tengo\s+(\d{1,3})\s+a[nñ]os$/i,
      /^\s*i'?m\s+(\d{1,3})\s*(?:years old)?$/i,
    ],
  },
  {
    predicate: 'works_at',
    confidence: 0.75,
    patterns: [
      /^\s*trabajo en\s+(.{2,80})$/i,
      /^\s*i work at\s+(.{2,80})$/i,
    ],
  },
  {
    predicate: 'works_as',
    confidence: 0.75,
    patterns: [/^\s*trabajo (?:de|como)\s+(.{2,80})$/i, /^\s*i work as\s+(.{2,80})$/i],
  },
  {
    predicate: 'studies',
    confidence: 0.75,
    patterns: [
      /^\s*estudio\s+(.{2,80})$/i,
      /^\s*i study\s+(.{2,80})$/i,
      /^\s*i'?m studying\s+(.{2,80})$/i,
    ],
  },
  {
    predicate: 'pet_name',
    confidence: 0.8,
    patterns: [
      /^\s*mi (?:perro|perra|gato|gata|mascota|conejo|hamster|h[aá]mster) se llama\s+(.{2,40})$/i,
      /^\s*my (?:dog|cat|pet)'?s name is\s+(.{2,40})$/i,
    ],
  },
  {
    predicate: 'owns',
    confidence: 0.7,
    patterns: [/^\s*tengo (?:un|una)\s+(.{2,90})$/i, /^\s*i have (?:a|an)\s+(.{2,90})$/i],
  },
  {
    predicate: 'favorite',
    confidence: 0.75,
    patterns: [
      /^\s*mi (color|juego|pel[ií]cula|serie|comida|equipo|cancion|canci[oó]n|anime|libro) favorit[oa] es\s+(.{2,80})$/i,
      /^\s*my favorite (color|game|movie|show|food|team|song|anime|book) is\s+(.{2,80})$/i,
    ],
  },
];

const TEMPORARY_MARKERS: Array<{ pattern: RegExp; ms: number }> = [
  { pattern: /\b(hoy|ahora|esta noche|this morning|tonight)\b/i, ms: 24 * 60 * 60 * 1_000 },
  { pattern: /\bma[nñ]ana\b/i, ms: 2 * 24 * 60 * 60 * 1_000 },
  { pattern: /\besta semana|this week\b/i, ms: 7 * 24 * 60 * 60 * 1_000 },
  { pattern: /\beste fin de semana|this weekend\b/i, ms: 4 * 24 * 60 * 60 * 1_000 },
];

/** Hipótesis, deseos y condicionales: no son afirmaciones sobre la persona. */
const NON_ASSERTIVE_CLAUSE =
  /^(?:si\b|ojal[aá](?![\p{L}\p{N}_])|quiz[aá]s?(?![\p{L}\p{N}_])|tal\s+vez\b|me\s+gustar[ií]a\b|quisiera\b|so[nñ][eé]\s+que\b|imagin(?:o|emos)\s+que\b|supongamos\s+que\b)/iu;

/** Cita o habla de otra persona: no se guarda como hecho del autor. */
const REPORTED_SPEECH =
  /\b(?:dijo|dice|dicen|cont[oó](?![\p{L}\p{N}_])|cuenta|cuentan|escribi[oó](?![\p{L}\p{N}_])|coment[oó](?![\p{L}\p{N}_]))\s+que\b/iu;

/** Risas o emojis que delatan una broma evidente. */
const JOKE_MARKER = /\b(?:jaja+|jeje+|lol|lmao|xd)\b|[😂🤣😅]/i;

function isNonAssertive(clause: string): boolean {
  return NON_ASSERTIVE_CLAUSE.test(clause) || REPORTED_SPEECH.test(clause);
}

export function extractFacts(text: string, now = Date.now()): ExtractedFact[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length === 0 || clean.length > 1_000) return [];
  if (clean.startsWith('/')) return [];

  const facts: ExtractedFact[] = [];
  const explicit = extractExplicitMemory(clean, now);
  if (explicit) facts.push(explicit);

  // Una pregunta no afirma un hecho sobre el autor.
  const isQuestion = /^[¿\s]*(qui[eé]n|qu[eé]|c[oó]mo|cu[aá]ndo|d[oó]nde|por qu[eé])(?![\p{L}\p{N}_])/iu.test(clean);
  if (!isQuestion) {
    for (const clause of splitClauses(clean)) {
      // Preguntas y bromas se descartan por cláusula: «me llamo Alex, ¿y tú?»
      // sigue guardando el nombre.
      if (/[?¿]/.test(clause) || JOKE_MARKER.test(clause) || isNonAssertive(clause)) continue;
      for (const rule of RULES) {
        for (const pattern of rule.patterns) {
          const match = pattern.exec(clause);
          if (!match) continue;
          const object = cleanObject(match.slice(1).filter(Boolean).join(' '));
          if (!object) continue;
          if (facts.some((fact) => fact.predicate === rule.predicate && normalize(fact.object) === normalize(object))) {
            continue;
          }
          facts.push({
            predicate: rule.predicate,
            object,
            confidence: rule.confidence,
            expiresAt: expiryForTemporary(clause, now),
            raw: match[0].trim(),
          });
        }
      }
    }
  }

  return dedupe(facts);
}

/** Separa "me llamo X y me gusta Y" en clausulas sin romper coordinaciones simples. */
export function splitClauses(text: string): string[] {
  const parts = text
    .split(
      /\s*(?:,|;|\.|\n|\s+(?:y|and)\s+(?=(?:me|mi|mis|tengo|vivo|trabajo|estudio|soy|no\s+me|odio|juego|estoy|prefiero|i|my|i'm|im)\b))\s*/i,
    )
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length > 0 ? parts : [text];
}

function extractExplicitMemory(text: string, now: number): ExtractedFact | null {
  const match =
    /^\s*(?:recuerda|acu[eé]rdate|ten en cuenta|anota)\s+que\s+(.{2,300})$/i.exec(text) ??
    /^\s*(?:remember|keep in mind)\s+that\s+(.{2,300})$/i.exec(text);
  if (!match) return null;
  const object = cleanObject(match[1] ?? '');
  if (!object) return null;
  return {
    predicate: 'note',
    object,
    confidence: 0.95,
    expiresAt: expiryForTemporary(text, now),
    raw: match[0].trim(),
  };
}

function expiryForTemporary(text: string, now: number): number | undefined {
  for (const marker of TEMPORARY_MARKERS) {
    if (marker.pattern.test(text)) return now + marker.ms;
  }
  return undefined;
}

function cleanObject(value: string): string {
  return value
    .replace(/^[\s"'`]+|[\s"'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!;]+$/g, '')
    .trim()
    .slice(0, 200);
}

function dedupe(facts: ExtractedFact[]): ExtractedFact[] {
  const seen = new Set<string>();
  return facts.filter((fact) => {
    const key = `${fact.predicate}|${normalize(fact.object)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const PREDICATE_LABEL: Record<FactPredicate, string> = {
  name: 'se llama',
  birthday: 'cumple años el',
  likes: 'le gusta',
  dislikes: 'no le gusta',
  lives_in: 'vive en',
  from: 'es de',
  age: 'tiene',
  works_at: 'trabaja en',
  works_as: 'trabaja como',
  studies: 'estudia',
  pet_name: 'su mascota se llama',
  owns: 'tiene',
  favorite: 'favorito:',
  note: 'nota',
  memory: 'recuerda que',
};

export function factText(subjectName: string, predicate: FactPredicate, object: string): string {
  return `${subjectName} ${PREDICATE_LABEL[predicate]} ${object}`.replace(/\s+/g, ' ').trim();
}
