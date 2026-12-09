import type { Db } from '../memory/db.js';
import { dayKey, newId, safeTimezone } from '../util/ids.js';
import { truncate } from '../util/text.js';
import { estimateEnergy } from './mood.js';

/**
 * Rutina y diario propio.
 *
 * PRINCIPIO DE HONESTIDAD: el bot no inventa una vida humana. Este diario solo
 * guarda cosas que ocurrieron de verdad (conversaciones, música, dibujos,
 * juegos, voz, descubrimientos, intereses y hitos). La rutina es su ritmo por
 * hora local, no una biografía falsa.
 *
 * PRIVACIDAD: un evento con `guildId` solo se devuelve al consultar ese mismo
 * servidor. El llamador NO debe registrar contenido de mensajes directos: en
 * MD se usan únicamente eventos globales (`guildId` vacío) y sin datos
 * privados. Los resúmenes se limpian de menciones, canales e IDs largos.
 */

export type LifeEventKind =
  | 'conversation'
  | 'music'
  | 'drawing'
  | 'game'
  | 'voice'
  | 'discovery'
  | 'interest'
  | 'milestone';

export interface LifeEvent {
  id: string;
  day: string;
  guildId: string;
  kind: LifeEventKind;
  summary: string;
  detail?: string;
  createdAt: number;
}

export type DayPhase = 'madrugada' | 'mañana' | 'mediodía' | 'tarde' | 'noche';

const LIFE_KINDS = new Set<LifeEventKind>([
  'conversation',
  'music',
  'drawing',
  'game',
  'voice',
  'discovery',
  'interest',
  'milestone',
]);

const MAX_SUMMARY = 160;
const MAX_DETAIL = 300;
const MAX_EVENTS_PER_DAY_SCOPE = 40;
const DAY_MS = 86_400_000;

type Statement = ReturnType<Db['prepare']>;

interface LifeEventRow {
  id: string;
  day: string;
  guild_id: string;
  kind: string;
  summary: string;
  detail: string | null;
  created_at: number;
}

function hourInTimeZone(now: number, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: safeTimezone(timeZone, 'UTC'),
      hour: '2-digit',
      hour12: false,
    }).formatToParts(new Date(now));
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '12');
    if (!Number.isFinite(hour)) return 12;
    // Algunos locales devuelven 24 para medianoche.
    return hour === 24 ? 0 : hour;
  } catch {
    return 12;
  }
}

/** Fase del día en la zona horaria dada. Función pura. */
export function dayPhase(now: number, timeZone: string): DayPhase {
  const hour = hourInTimeZone(now, timeZone);
  if (hour < 6) return 'madrugada';
  if (hour < 12) return 'mañana';
  if (hour < 15) return 'mediodía';
  if (hour < 20) return 'tarde';
  return 'noche';
}

/**
 * Una frase sobre cómo anda el bot a esta hora, coherente con
 * `estimateEnergy` de `mood.ts`. Función pura.
 */
export function describeRoutine(now: number, timeZone: string): string {
  const energy = estimateEnergy(now, timeZone);
  const phase = dayPhase(now, timeZone);
  if (energy <= 0.3) {
    return `A esta hora (${phase}) andas con poco energía y sueño; mejor respuestas cortas y tranquilas, sin exigirte chispa.`;
  }
  if (energy >= 0.75) {
    return `A esta hora (${phase}) estás despierta y con energía; se te nota en el ritmo sin decirlo.`;
  }
  return `A esta hora (${phase}) vas a un ritmo tranquilo; puedes conversar con naturalidad, sin prisa.`;
}

