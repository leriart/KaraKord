import type { Db } from '../memory/db.js';
import { splitClauses } from '../memory/facts.js';
import { newId } from '../util/ids.js';
import { truncate } from '../util/text.js';
import { isSensitiveTopic, topicKey } from './opinions.js';

/**
 * Memoria de lo que el bot ha dicho de sí mismo.
 *
 * Sirve para no contradecirse: si dijo que le gustaba algo, que lo haría o que
 * era de cierta forma, eso vuelve al prompt cuando viene al caso. No es una
 * biografía: solo se guardan afirmaciones cortas y se descartan los temas
 * sensibles y cualquier experiencia humana que el bot no puede tener.
 *
 * PRIVACIDAD: cada fila pertenece a un único `scope` (servidor o `dm:<userId>`)
 * y las consultas nunca cruzan ámbitos.
 */

export type SelfStatementKind = 'preference' | 'dislike' | 'promise' | 'plan' | 'trait';

export interface SelfStatement {
  id: string;
  scope: string;
  kind: SelfStatementKind;
  topic: string;
  text: string;
  sourceMessageId?: string;
  createdAt: number;
  expiresAt?: number;
}

export interface ExtractedSelfStatement {
  kind: SelfStatementKind;
  topic: string;
  text: string;
  ttlMs?: number;
}

const MAX_TOPIC = 60;
const MAX_TEXT = 200;
const MAX_PER_MESSAGE = 4;
const MAX_PER_SCOPE = 200;
const MAX_DESCRIBE = 500;
const DAY_MS = 86_400_000;
const PROMISE_TTL_MS = 7 * DAY_MS;
const PLAN_TTL_MS = 3 * DAY_MS;

const DESCRIBE_HEADER = '[Lo que tú misma dijiste antes]';
const DESCRIBE_FOOTER =
  'Sé coherente con esto. Si cambiaste de idea, dilo con naturalidad en vez de contradecirte sin más.';

const KIND_LABEL: Record<SelfStatementKind, string> = {
  preference: 'Gusto',
  dislike: 'No me gusta',
  promise: 'Promesa pendiente',
  plan: 'Plan',
  trait: 'Rasgo',
};

type Statement = ReturnType<Db['prepare']>;

interface SelfStatementRow {
  id: string;
  scope: string;
  kind: string;
  topic_key: string;
  text: string;
  source_message_id: string | null;
  created_at: number;
  expires_at: number | null;
}

interface Rule {
  pattern: RegExp;
  ttlMs?: number;
}

/**
 * Clave de ámbito: el servidor, o `dm:<userId>` para un mensaje directo.
 * Devuelve '' cuando no hay forma de aislar el contenido.
 */
export function selfScope(input: {
  guildId?: string;
  isDm?: boolean;
  userId?: string;
}): string {
  const guildId = typeof input.guildId === 'string' ? input.guildId.trim() : '';
  if (guildId) return guildId;
  if (input.isDm === true) {
    const userId = typeof input.userId === 'string' ? input.userId.trim() : '';
    if (userId) return `dm:${userId}`;
  }
  return '';
}

