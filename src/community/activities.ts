import type { Db } from '../memory/db.js';
import { newId } from '../util/ids.js';
import { truncate } from '../util/text.js';

/**
 * Actividades de comunidad: juegos, retos, planes y preguntas en curso.
 * La tabla vive en la migración v16. Solo se usan en servidores: `guildId` y
 * `channelId` son obligatorios y el estado cabe en 4 000 caracteres.
 */

export type ActivityKind = 'game' | 'challenge' | 'plan' | 'question';

export const ACTIVITY_KINDS: readonly ActivityKind[] = ['game', 'challenge', 'plan', 'question'];

export interface Activity {
  id: string;
  guildId: string;
  channelId: string;
  kind: ActivityKind;
  title: string;
  state: Record<string, unknown>;
  status: 'open' | 'closed';
  startedBy?: string;
  closesAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface ActivityStartInput {
  guildId: string;
  channelId: string;
  kind: ActivityKind;
  title: string;
  state?: Record<string, unknown>;
  startedBy?: string;
  closesAt?: number;
}

export interface ActivityUpdatePatch {
  title?: string;
  state?: Record<string, unknown>;
  closesAt?: number | null;
}

interface ActivityRow {
  id: string;
  guild_id: string;
  channel_id: string;
  kind: string;
  title: string;
  state: string;
  status: string;
  started_by: string | null;
  closes_at: number | null;
  created_at: number;
  updated_at: number;
}

export const ACTIVITY_KIND_LABEL: Record<ActivityKind, string> = {
  game: 'Juego',
  challenge: 'Reto',
  plan: 'Plan',
  question: 'Pregunta',
};

const MAX_OPEN_PER_GUILD = 5;
const MAX_TITLE = 120;
const MAX_STATE_CHARS = 4_000;
const MAX_PARTICIPANTS = 50;

export class ActivityService {
  constructor(private readonly db: Db) {}

  start(input: ActivityStartInput, now = Date.now()): Activity {
    const guildId = required(input.guildId, 'guildId');
    const channelId = required(input.channelId, 'channelId');
    const kind = ACTIVITY_KINDS.includes(input.kind) ? input.kind : null;
    if (!kind) throw new Error('kind de actividad inválido');
    const title = cleanText(input.title, MAX_TITLE);
    if (!title) throw new Error('title es obligatorio');

    this.closeExpired(now);
    const open = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM community_activities
         WHERE guild_id = ? AND status = 'open'
           AND (closes_at IS NULL OR closes_at > ?)`,
      )
      .get(guildId, now) as { count: number };
    if (open.count >= MAX_OPEN_PER_GUILD) {
      throw new Error(
        `ya hay ${MAX_OPEN_PER_GUILD} actividades abiertas en este servidor; cierra una antes de empezar otra`,
      );
    }

    const state = serializeState(input.state);
    const activity: Activity = {
      id: newId('activity'),
      guildId,
      channelId,
      kind,
      title,
      state: input.state ? { ...input.state } : {},
      status: 'open',
      startedBy: cleanText(input.startedBy, 100),
      closesAt: finiteOrUndefined(input.closesAt),
      createdAt: now,
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO community_activities(
           id, guild_id, channel_id, kind, title, state, status, started_by,
           closes_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        activity.id,
        activity.guildId,
        activity.channelId,
        activity.kind,
        activity.title,
        state,
        activity.status,
        activity.startedBy ?? null,
        activity.closesAt ?? null,
        activity.createdAt,
        activity.updatedAt,
      );

    return activity;
  }

  get(id: string): Activity | null {
    const clean = cleanText(id, 100);
    if (!clean) return null;
    const row = this.db
      .prepare('SELECT * FROM community_activities WHERE id = ?')
      .get(clean) as ActivityRow | undefined;
    return row ? mapActivity(row) : null;
  }

  listOpen(
    options: { guildId: string; channelId?: string; limit?: number },
    now = Date.now(),
  ): Activity[] {
    const guildId = required(options.guildId, 'guildId');
    const limit = clampLimit(options.limit, 10, 50);
    const conditions = [
      "guild_id = ?",
      "status = 'open'",
      '(closes_at IS NULL OR closes_at > ?)',
    ];
    const params: unknown[] = [guildId, now];
    if (options.channelId) {
      conditions.push('channel_id = ?');
      params.push(options.channelId);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM community_activities
         WHERE ${conditions.join(' AND ')}
         ORDER BY updated_at DESC, created_at DESC
         LIMIT ?`,
      )
      .all(...params, limit) as ActivityRow[];
    return rows.map(mapActivity);
  }