/** Quita menciones, canales, enlaces e IDs largos antes de guardar. */
function cleanEntry(value: string): string {
  return value
    .replace(/<@!?\d+>/g, ' ')
    .replace(/<@&\d+>/g, ' ')
    .replace(/<#\d+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b\d{17,20}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function mapRow(row: LifeEventRow): LifeEvent {
  return {
    id: row.id,
    day: row.day,
    guildId: row.guild_id,
    kind: row.kind as LifeEventKind,
    summary: row.summary,
    ...(row.detail ? { detail: row.detail } : {}),
    createdAt: row.created_at,
  };
}

export class LifeJournal {
  readonly timezone: string;
  /** Prepared statements cacheados: el SQL es fijo, los valores van aparte. */
  private readonly statements = new Map<string, Statement>();

  constructor(
    private readonly db: Db,
    timeZone = 'UTC',
  ) {
    this.timezone = safeTimezone(timeZone, 'UTC');
  }

  /**
   * Registra algo que ocurrió de verdad. Devuelve `null` si es un duplicado
   * del mismo día, ámbito, tipo y resumen exacto. Mantiene como máximo 40
   * eventos por día y ámbito, descartando el más antiguo.
   */
  record(
    input: {
      kind: LifeEventKind;
      summary: string;
      detail?: string;
      guildId?: string;
    },
    now = Date.now(),
  ): LifeEvent | null {
    if (!LIFE_KINDS.has(input.kind)) {
      throw new Error(`kind inválido: ${String(input.kind)}`);
    }
    const summary = truncate(cleanEntry(input.summary ?? ''), MAX_SUMMARY);
    if (!summary) return null;
    const detail = input.detail
      ? truncate(cleanEntry(input.detail), MAX_DETAIL) || undefined
      : undefined;
    const guildId = (input.guildId ?? '').trim();
    const day = dayKey(new Date(now), this.timezone);

    const duplicate = this.stmt(
      `SELECT 1 AS present FROM life_events
       WHERE day = ? AND guild_id = ? AND kind = ? AND summary = ? LIMIT 1`,
    ).get(day, guildId, input.kind, summary) as { present: number } | undefined;
    if (duplicate) return null;

    const event: LifeEvent = {
      id: newId('life'),
      day,
      guildId,
      kind: input.kind,
      summary,
      ...(detail ? { detail } : {}),
      createdAt: now,
    };

    this.stmt(
      `INSERT INTO life_events(id, day, guild_id, kind, summary, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.id,
      event.day,
      event.guildId,
      event.kind,
      event.summary,
      event.detail ?? null,
      event.createdAt,
    );

    this.trimDay(day, guildId);
    return event;
  }

  /**
   * Eventos de hoy. Con `guildId` devuelve los de ese servidor más los
   * globales (`''`); con `guildId: ''` solo los globales.
   */
  today(
    options: { guildId?: string; limit?: number } = {},
    now = Date.now(),
  ): LifeEvent[] {
    const day = dayKey(new Date(now), this.timezone);
    const limit = clampLimit(options.limit ?? 10);
    const scope = this.scopeFilter(options.guildId);
    const rows = this.stmt(
      `SELECT * FROM life_events WHERE day = ?${scope.sql}
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ).all(day, ...scope.params, limit) as LifeEventRow[];
    return rows.map(mapRow);
  }

  /**
   * Eventos de los últimos `days` días (incluye hoy). Aplica el mismo
   * aislamiento por servidor que `today`.
   */
  recent(
    days: number,
    options: { guildId?: string; limit?: number } = {},
    now = Date.now(),
  ): LifeEvent[] {
    const span = Math.max(1, Math.floor(Number.isFinite(days) ? days : 1));
    const since = dayKey(new Date(now - (span - 1) * DAY_MS), this.timezone);
    const limit = clampLimit(options.limit ?? 20);
    const scope = this.scopeFilter(options.guildId);
    const rows = this.stmt(
      `SELECT * FROM life_events WHERE day >= ?${scope.sql}
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ).all(since, ...scope.params, limit) as LifeEventRow[];
    return rows.map(mapRow);
  }

  /** Borra los eventos anteriores al día de corte. Devuelve cuántos quitó. */
  prune(keepDays: number, now = Date.now()): number {
    const days = Math.max(0, Math.floor(Number.isFinite(keepDays) ? keepDays : 0));
    const cutoff = dayKey(new Date(now - days * DAY_MS), this.timezone);
    return this.stmt('DELETE FROM life_events WHERE day < ?').run(cutoff).changes;
  }

  /**
   * «Hoy: ...» con 1-4 cosas reales, o '' si no hay nada. Nunca inventa
   * eventos ni mezcla servidores.
   */
  describeDay(
    options: { guildId?: string; limit?: number } = {},
    now = Date.now(),
  ): string {
    const events = this.today({ ...options, limit: options.limit ?? 4 }, now);
    if (events.length === 0) return '';
    const chosen = events.slice(0, 4).reverse();
    const parts = chosen.map((event) => event.summary.replace(/[.;]+$/g, ''));
    return `Hoy: ${parts.join('; ')}.`;
  }

  private scopeFilter(guildId: string | undefined): { sql: string; params: string[] } {
    if (guildId === undefined) return { sql: '', params: [] };
    if (!guildId) return { sql: " AND guild_id = ''", params: [] };
    return { sql: " AND (guild_id = ? OR guild_id = '')", params: [guildId] };
  }

  /** Tope de 40 eventos por día y ámbito; descarta el más antiguo. */
  private trimDay(day: string, guildId: string): void {
    const count = (
      this.stmt(
        'SELECT COUNT(*) AS count FROM life_events WHERE day = ? AND guild_id = ?',
      ).get(day, guildId) as { count: number }
    ).count;
    if (count <= MAX_EVENTS_PER_DAY_SCOPE) return;
    this.stmt(
      `DELETE FROM life_events WHERE id IN (
         SELECT id FROM life_events
         WHERE day = ? AND guild_id = ?
         ORDER BY created_at ASC, rowid ASC LIMIT ?
       )`,
    ).run(day, guildId, count - MAX_EVENTS_PER_DAY_SCOPE);
  }

  private stmt(sql: string): Statement {
    const cached = this.statements.get(sql);
    if (cached) return cached;
    const prepared = this.db.prepare(sql);
    this.statements.set(sql, prepared);
    return prepared;
  }
}

function clampLimit(value: number): number {
  if (!Number.isFinite(value)) return 10;
  return Math.max(1, Math.min(100, Math.floor(value)));
}