/** Quita menciones, canales, enlaces, emojis de servidor e IDs largos. */
function cleanText(value: string): string {
  return value
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<@!?\d+>/g, ' ')
    .replace(/<@&\d+>/g, ' ')
    .replace(/<#\d+>/g, ' ')
    .replace(/<a?:[A-Za-z0-9_]+:\d+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b\d{17,20}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTopic(value: string): string {
  const topic = value
    .replace(/<a?:[A-Za-z0-9_]+:\d+>/g, ' ')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
    .replace(/^[\s"'`«»“”]+|[\s"'`«»“”]+$/g, '')
    .replace(/^(?:el|la|los|las|un|una|unos|unas)\s+/iu, '')
    .replace(/[.!?…,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!topic) return '';
  return topic.slice(0, MAX_TOPIC).replace(/[.!?…,;:]+$/g, '').trim();
}

function hasEnoughLetters(topic: string): boolean {
  return (topic.match(/\p{L}/gu) ?? []).length >= 2;
}

const NON_ASSERTIVE =
  /^(?:si\s|ojal[aá](?![\p{L}\p{N}_])|quiz[aá]s?(?![\p{L}\p{N}_])|tal\s+vez\b|me\s+gustar[ií]a\b|quisiera\b|so[nñ][eé]\s+que\b|imagin\w*\s+que\b|supongamos\s+que\b|podr[ií]a\b|ser[ií]a\b)/iu;

const REPORTED_SPEECH =
  /\b(?:dijiste|dijo|dice|dicen|contaste|cont[oó](?![\p{L}\p{N}_])|cuenta|cuentan|escribiste|escribi[oó](?![\p{L}\p{N}_])|coment[oó](?![\p{L}\p{N}_])|comentaste)\s+que\b|\bme\s+(?:dijo|dijeron|cont[oó](?![\p{L}\p{N}_])|contaron)\b|\bseg[uú]n\b/iu;

const ABOUT_OTHER = /\b(?:te\s+(?:gusta|gustan|encanta|encantan|aburre|aburren)|eres|t[uú]\s+eres|vos\s+eres)\b/i;

/**
 * Experiencias humanas físicas que un bot no tiene. Si aparecen, la frase no
 * se guarda: no queremos reforzar una vida inventada.
 */
const HUMAN_EXPERIENCE: RegExp[] = [
  /\b(?:comer|com[íi]|desayun[ée]|desayunar|almorc[ée]|almorzar|cen[ée]|cenar|merend[ée]|merendar|hambre|sed|beb(?:er|[íi]))(?![\p{L}\p{N}_])/iu,
  /\b(?:dorm(?:ir|[íi]|ido)|duermo|acost\w*|cama|siesta|levant(?:arme|[ée])|despert\w*)(?![\p{L}\p{N}_])/iu,
  /\b(?:m[eé]dic\w*|doctor\w*|hospital|enfermer\w*|cl[ií]nic\w*|dentista)(?![\p{L}\p{N}_])/iu,
  /\b(?:familia|mam[aá]|pap[aá]|madre|padre|herman\w*|hij[oa]s?|abuel\w*|t[ií][oa]s?|prim[oa]s?|espos[ao]|marido|pareja|novi[oa])(?![\p{L}\p{N}_])/iu,
  /\b(?:mi\s+trabajo|trabajo\s+(?:en|de|como)|oficina|presencial|jefe|compañer[oa]s\s+de\s+trabajo)(?![\p{L}\p{N}_])/iu,
  /\b(?:tengo\s+\d{1,3}\s+a[nñ]os|cumplo\s+\d{1,3}|mi\s+edad|nac[íi])(?![\p{L}\p{N}_])/iu,
  /\bsoy\s+(?:muy\s+)?(?:alt[oa]|baj[oa]|gord[oa]|delgad[oa]|rubi[oa]|pelirroj[oa]|calv[oa])(?![\p{L}\p{N}_])/iu,
  /\b(?:cuerpo|manos?|pies?|ojos?|pelo|cabello|piel|brazos?|piernas?|cara|dientes?|espalda)(?![\p{L}\p{N}_])/iu,
];

const PREFERENCE_RULES: Rule[] = [
  {
    pattern:
      /^(?:me|nos)\s+gusta(?:n)?\s+(?:mucho\s+|bastante\s+|un\s+mont[oó]n\s+)?(.{2,200})$/i,
  },
  {
    pattern:
      /^(?:me|nos)\s+encanta(?:n)?\s+(?:mucho\s+|bastante\s+|un\s+mont[oó]n\s+)?(.{2,200})$/i,
  },
  { pattern: /^(?:me|nos)\s+fascina(?:n)?\s+(.{2,200})$/i },
  { pattern: /^prefiero\s+(.{2,200})$/i },
  { pattern: /^mi\s+(?:[\p{L}]+\s+){0,3}favorit[oa]\s+es\s+(.{2,200})$/iu },
  {
    pattern:
      /^soy\s+(?:muy\s+)?fan\s+(?:de|del|de\s+la|de\s+los|de\s+las)\s+(.{2,200})$/i,
  },
  { pattern: /^i\s+(?:really\s+)?(?:love|like)\s+(.{2,200})$/i },
];

const DISLIKE_RULES: Rule[] = [
  { pattern: /^no\s+me\s+gusta(?:n)?\s+(?:nada\s+)?(.{2,200})$/i },
  { pattern: /^(?:odio|detesto)\s+(.{2,200})$/i },
  { pattern: /^no\s+soporto\s+(.{2,200})$/i },
  { pattern: /^me\s+aburre(?:n)?\s+(.{2,200})$/i },
  { pattern: /^i\s+(?:really\s+)?(?:hate|don'?t\s+like)\s+(.{2,200})$/i },
];

const PROMISE_RULES: Rule[] = [
  { pattern: /^te\s+prometo(?:\s+que)?\s+(.{2,180})$/i, ttlMs: PROMISE_TTL_MS },
  {
    pattern:
      /^(?:luego|ma[nñ]ana|al\s+rato|despu[eé]s|m[aá]s\s+tarde|esta\s+noche)\s+te\s+(?:digo|cuento|paso|aviso|mando|escribo|busco)\b(?:\s+(.+))?$/i,
    ttlMs: PROMISE_TTL_MS,
  },
  {
    pattern:
      /^te\s+(?:digo|cuento|paso|mando|escribo|busco)\s+(?:luego|ma[nñ]ana|al\s+rato|despu[eé]s|m[aá]s\s+tarde)\b(?:\s+(.+))?$/i,
    ttlMs: PROMISE_TTL_MS,
  },
  {
    pattern: /^te\s+aviso\b(?:\s+(?:de|cuando|si|que))?\s*(.*)$/i,
    ttlMs: PROMISE_TTL_MS,
  },
  { pattern: /^te\s+debo\s+(.{2,120})$/i, ttlMs: PROMISE_TTL_MS },
];

const PLAN_RULES: Rule[] = [
  { pattern: /^voy\s+a\s+(.{2,140})$/i, ttlMs: PLAN_TTL_MS },
  { pattern: /^pienso\s+(?!que\b)(.{2,140})$/i, ttlMs: PLAN_TTL_MS },
  { pattern: /^tengo\s+ganas\s+de\s+(.{2,140})$/i, ttlMs: PLAN_TTL_MS },
];

const TRAIT_RULES: Rule[] = [
  { pattern: /^no\s+soy\s+de\s+(.{2,80})$/i },
  { pattern: /^soy\s+(?:muy\s+|bastante\s+|algo\s+|un\s+poco\s+)?(.{2,80})$/i },
  { pattern: /^(?:siempre|nunca)\s+hago\s+(.{2,80})$/i },
];

function matchTopic(clause: string, rules: Rule[]): { topic: string; ttlMs?: number } | null {
  for (const rule of rules) {
    const match = rule.pattern.exec(clause);
    if (!match) continue;
    const rawTopic = match[1]?.trim() || clause;
    const topic = cleanTopic(rawTopic);
    if (!topic || !hasEnoughLetters(topic)) continue;
    return rule.ttlMs === undefined ? { topic } : { topic, ttlMs: rule.ttlMs };
  }
  return null;
}

function isNonAssertive(clause: string): boolean {
  return NON_ASSERTIVE.test(clause) || REPORTED_SPEECH.test(clause);
}

function mentionsHumanExperience(clause: string): boolean {
  return HUMAN_EXPERIENCE.some((pattern) => pattern.test(clause));
}

function classifyClause(clause: string): ExtractedSelfStatement | null {
  const text = truncate(clause.replace(/\s+/g, ' ').trim(), MAX_TEXT);
  if (!text) return null;

  const candidates: Array<{ kind: SelfStatementKind; rules: Rule[] }> = [
    { kind: 'promise', rules: PROMISE_RULES },
    { kind: 'plan', rules: PLAN_RULES },
    { kind: 'preference', rules: PREFERENCE_RULES },
    { kind: 'dislike', rules: DISLIKE_RULES },
    { kind: 'trait', rules: TRAIT_RULES },
  ];

  for (const candidate of candidates) {
    const matched = matchTopic(clause, candidate.rules);
    if (!matched) continue;
    // Un rasgo positivo no es «soy de un sitio»: eso es origen, no carácter.
    if (candidate.kind === 'trait' && /^de\b/i.test(matched.topic)) continue;
    if (isSensitiveTopic(matched.topic)) return null;
    if (mentionsHumanExperience(clause)) return null;
    return {
      kind: candidate.kind,
      topic: matched.topic,
      text,
      ...(matched.ttlMs === undefined ? {} : { ttlMs: matched.ttlMs }),
    };
  }
  return null;
}

/**
 * Extrae afirmaciones sobre el propio bot. Función pura.
 *
 * Descarta preguntas, condicionales, citas de otras personas, frases sobre el
 * interlocutor, temas sensibles y experiencias humanas que el bot no tiene.
 */
export function extractSelfStatements(text: string): ExtractedSelfStatement[] {
  if (typeof text !== 'string') return [];
  const clean = cleanText(text);
  if (!clean || clean.length > 1_000 || clean.startsWith('/')) return [];

  const results: ExtractedSelfStatement[] = [];
  const seen = new Set<string>();
  for (const clause of splitClauses(clean)) {
    if (!clause || /[?¿]/.test(clause)) continue;
    if (isNonAssertive(clause) || ABOUT_OTHER.test(clause)) continue;
    const statement = classifyClause(clause);
    if (!statement) continue;
    const key = `${statement.kind}|${topicKey(statement.topic)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(statement);
    if (results.length >= MAX_PER_MESSAGE) break;
  }
  return results;
}

function mapRow(row: SelfStatementRow): SelfStatement {
  return {
    id: row.id,
    scope: row.scope,
    kind: row.kind as SelfStatementKind,
    topic: row.topic_key,
    text: row.text,
    ...(row.source_message_id ? { sourceMessageId: row.source_message_id } : {}),
    createdAt: row.created_at,
    ...(row.expires_at !== null ? { expiresAt: row.expires_at } : {}),
  };
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export class SelfMemory {
  /** Prepared statements cacheados: el SQL es fijo, los valores van aparte. */
  private readonly statements = new Map<string, Statement>();

  constructor(private readonly db: Db) {}

  /**
   * Extrae y guarda lo que el bot dijo de sí mismo. Upsert por
   * `(scope, kind, topic_key)`: repetir la misma idea actualiza texto y fecha.
   * Un gusto y un disgusto sobre el mismo tema no conviven: gana el último.
   */
  record(
    input: { scope: string; text: string; sourceMessageId?: string },
    now = Date.now(),
  ): SelfStatement[] {
    const scope = typeof input.scope === 'string' ? input.scope.trim() : '';
    const text = typeof input.text === 'string' ? input.text : '';
    if (!scope || !text.trim()) return [];

    const extracted = extractSelfStatements(text);
    if (extracted.length === 0) return [];

    return this.db.transaction(() => {
      const saved: SelfStatement[] = [];
      for (const item of extracted) {
        const topicKeyValue = topicKey(item.topic);
        if (!topicKeyValue) continue;

        // Gusto y disgusto del mismo tema son mutuamente excluyentes.
        if (item.kind === 'preference') {
          this.stmt(
            "DELETE FROM self_statements WHERE scope = ? AND kind = 'dislike' AND topic_key = ?",
          ).run(scope, topicKeyValue);
        } else if (item.kind === 'dislike') {
          this.stmt(
            "DELETE FROM self_statements WHERE scope = ? AND kind = 'preference' AND topic_key = ?",
          ).run(scope, topicKeyValue);
        }

        const expiresAt = item.ttlMs === undefined ? null : now + item.ttlMs;
        this.stmt(
          `INSERT INTO self_statements(
             id, scope, kind, topic_key, text, source_message_id, created_at, expires_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope, kind, topic_key) DO UPDATE SET
             text = excluded.text,
             source_message_id = excluded.source_message_id,
             created_at = excluded.created_at,
             expires_at = excluded.expires_at`,
        ).run(
          newId('self'),
          scope,
          item.kind,
          topicKeyValue,
          item.text,
          input.sourceMessageId ?? null,
          now,
          expiresAt,
        );

        const row = this.stmt(
          `SELECT * FROM self_statements
           WHERE scope = ? AND kind = ? AND topic_key = ?`,
        ).get(scope, item.kind, topicKeyValue) as SelfStatementRow | undefined;
        if (row) saved.push(mapRow(row));
      }
      return saved;
    });
  }

  /** Afirmaciones vigentes de un único ámbito, de la más reciente a la más vieja. */
  list(scope: string, options: { limit?: number } = {}, now = Date.now()): SelfStatement[] {
    const cleanScope = typeof scope === 'string' ? scope.trim() : '';
    if (!cleanScope) return [];
    const limit = clamp(options.limit ?? 50, 1, MAX_PER_SCOPE);
    const rows = this.stmt(
      `SELECT * FROM self_statements
       WHERE scope = ? AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ).all(cleanScope, now, limit) as SelfStatementRow[];
    return rows.map(mapRow);
  }

  /**
   * Afirmaciones cuyo tema comparte palabras significativas con `text`, más
   * las promesas vigentes más recientes. Nunca sale de `scope`.
   */
  relevant(scope: string, text: string, limit = 4, now = Date.now()): SelfStatement[] {
    const max = clamp(limit, 1, 50);
    const candidates = this.list(scope, { limit: MAX_PER_SCOPE }, now);
    if (candidates.length === 0) return [];

    const cleanTextValue = typeof text === 'string' ? text : '';
    const words = new Set(
      cleanTextValue
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .split(/[^a-z0-9ñ]+/u)
        .filter((word) => word.length >= 3),
    );

    const scored: Array<{ statement: SelfStatement; score: number }> = [];
    if (words.size > 0) {
      for (const statement of candidates) {
        const topicWords = statement.topic
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .split(/[^a-z0-9ñ]+/u)
          .filter((word) => word.length >= 3);
        const matched = topicWords.filter((word) => words.has(word)).length;
        if (matched === 0) continue;
        const literal = statement.topic.length >= 3 && cleanTextValue.toLowerCase().includes(statement.topic.toLowerCase());
        scored.push({ statement, score: matched + (literal ? 2 : 0) });
      }
    } else {
      for (const statement of candidates) {
        if (statement.kind === 'promise') scored.push({ statement, score: 0 });
      }
    }

    scored.sort(
      (a, b) => b.score - a.score || b.statement.createdAt - a.statement.createdAt,
    );

    const result: SelfStatement[] = [];
    const seen = new Set<string>();
    for (const entry of scored) {
      if (result.length >= max) break;
      if (seen.has(entry.statement.id)) continue;
      seen.add(entry.statement.id);
      result.push(entry.statement);
    }

    // Una promesa pendiente es relevante aunque no comparta palabras.
    const promises = candidates
      .filter((statement) => statement.kind === 'promise')
      .sort((a, b) => b.createdAt - a.createdAt);
    for (const promise of promises) {
      if (result.length >= max) break;
      if (seen.has(promise.id)) continue;
      seen.add(promise.id);
      result.push(promise);
    }

    return result;
  }

  /** Bloque breve para el prompt, o '' si no hay nada vigente que recordar. */
  describe(scope: string, text: string, limit = 4, now = Date.now()): string {
    const statements = this.relevant(scope, text, limit, now);
    if (statements.length === 0) return '';

    const room = MAX_DESCRIBE - DESCRIBE_HEADER.length - DESCRIBE_FOOTER.length - 2;
    const prefixes = statements.map((statement) => `- ${KIND_LABEL[statement.kind]}: `);
    const prefixTotal = prefixes.reduce((sum, prefix) => sum + prefix.length, 0);
    const perText = Math.max(
      16,
      Math.floor((room - prefixTotal - (statements.length - 1)) / statements.length),
    );
    const lines = statements.map(
      (statement, index) => `${prefixes[index]}${truncate(statement.text, perText)}`,
    );
    let body = lines.join('\n');
    if (body.length > room) body = truncate(body, room);
    const output = `${DESCRIBE_HEADER}\n${body}\n${DESCRIBE_FOOTER}`;
    return output.length <= MAX_DESCRIBE ? output : output.slice(0, MAX_DESCRIBE);
  }

  /** Borra todo lo que el bot dijo de sí mismo en un ámbito. Devuelve cuántas. */
  forgetScope(scope: string): number {
    const cleanScope = typeof scope === 'string' ? scope.trim() : '';
    if (!cleanScope) return 0;
    return this.stmt('DELETE FROM self_statements WHERE scope = ?').run(cleanScope).changes;
  }

  /**
   * Borra las afirmaciones caducadas y deja como máximo 200 por ámbito,
   * descartando las más antiguas. Devuelve cuántas filas quitó.
   */
  prune(now = Date.now()): number {
    return this.db.transaction(() => {
      let removed = this.stmt(
        'DELETE FROM self_statements WHERE expires_at IS NOT NULL AND expires_at <= ?',
      ).run(now).changes;

      const scopes = this.stmt('SELECT DISTINCT scope FROM self_statements').all() as Array<{
        scope: string;
      }>;
      for (const { scope } of scopes) {
        const row = this.stmt(
          'SELECT COUNT(*) AS count FROM self_statements WHERE scope = ?',
        ).get(scope) as { count: number };
        const excess = row.count - MAX_PER_SCOPE;
        if (excess <= 0) continue;
        removed += this.stmt(
          `DELETE FROM self_statements WHERE id IN (
             SELECT id FROM self_statements
             WHERE scope = ?
             ORDER BY created_at ASC, rowid ASC LIMIT ?
           )`,
        ).run(scope, excess).changes;
      }
      return removed;
    });
  }

  private stmt(sql: string): Statement {
    const cached = this.statements.get(sql);
    if (cached) return cached;
    const prepared = this.db.prepare(sql);
    this.statements.set(sql, prepared);
    return prepared;
  }
}
