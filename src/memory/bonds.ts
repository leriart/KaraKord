import type { Db } from './db.js';
import { newId } from '../util/ids.js';
import { truncate } from '../util/text.js';

/**
 * Vínculos sociales persistentes: bromas internas, apodos, momentos
 * compartidos, rituales y fechas. La tabla vive en la migración v16.
 *
 * Esta capa solo persiste y recupera: el consentimiento se consulta antes de
 * escribir y cualquier vínculo queda aislado por servidor. Un vínculo de MD
 * (`guildId = ''`) solo se entrega cuando se consulta el mismo ámbito y la
 * misma persona.
 */

export type BondKind = 'inside_joke' | 'nickname' | 'shared_moment' | 'ritual' | 'date';

export const BOND_KINDS: readonly BondKind[] = [
  'inside_joke',
  'nickname',
  'shared_moment',
  'ritual',
  'date',
];

export interface Bond {
  id: string;
  guildId: string;
  userId?: string;
  kind: BondKind;
  title: string;
  detail?: string;
  participants: string[];
  channelId?: string;
  sourceMessageId?: string;
  strength: number;
  uses: number;
  lastUsedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface BondInput {
  guildId?: string;
  userId?: string;
  kind: BondKind;
  title: string;
  detail?: string;
  participants?: string[];
  channelId?: string;
  sourceMessageId?: string;
  strength?: number;
}

export interface BondConsent {
  canRemember(userId: string, guildId?: string): boolean;
}

export interface BondListOptions {
  guildId?: string;
  userId?: string;
  kind?: BondKind;
  limit?: number;
}

export interface BondRelevantOptions {
  guildId?: string;
  userId?: string;
  text?: string;
  limit?: number;
}

interface BondRow {
  id: string;
  guild_id: string;
  user_id: string | null;
  kind: string;
  title: string;
  detail: string | null;
  participants: string | null;
  channel_id: string | null;
  source_message_id: string | null;
  strength: number;
  uses: number;
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
}

export const BOND_KIND_LABEL: Record<BondKind, string> = {
  inside_joke: 'Broma interna',
  nickname: 'Apodo',
  shared_moment: 'Momento compartido',
  ritual: 'Ritual',
  date: 'Fecha',
};

const MAX_TITLE = 120;
const MAX_DETAIL = 400;
const MAX_PARTICIPANTS = 12;
const REPEAT_WINDOW_MS = 6 * 60 * 60_000;
const DEFAULT_RELEVANT_LIMIT = 3;

const STOPWORDS = new Set([
  'que',
  'con',
  'por',
  'para',
  'los',
  'las',
  'una',
  'uno',
  'del',
  'esta',
  'este',
  'como',
  'más',
  'mas',
  'pero',
  'sus',
  'sin',
  'sobre',
  'entre',
  'cuando',
  'donde',
  'porque',
  'todo',
  'toda',
  'muy',
]);

export class BondMemory {
  constructor(
    private readonly db: Db,
    private readonly consent?: BondConsent,
  ) {}

