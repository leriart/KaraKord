import type { Db } from '../memory/db.js';
import { newId } from '../util/ids.js';
import { tokenize, truncate } from '../util/text.js';

/**
 * Gustos y posturas estables del bot.
 *
 * Una opinión no es una verdad: es una preferencia con confianza, que puede
 * cambiar si alguien da un buen argumento. Hay temas donde el bot no fija
 * postura (política partidista, religión, salud, finanzas, temas legales,
 * identidad o personas concretas): ahí escucha y ofrece información
 * equilibrada. `isSensitiveTopic` y `set` hacen cumplir esa regla.
 */

export interface Opinion {
  id: string;
  guildId: string;
  topic: string;
  stance: string;
  reason?: string;
  confidence: number;
  previousStance?: string;
  changedCount: number;
  createdAt: number;
  updatedAt: number;
}

const MAX_TOPIC = 80;
const MAX_STANCE = 240;
const MAX_REASON = 300;
const DEFAULT_CONFIDENCE = 0.6;
const RESPECT_LINE =
  'Puedes discrepar con respeto y cambiar de opinión si te dan un buen argumento; nunca impongas tu postura ni ridiculices la de otros.';

type Statement = ReturnType<Db['prepare']>;

interface OpinionRow {
  id: string;
  guild_id: string;
  topic: string;
  topic_key: string;
  stance: string;
  reason: string | null;
  confidence: number;
  previous_stance: string | null;
  changed_count: number;
  created_at: number;
  updated_at: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function normalizeForMatch(topic: string): string {
  return topic
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Clave estable de tema: minúsculas, sin acentos ni puntuación, máx. 80. */
export function topicKey(topic: string): string {
  if (typeof topic !== 'string') return '';
  return normalizeForMatch(topic).slice(0, MAX_TOPIC).trim();
}

const SENSITIVE_PATTERNS: RegExp[] = [
  // Política partidista y elecciones.
  /\b(?:politic\w*|partido|partidos|eleccion(?:es)?|electoral|votar|voto|votos|candidat[oa]s?|presidente|presidenta|gobierno)\b/,
  // Religión y creencias.
  /\b(?:religion(?:es)?|religios[oa]s?|iglesia|dios|diosa|catolic\w*|cristian\w*|musulman\w*|judaism\w*|judio|judia|islam|coran|biblia|budis\w*|ateismo|ate[oa]s?)\b/,
  // Etnia y raza.
  /\b(?:raza|razas|racismo|racista|etnia|etnias|etnic[oa]s?|racial|xenofobia|xenofob[oa]s?|inmigra\w*|indigena\w*)\b/,
  // Orientación sexual e identidad de género.
  /\b(?:orientacion sexual|identidad de genero|lgbt\w*|queer|homosexual\w*|lesbiana\w*|bisexual\w*|transexual\w*|transgenero|no binari[oa]|gender identity)\b/,
  // Salud y medicina.
  /\b(?:salud|medic\w*|medicin\w*|enfermedad\w*|diagnostic\w*|medicament\w*|vacun\w*|terapia\w*|sintoma\w*|depresion|ansiedad|cancer|cirugia|embarazo|salud mental)\b/,
  // Finanzas e inversiones.
  /\b(?:finanz\w*|inversi\w*|inversion\w*|criptomoneda\w*|bitcoin|ethereum|trading|bolsa de valores|acciones bursatiles|hipoteca\w*|prestamo\w*|deuda\w*|impuesto\w*)\b/,
  // Temas legales.
  /\b(?:legal|legales|abogad\w*|demanda|demandar|juicio|denuncia\w*|delito\w*|penal|juzgado|legislacion|ley|leyes)\b/,
];

/**
 * ¿Es un tema donde el bot no debe fijar postura? Incluye menciones a
 * personas concretas (`<@id>`), porque opinar de alguien real puede dañar.
 */
export function isSensitiveTopic(topic: string): boolean {
  if (typeof topic !== 'string' || !topic.trim()) return false;
  if (/<@!?\d+>/.test(topic)) return true;
  const clean = normalizeForMatch(topic);
  if (!clean) return false;
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(clean));
}

function mapRow(row: OpinionRow): Opinion {
  return {
    id: row.id,
    guildId: row.guild_id,
    topic: row.topic,
    stance: row.stance,
    ...(row.reason ? { reason: row.reason } : {}),
    confidence: row.confidence,
    ...(row.previous_stance ? { previousStance: row.previous_stance } : {}),
    changedCount: row.changed_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sameStance(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export class OpinionStore {
  /** Prepared statements cacheados: el SQL es fijo, los valores van aparte. */
  private readonly statements = new Map<string, Statement>();

  constructor(private readonly db: Db) {}

  /**
   * Busca en el ámbito indicado y, si no existe, en el global (`''`).
   * Así una opinión global sirve de contexto en cualquier servidor.
   */
  get(topic: string, guildId = ''): Opinion | null {
    const key = topicKey(topic);
    if (!key) return null;
    const exact = this.getExact(key, guildId ?? '');
    if (exact) return exact;
    if (guildId) return this.getExact(key, '');
    return null;
  }

  /**
   * Lista opiniones. Con `guildId` incluye las de ese servidor y las globales,
   * prefiriendo la del servidor cuando el mismo tema existe en ambos ámbitos.
   */
  list(options: { guildId?: string; limit?: number } = {}): Opinion[] {
    const limit = clamp(options.limit ?? 50, 1, 200);
    if (options.guildId === undefined) {
      const rows = this.stmt(
        'SELECT * FROM opinions ORDER BY updated_at DESC, rowid DESC LIMIT ?',
      ).all(limit) as OpinionRow[];
      return rows.map(mapRow);
    }

    const rows = this.stmt(
      "SELECT * FROM opinions WHERE guild_id IN (?, '') ORDER BY updated_at DESC, rowid DESC LIMIT ?",
    ).all(options.guildId, limit * 2) as OpinionRow[];

    const byTopic = new Map<string, OpinionRow>();
    for (const row of rows) {
      const current = byTopic.get(row.topic_key);
      if (!current) {
        byTopic.set(row.topic_key, row);
        continue;
      }
      // El ámbito del servidor gana sobre el global.
      if (current.guild_id === '' && row.guild_id !== '') byTopic.set(row.topic_key, row);
    }
    return [...byTopic.values()]
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, limit)
      .map(mapRow);
  }

  /**
   * Crea o actualiza una opinión por `(guild_id, topic_key)`. Si la postura
   * cambia de verdad conserva la anterior e incrementa `changed_count`.
   * Lanza un error claro si el tema es sensible.
   */
  set(
    input: {
      topic: string;
      stance: string;
      reason?: string;
      confidence?: number;
      guildId?: string;
    },
    now = Date.now(),
  ): { opinion: Opinion; changed: boolean } {
    const rawTopic = (typeof input.topic === 'string' ? input.topic : '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!rawTopic) throw new Error('topic es obligatorio');
    if (isSensitiveTopic(rawTopic)) {
      throw new Error(
        'No fijo opiniones sobre temas sensibles (política, religión, salud, finanzas, temas legales, identidad o personas concretas); en esos temas escucho y doy información equilibrada.',
      );
    }
    const topic = truncate(rawTopic, MAX_TOPIC);
    const key = topicKey(topic);
    if (!key) throw new Error('topic es obligatorio');

    const stance = truncate(
      (typeof input.stance === 'string' ? input.stance : '')
        .replace(/\s+/g, ' ')
        .trim(),
      MAX_STANCE,
    );
    if (!stance) throw new Error('stance es obligatoria');

    const guildId = (input.guildId ?? '').trim();
    const existing = this.getExact(key, guildId);
    const reason =
      input.reason === undefined
        ? existing?.reason
        : truncate(
            input.reason.replace(/\s+/g, ' ').trim(),
            MAX_REASON,
          ) || undefined;

    const changed = existing ? !sameStance(existing.stance, stance) : false;
    const confidence = clamp(
      input.confidence ?? existing?.confidence ?? DEFAULT_CONFIDENCE,
      0,
      1,
    );

    const opinion: Opinion = {
      id: existing?.id ?? newId('opinion'),
      guildId,
      topic,
      stance,
      ...(reason ? { reason } : {}),
      confidence,
      ...(changed && existing?.stance
        ? { previousStance: existing.stance }
        : existing?.previousStance
          ? { previousStance: existing.previousStance }
          : {}),
      changedCount: existing ? existing.changedCount + (changed ? 1 : 0) : 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.stmt(
      `INSERT INTO opinions(
         id, guild_id, topic, topic_key, stance, reason, confidence,
         previous_stance, changed_count, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(guild_id, topic_key) DO UPDATE SET
         topic = excluded.topic,
         stance = excluded.stance,
         reason = excluded.reason,
         confidence = excluded.confidence,
         previous_stance = excluded.previous_stance,
         changed_count = excluded.changed_count,
         updated_at = excluded.updated_at`,
    ).run(
      opinion.id,
      opinion.guildId,
      opinion.topic,
      key,
      opinion.stance,
      opinion.reason ?? null,
      opinion.confidence,
      opinion.previousStance ?? null,
      opinion.changedCount,
      opinion.createdAt,
      opinion.updatedAt,
    );

    return { opinion, changed };
  }

  remove(id: string): boolean {
    const clean = typeof id === 'string' ? id.trim() : '';
    if (!clean) return false;
    return this.stmt('DELETE FROM opinions WHERE id = ?').run(clean).changes > 0;
  }

  /** Opiniones cuyo tema aparece en el texto, de más a menos relevante. */
  relevant(text: string, guildId = '', limit = 4): Opinion[] {
    if (typeof text !== 'string' || !text.trim()) return [];
    const max = clamp(limit, 1, 50);
    const normalized = normalizeForMatch(text);
    const textTokens = new Set(tokenize(text));
    if (!normalized || textTokens.size === 0) return [];

    const candidates = this.list({ guildId, limit: 200 });
    const scored: Array<{ opinion: Opinion; score: number }> = [];
    for (const opinion of candidates) {
      const key = topicKey(opinion.topic);
      if (!key) continue;
      const words = tokenize(key);
      if (words.length === 0) continue;
      const matched = words.filter((word) => textTokens.has(word)).length;
      const threshold = Math.max(1, Math.ceil(words.length * 0.5));
      const literal = normalized.includes(key);
      if (!literal && matched < threshold) continue;
      scored.push({ opinion, score: literal ? words.length + 1 : matched });
    }

    return scored
      .sort((a, b) => b.score - a.score || b.opinion.confidence - a.opinion.confidence)
      .slice(0, max)
      .map((entry) => entry.opinion);
  }

  /**
   * Bloque corto para el prompt, o '' si no hay opiniones relevantes. Incluye
   * siempre la regla de respeto y cambio de opinión.
   */
  describe(text: string, guildId = '', limit = 4): string {
    const opinions = this.relevant(text, guildId, limit);
    if (opinions.length === 0) return '';
    const lines = opinions.map((opinion) => {
      const reason = opinion.reason
        ? ` (${truncate(opinion.reason.replace(/\s+/g, ' ').trim(), 120)})`
        : '';
      return `- ${truncate(opinion.topic, 60)}: ${truncate(opinion.stance, 180)}${reason}`;
    });
    lines.push(RESPECT_LINE);
    return lines.join('\n');
  }

  private getExact(key: string, guildId: string): Opinion | null {
    const row = this.stmt(
      'SELECT * FROM opinions WHERE guild_id = ? AND topic_key = ?',
    ).get(guildId, key) as OpinionRow | undefined;
    return row ? mapRow(row) : null;
  }

  private stmt(sql: string): Statement {
    const cached = this.statements.get(sql);
    if (cached) return cached;
    const prepared = this.db.prepare(sql);
    this.statements.set(sql, prepared);
    return prepared;
  }
}