  /** Mezcla superficial de `state` y actualiza título o cierre. */
  update(id: string, patch: ActivityUpdatePatch, now = Date.now()): Activity | null {
    const current = this.get(id);
    if (!current) return null;

    const title = patch.title === undefined ? current.title : cleanText(patch.title, MAX_TITLE);
    if (!title) throw new Error('title no puede quedar vacío');

    const state =
      patch.state === undefined
        ? current.state
        : { ...current.state, ...toRecord(patch.state) };
    const serialized = serializeState(state);

    const closesAt =
      patch.closesAt === undefined ? current.closesAt : (patch.closesAt ?? undefined);

    this.db
      .prepare(
        `UPDATE community_activities
         SET title = ?, state = ?, closes_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(title, serialized, closesAt ?? null, now, current.id);

    return this.get(current.id);
  }

  /** Añade a la persona a `state.participants` (único, máximo 50). */
  join(id: string, userId: string, now = Date.now()): Activity | null {
    const current = this.get(id);
    if (!current) return null;
    const person = cleanText(userId, 100);
    if (!person) return null;
    if (current.status !== 'open') return null;
    if (current.closesAt !== undefined && current.closesAt <= now) {
      this.close(current.id, now);
      return null;
    }

    const participants = Array.isArray(current.state.participants)
      ? current.state.participants.filter(
          (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
        )
      : [];
    const unique = [...new Set(participants)];
    if (!unique.includes(person) && unique.length < MAX_PARTICIPANTS) unique.push(person);

    return this.writeState(current.id, { ...current.state, participants: unique }, now);
  }

  /** Suma `delta` (acotado a [-100, 100]) al marcador de la persona. */
  score(id: string, userId: string, delta: number, now = Date.now()): Activity | null {
    const current = this.get(id);
    if (!current) return null;
    const person = cleanText(userId, 100);
    if (!person) return null;
    if (current.status !== 'open') return null;
    if (current.closesAt !== undefined && current.closesAt <= now) {
      this.close(current.id, now);
      return null;
    }

    const bounded = Math.max(-100, Math.min(100, Number.isFinite(delta) ? delta : 0));
    const scores = toRecord(current.state.scores);
    const previous = typeof scores[person] === 'number' && Number.isFinite(scores[person])
      ? (scores[person] as number)
      : 0;
    scores[person] = previous + bounded;

    return this.writeState(current.id, { ...current.state, scores }, now);
  }

  close(id: string, now = Date.now()): Activity | null {
    const current = this.get(id);
    if (!current) return null;
    if (current.status !== 'closed') {
      this.db
        .prepare(
          "UPDATE community_activities SET status = 'closed', updated_at = ? WHERE id = ?",
        )
        .run(now, current.id);
    }
    return this.get(current.id);
  }

  /** Cierra las actividades cuya hora de fin ya pasó; devuelve cuántas. */
  closeExpired(now = Date.now()): number {
    return this.db
      .prepare(
        `UPDATE community_activities
         SET status = 'closed', updated_at = ?
         WHERE status = 'open' AND closes_at IS NOT NULL AND closes_at <= ?`,
      )
      .run(now, now).changes;
  }

  /** Bloque corto para el prompt, o cadena vacía si no hay actividades. */
  describe(options: { guildId: string; channelId?: string }, now = Date.now()): string {
    const activities = this.listOpen(options, now);
    if (activities.length === 0) return '';
    const lines = activities.map((activity) => {
      const participants = Array.isArray(activity.state.participants)
        ? activity.state.participants.length
        : 0;
      const close = activity.closesAt
        ? `, cierra ${new Date(activity.closesAt).toISOString()}`
        : '';
      return `- ${ACTIVITY_KIND_LABEL[activity.kind]}: ${activity.title} (${participants} apuntados${close})`;
    });
    return ['[Actividades abiertas]', ...lines].join('\n');
  }

  private writeState(
    id: string,
    state: Record<string, unknown>,
    now: number,
  ): Activity | null {
    const serialized = serializeState(state);
    this.db
      .prepare('UPDATE community_activities SET state = ?, updated_at = ? WHERE id = ?')
      .run(serialized, now, id);
    return this.get(id);
  }
}

function mapActivity(row: ActivityRow): Activity {
  const kind = ACTIVITY_KINDS.includes(row.kind as ActivityKind)
    ? (row.kind as ActivityKind)
    : 'game';
  return {
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    kind,
    title: row.title,
    state: parseState(row.state),
    status: row.status === 'closed' ? 'closed' : 'open',
    startedBy: row.started_by ?? undefined,
    closesAt: row.closes_at ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseState(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    return toRecord(JSON.parse(value) as unknown);
  } catch {
    return {};
  }
}

function serializeState(value: unknown): string {
  const state = toRecord(value);
  const serialized = JSON.stringify(state);
  if (serialized.length > MAX_STATE_CHARS) {
    throw new Error(`state demasiado grande: máximo ${MAX_STATE_CHARS} caracteres`);
  }
  return serialized;
}

function toRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return { ...(value as Record<string, unknown>) };
}

function required(value: string, field: string): string {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) throw new Error(`${field} es obligatorio`);
  return clean;
}

function cleanText(value: string | undefined, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) return undefined;
  return truncate(collapsed, max);
}

function finiteOrUndefined(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(value)));
}