  add(input: BondInput, now = Date.now()): Bond | null {
    const kind = BOND_KINDS.includes(input.kind) ? input.kind : null;
    if (!kind) return null;

    const title = cleanText(stripMassMentions(input.title), MAX_TITLE);
    if (!title) return null;

    const guildId = cleanText(input.guildId) ?? '';
    const userId = cleanText(input.userId);
    const participants = normalizeParticipants(input.participants);
    const detail = cleanText(stripMassMentions(input.detail), MAX_DETAIL);

    // Consentimiento: sin permiso de la persona o de cualquiera de los
    // participantes, el vínculo no se guarda.
    if (this.consent) {
      const people = new Set<string>();
      if (userId) people.add(userId);
      for (const participant of participants) people.add(participant);
      for (const person of people) {
        if (!this.consent.canRemember(person, guildId)) return null;
      }
    }

    const strength = clampUnit(input.strength, 0.5);
    const scopeUser = userId ?? '';
    const existing = this.findDuplicate(guildId, scopeUser, kind, title);

    if (existing) {
      const mergedParticipants = normalizeParticipants([
        ...parseParticipants(existing.participants),
        ...participants,
      ]);
      const mergedStrength = clampUnit(Math.max(existing.strength, strength), existing.strength);
      this.db
        .prepare(
          `UPDATE bond_memories
           SET detail = ?, participants = ?, channel_id = ?, source_message_id = ?,
               strength = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          detail ?? existing.detail,
          JSON.stringify(mergedParticipants),
          cleanText(input.channelId) ?? existing.channel_id,
          cleanText(input.sourceMessageId) ?? existing.source_message_id,
          mergedStrength,
          now,
          existing.id,
        );
      return this.get(existing.id);
    }

    const bond: Bond = {
      id: newId('bond'),
      guildId,
      userId,
      kind,
      title,
      detail,
      participants,
      channelId: cleanText(input.channelId),
      sourceMessageId: cleanText(input.sourceMessageId),
      strength,
      uses: 0,
      createdAt: now,
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO bond_memories(
           id, guild_id, user_id, kind, title, detail, participants, channel_id,
           source_message_id, strength, uses, last_used_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        bond.id,
        bond.guildId,
        bond.userId ?? null,
        bond.kind,
        bond.title,
        bond.detail ?? null,
        JSON.stringify(bond.participants),
        bond.channelId ?? null,
        bond.sourceMessageId ?? null,
        bond.strength,
        bond.uses,
        bond.lastUsedAt ?? null,
        bond.createdAt,
        bond.updatedAt,
      );

    return bond;
  }

  get(id: string): Bond | null {
    const clean = cleanText(id);
    if (!clean) return null;
    const row = this.db
      .prepare('SELECT * FROM bond_memories WHERE id = ?')
      .get(clean) as BondRow | undefined;
    return row ? mapBond(row) : null;
  }

  /**
   * Lista con filtros explícitos. Un vínculo de servidor no se devuelve al
   * consultar otro servidor. Los vínculos de MD solo salen con `guildId: ''`
   * y el mismo `userId`.
   */
  list(options: BondListOptions = {}): Bond[] {
    const limit = clampLimit(options.limit, 50, 200);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.guildId !== undefined) {
      conditions.push('guild_id = ?');
      params.push(options.guildId);
    }
    if (options.kind) {
      conditions.push('kind = ?');
      params.push(options.kind);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM bond_memories ${where}
         ORDER BY strength DESC, updated_at DESC
         LIMIT ?`,
      )
      .all(...params, options.userId ? 500 : limit) as BondRow[];

    let bonds = rows.map(mapBond);
    if (options.guildId === '') {
      // Lo privado solo se lista para la misma persona; sin ella, nada.
      bonds = options.userId ? bonds.filter((bond) => involves(bond, options.userId as string)) : [];
    } else if (options.userId) {
      bonds = bonds.filter((bond) => involves(bond, options.userId as string));
    }
    // Sin ámbito explícito no se exponen vínculos privados.
    if (options.guildId === undefined) bonds = bonds.filter((bond) => bond.guildId !== '');
    return bonds.slice(0, limit);
  }

  /**
   * Vínculos útiles para el contexto actual. Prioriza los de la persona y los
   * que comparten palabras con `text`, y evita repetir lo usado hace menos de
   * seis horas.
   */
  relevant(options: BondRelevantOptions, now = Date.now()): Bond[] {
    const scope = options.guildId ?? '';
    const userId = cleanText(options.userId);
    const limit = clampLimit(options.limit, DEFAULT_RELEVANT_LIMIT, 12);
    const words = tokenize(options.text);
    const cutoff = now - REPEAT_WINDOW_MS;

    const rows = this.db
      .prepare(
        `SELECT * FROM bond_memories
         WHERE guild_id = ?
         ORDER BY strength DESC, updated_at DESC
         LIMIT 300`,
      )
      .all(scope) as BondRow[];

    const scored: Array<{ bond: Bond; userMatch: boolean; overlap: number; recency: number }> = [];
    for (const row of rows) {
      const bond = mapBond(row);
      if (bond.lastUsedAt !== undefined && bond.lastUsedAt > cutoff) continue;

      const userMatch = userId ? involves(bond, userId) : false;
      // Un vínculo privado nunca sale sin la misma persona.
      if (scope === '' && !userMatch) continue;

      const overlap = words.length
        ? countOverlap(words, tokenize(`${bond.title} ${bond.detail ?? ''}`))
        : 0;
      if (!userMatch && overlap === 0) continue;

      scored.push({
        bond,
        userMatch,
        overlap,
        recency: bond.lastUsedAt ?? bond.updatedAt,
      });
    }

    scored.sort(
      (a, b) =>
        Number(b.userMatch) - Number(a.userMatch) ||
        b.overlap - a.overlap ||
        b.bond.strength - a.bond.strength ||
        b.recency - a.recency,
    );

    return scored.slice(0, limit).map((entry) => entry.bond);
  }

  /** Se usó en una conversación: cuenta el uso, sube un poco y marca la fecha. */
  touch(id: string, now = Date.now()): void {
    const clean = cleanText(id);
    if (!clean) return;
    this.db
      .prepare(
        `UPDATE bond_memories
         SET uses = uses + 1,
             last_used_at = ?,
             strength = min(1.0, strength + 0.05),
             updated_at = ?
         WHERE id = ?`,
      )
      .run(now, now, clean);
  }

  remove(id: string): boolean {
    const clean = cleanText(id);
    if (!clean) return false;
    return this.db.prepare('DELETE FROM bond_memories WHERE id = ?').run(clean).changes > 0;
  }

  /**
   * Borra los vínculos de una persona y la quita de `participants` del resto.
   * Devuelve cuántos vínculos se eliminaron.
   */
  purgeUser(userId: string, guildId?: string): number {
    const clean = cleanText(userId);
    if (!clean) return 0;
    return this.db.transaction(() => {
      const scopeSql = guildId !== undefined ? ' AND guild_id = ?' : '';
      const scopeParams = guildId !== undefined ? [guildId] : [];

      const rows = this.db
        .prepare(`SELECT id, participants FROM bond_memories WHERE 1 = 1${scopeSql}`)
        .all(...scopeParams) as Array<{ id: string; participants: string | null }>;
      const update = this.db.prepare(
        'UPDATE bond_memories SET participants = ?, updated_at = ? WHERE id = ?',
      );
      const now = Date.now();
      for (const row of rows) {
        const participants = parseParticipants(row.participants);
        if (!participants.includes(clean)) continue;
        update.run(
          JSON.stringify(participants.filter((participant) => participant !== clean)),
          now,
          row.id,
        );
      }

      const deleted = this.db
        .prepare(`DELETE FROM bond_memories WHERE user_id = ?${scopeSql}`)
        .run(clean, ...scopeParams);
      return deleted.changes;
    });
  }

  /**
   * Baja la fuerza de los vínculos que no se usaron en `days` días y borra los
   * que caen por debajo de 0.1. Devuelve cuántos cambiaron o se borraron.
   */
  decay(days: number, now = Date.now()): number {
    if (!Number.isFinite(days) || days <= 0) return 0;
    const cutoff = now - days * 24 * 60 * 60_000;
    const factor = Math.exp(-days / 60);
    const rows = this.db
      .prepare('SELECT * FROM bond_memories')
      .all() as BondRow[];

    const update = this.db.prepare(
      'UPDATE bond_memories SET strength = ?, updated_at = ? WHERE id = ?',
    );
    const remove = this.db.prepare('DELETE FROM bond_memories WHERE id = ?');

    return this.db.transaction(() => {
      let affected = 0;
      for (const row of rows) {
        const lastUsed = row.last_used_at ?? row.updated_at;
        if (lastUsed > cutoff) continue;
        const next = row.strength * factor;
        if (next < 0.1) {
          remove.run(row.id);
        } else {
          update.run(next, now, row.id);
        }
        affected += 1;
      }
      return affected;
    });
  }

  /** Bloque breve para el prompt, o cadena vacía si no hay vínculos útiles. */
  describe(options: BondRelevantOptions, now = Date.now()): string {
    const bonds = this.relevant(options, now);
    if (bonds.length === 0) return '';
    const lines = bonds.map((bond) => {
      const detail = bond.detail ? ` — ${truncate(bond.detail, 200)}` : '';
      return `- ${BOND_KIND_LABEL[bond.kind]}: ${bond.title}${detail}`;
    });
    return [
      '[Vínculos con esta gente]',
      ...lines,
      'Sácalos a colación solo si encaja de forma natural; no los forces ni los repitas.',
    ].join('\n');
  }

  private findDuplicate(
    guildId: string,
    userId: string,
    kind: BondKind,
    title: string,
  ): BondRow | undefined {
    const rows = this.db
      .prepare(
        `SELECT * FROM bond_memories
         WHERE guild_id = ? AND ifnull(user_id, '') = ? AND kind = ?`,
      )
      .all(guildId, userId, kind) as BondRow[];
    const key = foldText(title);
    return rows.find((row) => foldText(row.title) === key);
  }
}

function mapBond(row: BondRow): Bond {
  const kind = BOND_KINDS.includes(row.kind as BondKind) ? (row.kind as BondKind) : 'shared_moment';
  return {
    id: row.id,
    guildId: row.guild_id,
    userId: row.user_id ?? undefined,
    kind,
    title: row.title,
    detail: row.detail ?? undefined,
    participants: parseParticipants(row.participants),
    channelId: row.channel_id ?? undefined,
    sourceMessageId: row.source_message_id ?? undefined,
    strength: row.strength,
    uses: row.uses,
    lastUsedAt: row.last_used_at ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseParticipants(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return normalizeParticipants(Array.isArray(parsed) ? parsed : []);
  } catch {
    return [];
  }
}

function normalizeParticipants(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    const text = typeof item === 'string' ? item.trim() : '';
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
    if (result.length >= MAX_PARTICIPANTS) break;
  }
  return result;
}

function involves(bond: Bond, userId: string): boolean {
  return bond.userId === userId || bond.participants.includes(userId);
}

function stripMassMentions(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.replace(/@everyone/gi, '').replace(/@here/gi, '');
}

function cleanText(value: string | undefined, max?: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) return undefined;
  return max ? truncate(collapsed, max) : collapsed;
}

function clampUnit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}

/** Clave de comparación: minúsculas, sin acentos y con espacios simples. */
function foldText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value: string | undefined): string[] {
  if (!value) return [];
  const folded = foldText(value);
  return folded
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3 && !STOPWORDS.has(word))
    .slice(0, 40);
}

function countOverlap(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  const rightSet = new Set(right);
  const matched = new Set<string>();
  for (const word of left) {
    if (rightSet.has(word)) matched.add(word);
  }
  return matched.size;
}
