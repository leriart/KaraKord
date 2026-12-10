import type { Db } from '../memory/db.js';
import type { JobRecord, JobsRepo } from '../scheduler/jobs.js';
import { zonedDayKey, zonedParts, zonedTimeToUtc } from '../scheduler/time.js';

/**
 * Consultas de operación del dashboard: tareas programadas, histórico,
 * privacidad/consentimiento y auditoría filtrada.
 *
 * Todo el SQL vive aquí para no engordar `server.ts`; los valores siempre van
 * parametrizados y nunca se interpola entrada del usuario.
 */

export type JobStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';

export const JOB_STATUSES: readonly JobStatus[] = [
  'pending',
  'running',
  'done',
  'failed',
  'cancelled',
];

export interface JobView {
  id: string;
  type: string;
  runAt: number;
  status: JobStatus;
  attempts: number;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  summary: string;
}

export interface JobCounts {
  pending: number;
  running: number;
  done: number;
  failed: number;
  cancelled: number;
}

/** Texto corto y seguro derivado del payload; nunca se devuelve el payload. */
export function jobSummary(payload: Record<string, unknown>): string {
  for (const key of ['text', 'goal', 'channelId']) {
    const value = payload[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim().slice(0, 140);
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value).slice(0, 140);
    }
  }
  return '';
}

export function toJobView(job: JobRecord): JobView {
  return {
    id: job.id,
    type: job.type,
    runAt: job.runAt,
    status: job.status,
    attempts: job.attempts,
    lastError: job.lastError ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    summary: jobSummary(job.payload),
  };
}

export function jobCounts(db: Db): JobCounts {
  const counts: JobCounts = { pending: 0, running: 0, done: 0, failed: 0, cancelled: 0 };
  const rows = db
    .prepare('SELECT status, COUNT(*) AS count FROM jobs GROUP BY status')
    .all() as Array<{ status: string; count: number }>;
  for (const row of rows) {
    if ((JOB_STATUSES as readonly string[]).includes(row.status)) {
      counts[row.status as JobStatus] = Number(row.count);
    }
  }
  return counts;
}

/**
 * Devuelve un job `failed` o `cancelled` a `pending` con `run_at = ahora`.
 * Reinicia intentos y limpia el error para que el scheduler lo procese de nuevo.
 */
export function retryJob(db: Db, id: string, now = Date.now()): boolean {
  const result = db
    .prepare(
      `UPDATE jobs
       SET status = 'pending', attempts = 0, last_error = NULL, run_at = ?, updated_at = ?
       WHERE id = ? AND status IN ('failed', 'cancelled')`,
    )
    .run(now, now, id);
  return result.changes > 0;
}

export function cancelJob(
  repo: JobsRepo,
  id: string,
  scheduler?: { abort(jobId: string, reason?: unknown): boolean },
): boolean {
  const job = repo.get(id);
  // `running` se permite a propósito: si un job quedó atascado o el operador
  // quiere parar uno en curso, debe poder hacerlo. Se marca `cancelled` antes
  // de abortar y los handlers cooperativos comprueban la señal antes de enviar.
  if (!job || (job.status !== 'pending' && job.status !== 'running')) return false;
  const cancelled = repo.cancel(id);
  if (cancelled && job.status === 'running') scheduler?.abort(id);
  return cancelled;
}

// --------------------------------------------------------------- histórico

export interface InsightPoint {
  day: string;
  messages: number;
  replies: number;
  costCents: number;
}

export interface InsightChannel {
  channelId: string;
  name: string;
  messages: number;
}

export interface Insights {
  days: number;
  series: InsightPoint[];
  totals: { messages: number; replies: number; costCents: number };
  topChannels: InsightChannel[];
}

const DAY_MS = 86_400_000;

export function buildInsights(
  db: Db,
  options: { days: number; guildId?: string; now?: number; timezone?: string },
): Insights {
  const days = options.days;
  const now = options.now ?? Date.now();
  const timezone = options.timezone || 'UTC';
  // El presupuesto y los resúmenes usan la zona del bot; el histórico debe
  // agrupar con la misma, no con el día UTC del servidor.
  const earliest = new Date(now - (days - 1) * DAY_MS);
  const earliestParts = zonedParts(earliest, timezone);
  const startMs = zonedTimeToUtc(
    earliestParts.year,
    earliestParts.month,
    earliestParts.day,
    0,
    0,
    timezone,
  );

  const points = new Map<string, InsightPoint>();
  for (let i = days - 1; i >= 0; i -= 1) {
    const day = zonedDayKey(new Date(now - i * DAY_MS), timezone);
    points.set(day, { day, messages: 0, replies: 0, costCents: 0 });
  }

  const messageWhere = ['created_at >= ?'];
  const messageParams: unknown[] = [startMs];
  if (options.guildId) {
    messageWhere.push('guild_id = ?');
    messageParams.push(options.guildId);
  }
  const messageRows = db
    .prepare(
      `SELECT strftime('%Y-%m-%dT%H', created_at / 1000, 'unixepoch') AS hour,
              SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END) AS messages,
              SUM(CASE WHEN role = 'assistant' THEN 1 ELSE 0 END) AS replies
       FROM messages
       WHERE ${messageWhere.join(' AND ')}
       GROUP BY hour`,
    )
    .all(...messageParams) as Array<{ hour: string; messages: number; replies: number }>;
  for (const row of messageRows) {
    const at = Date.parse(`${row.hour}:00:00Z`);
    if (!Number.isFinite(at)) continue;
    const point = points.get(zonedDayKey(new Date(at), timezone));
    if (!point) continue;
    point.messages += Number(row.messages ?? 0);
    point.replies += Number(row.replies ?? 0);
  }

  const costWhere = ['l.created_at >= ?'];
  const costParams: unknown[] = [startMs];
  let costJoin = '';
  if (options.guildId) {
    costJoin = 'JOIN channels c ON c.id = l.channel_id';
    costWhere.push('c.guild_id = ?');
    costParams.push(options.guildId);
  }
  const costRows = db
    .prepare(
      `SELECT strftime('%Y-%m-%dT%H', l.created_at / 1000, 'unixepoch') AS hour,
              COALESCE(SUM(l.cost_cents), 0) AS cost
       FROM cost_ledger l
       ${costJoin}
       WHERE ${costWhere.join(' AND ')}
       GROUP BY hour`,
    )
    .all(...costParams) as Array<{ hour: string; cost: number }>;
  for (const row of costRows) {
    const at = Date.parse(`${row.hour}:00:00Z`);
    if (!Number.isFinite(at)) continue;
    const point = points.get(zonedDayKey(new Date(at), timezone));
    if (!point) continue;
    point.costCents = Math.round((point.costCents + Number(row.cost ?? 0)) * 100) / 100;
  }

  const series = [...points.values()].sort((a, b) => a.day.localeCompare(b.day));

  const channelWhere = ["m.created_at >= ?", "m.role = 'user'"];
  const channelParams: unknown[] = [startMs];
  if (options.guildId) {
    channelWhere.push('m.guild_id = ?');
    channelParams.push(options.guildId);
  }
  const channelRows = db
    .prepare(
      `SELECT m.channel_id AS channel_id,
              COALESCE(c.name, m.channel_id) AS name,
              COUNT(*) AS messages
       FROM messages m
       LEFT JOIN channels c ON c.id = m.channel_id
       WHERE ${channelWhere.join(' AND ')}
       GROUP BY m.channel_id
       ORDER BY messages DESC
       LIMIT 10`,
    )
    .all(...channelParams) as Array<{ channel_id: string; name: string; messages: number }>;

  const totals = series.reduce(
    (acc, point) => {
      acc.messages += point.messages;
      acc.replies += point.replies;
      acc.costCents += point.costCents;
      return acc;
    },
    { messages: 0, replies: 0, costCents: 0 },
  );
  totals.costCents = Math.round(totals.costCents * 100) / 100;

  return {
    days,
    series,
    totals,
    topChannels: channelRows.map((row) => ({
      channelId: row.channel_id,
      name: row.name,
      messages: Number(row.messages ?? 0),
    })),
  };
}

// ------------------------------------------------------ privacidad/consent

export interface ConsentView {
  memory: boolean;
  dm: boolean;
  proactive: boolean;
}

export interface PrivacyUser {
  userId: string;
  username: string;
  displayName: string | null;
  consent: ConsentView;
  counts: { messages: number; facts: number; commitments: number };
  lastSeen: number;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string | null;
  first_seen: number;
  last_seen: number;
}

interface ProfileRow {
  user_id: string;
  guild_id: string;
  timezone: string | null;
  birthday: string | null;
  pronouns: string | null;
  language: string | null;
  interests: string | null;
  dislikes: string | null;
  boundaries: string | null;
  communication_style: string | null;
  notes: string | null;
  dm_consent: number;
  proactive_consent: number;
  memory_consent: number;
  voice_consent: number;
  created_at: number;
  updated_at: number;
}

function exactProfile(db: Db, userId: string, guildId: string): ProfileRow | undefined {
  return db
    .prepare('SELECT * FROM user_profiles WHERE user_id = ? AND guild_id = ?')
    .get(userId, guildId) as ProfileRow | undefined;
}

function profileFor(db: Db, userId: string, guildId: string): ProfileRow | undefined {
  const exact = exactProfile(db, userId, guildId);
  if (exact) return exact;
  // Igual que `SocialMemory`: perfil exacto y, si no existe, el global.
  return guildId ? exactProfile(db, userId, '') : undefined;
}

function consentFrom(profile: ProfileRow | undefined): ConsentView {
  return {
    // El esquema usa memory_consent = 1 por defecto; dm/proactive opt-in.
    memory: profile ? profile.memory_consent === 1 : true,
    dm: profile ? profile.dm_consent === 1 : false,
    proactive: profile ? profile.proactive_consent === 1 : false,
  };
}

function scalar(db: Db, sql: string, ...params: unknown[]): number {
  const row = db.prepare(sql).get(...params) as { count: number } | undefined;
  return Number(row?.count ?? 0);
}

export function getPrivacyUser(
  db: Db,
  userId: string,
  guildId?: string,
): PrivacyUser | null {
  const user = db
    .prepare('SELECT id, username, display_name, first_seen, last_seen FROM users WHERE id = ?')
    .get(userId) as UserRow | undefined;
  if (!user) return null;
  const profile = profileFor(db, userId, guildId ?? '');

  const messages = guildId
    ? scalar(db, 'SELECT COUNT(*) AS count FROM messages WHERE user_id = ? AND guild_id = ?', userId, guildId)
    : scalar(db, 'SELECT COUNT(*) AS count FROM messages WHERE user_id = ?', userId);
  const facts = guildId
    ? scalar(
        db,
        `SELECT COUNT(*) AS count FROM facts f
         JOIN channels c ON c.id = f.channel_id
         WHERE f.subject_id = ? AND c.guild_id = ?`,
        userId,
        guildId,
      )
    : scalar(db, 'SELECT COUNT(*) AS count FROM facts WHERE subject_id = ?', userId);
  const commitments = guildId
    ? scalar(
        db,
        'SELECT COUNT(*) AS count FROM commitments WHERE user_id = ? AND guild_id = ?',
        userId,
        guildId,
      )
    : scalar(db, 'SELECT COUNT(*) AS count FROM commitments WHERE user_id = ?', userId);

  return {
    userId: user.id,
    username: user.username,
    displayName: user.display_name ?? null,
    consent: consentFrom(profile),
    counts: { messages, facts, commitments },
    lastSeen: user.last_seen,
  };
}

export function updateConsent(
  db: Db,
  input: {
    userId: string;
    guildId?: string;
    memory?: boolean;
    dm?: boolean;
    proactive?: boolean;
    now?: number;
  },
): ConsentView {
  const guildId = input.guildId ?? '';
  // Con guild explícito se actualiza/crea ese perfil aunque no exista todavía.
  // Sin guild se actualiza el perfil global, el mismo que resuelve la lectura.
  const currentProfile =
    input.guildId !== undefined
      ? exactProfile(db, input.userId, guildId)
      : profileFor(db, input.userId, guildId);
  const targetGuild = input.guildId ?? currentProfile?.guild_id ?? '';
  const current = consentFrom(currentProfile);
  const next: ConsentView = {
    memory: input.memory ?? current.memory,
    dm: input.dm ?? current.dm,
    proactive: input.proactive ?? current.proactive,
  };
  const now = input.now ?? Date.now();
  db.prepare(
    `INSERT INTO user_profiles(
       user_id, guild_id, dm_consent, proactive_consent, memory_consent,
       voice_consent, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT(user_id, guild_id) DO UPDATE SET
       dm_consent = excluded.dm_consent,
       proactive_consent = excluded.proactive_consent,
       memory_consent = excluded.memory_consent,
       updated_at = excluded.updated_at`,
  ).run(
    input.userId,
    targetGuild,
    next.dm ? 1 : 0,
    next.proactive ? 1 : 0,
    next.memory ? 1 : 0,
    now,
    now,
  );
  return next;
}

export interface PrivacyExport {
  user: {
    id: string;
    username: string;
    displayName: string | null;
    firstSeen: number;
    lastSeen: number;
    notes: string | null;
  };
  profiles: Array<Record<string, unknown>>;
  facts: Array<Record<string, unknown>>;
  commitments: Array<Record<string, unknown>>;
  relationships: Array<Record<string, unknown>>;
  exportedAt: string;
}

function parseList(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : [];
  } catch {
    return [];
  }
}

export function exportPrivacyUser(
  db: Db,
  userId: string,
  now = Date.now(),
): PrivacyExport | null {
  const user = db
    .prepare('SELECT id, username, display_name, first_seen, last_seen, notes FROM users WHERE id = ?')
    .get(userId) as (UserRow & { notes: string | null }) | undefined;
  if (!user) return null;

  const profiles = (db
    .prepare('SELECT * FROM user_profiles WHERE user_id = ? ORDER BY updated_at DESC')
    .all(userId) as ProfileRow[]).map((row) => ({
    userId: row.user_id,
    guildId: row.guild_id,
    timezone: row.timezone,
    birthday: row.birthday,
    pronouns: row.pronouns,
    language: row.language,
    interests: parseList(row.interests),
    dislikes: parseList(row.dislikes),
    boundaries: row.boundaries,
    communicationStyle: row.communication_style,
    notes: row.notes,
    dmConsent: row.dm_consent === 1,
    proactiveConsent: row.proactive_consent === 1,
    memoryConsent: row.memory_consent === 1,
    voiceConsent: row.voice_consent === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  const facts = (
    db.prepare('SELECT * FROM facts WHERE subject_id = ? ORDER BY created_at').all(userId) as Array<
      Record<string, unknown>
    >
  ).map((row) => ({
    id: String(row.id),
    subjectId: String(row.subject_id),
    subjectName: row.subject_name ?? null,
    predicate: String(row.predicate),
    object: String(row.object),
    text: String(row.text),
    confidence: Number(row.confidence),
    source: String(row.source),
    scope: String(row.scope),
    channelId: row.channel_id ?? null,
    originMessageId: row.origin_message_id ?? null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    expiresAt: row.expires_at ?? null,
  }));

  const commitments = (
    db.prepare('SELECT * FROM commitments WHERE user_id = ? ORDER BY created_at').all(userId) as Array<
      Record<string, unknown>
    >
  ).map((row) => ({
    id: String(row.id),
    userId: String(row.user_id),
    guildId: row.guild_id ?? null,
    channelId: row.channel_id ?? null,
    kind: String(row.kind),
    description: String(row.description),
    dueAt: row.due_at ?? null,
    followUpAt: row.follow_up_at ?? null,
    status: String(row.status),
    sourceMessageId: row.source_message_id ?? null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }));

  const relationships = (
    db.prepare('SELECT * FROM relationship_state WHERE user_id = ?').all(userId) as Array<
      Record<string, unknown>
    >
  ).map((row) => ({
    userId: String(row.user_id),
    guildId: String(row.guild_id),
    warmth: Number(row.warmth),
    familiarity: Number(row.familiarity),
    trust: Number(row.trust),
    mood: row.mood ?? null,
    energy: Number(row.energy),
    interactions: Number(row.interactions),
    lastInteractionAt: row.last_interaction_at ?? null,
    updatedAt: Number(row.updated_at),
  }));

  return {
    user: {
      id: user.id,
      username: user.username,
      displayName: user.display_name ?? null,
      firstSeen: user.first_seen,
      lastSeen: user.last_seen,
      notes: user.notes ?? null,
    },
    profiles,
    facts,
    commitments,
    relationships,
    exportedAt: new Date(now).toISOString(),
  };
}

// --------------------------------------------------------------- auditoría

export interface AuditFilters {
  limit?: number;
  actor?: string;
  action?: string;
  q?: string;
  since?: number;
  until?: number;
}

export interface AuditEntry {
  id: number;
  actor?: string;
  action: string;
  target?: string;
  detail?: unknown;
  ip?: string;
  createdAt: number;
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

export function listAuditFiltered(db: Db, filters: AuditFilters = {}): AuditEntry[] {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filters.actor) {
    conditions.push('actor = ?');
    params.push(filters.actor);
  }
  if (filters.action) {
    conditions.push('action = ?');
    params.push(filters.action);
  }
  if (filters.q) {
    const needle = filters.q.toLowerCase();
    conditions.push(
      "(instr(lower(action), ?) > 0 OR instr(lower(COALESCE(actor, '')), ?) > 0 OR instr(lower(COALESCE(target, '')), ?) > 0)",
    );
    params.push(needle, needle, needle);
  }
  if (filters.since !== undefined) {
    conditions.push('created_at >= ?');
    params.push(filters.since);
  }
  if (filters.until !== undefined) {
    conditions.push('created_at <= ?');
    params.push(filters.until);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(filters.limit ?? 100);
  const rows = db
    .prepare(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT ?`)
    .all(...params) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: Number(row.id),
    actor: row.actor ? String(row.actor) : undefined,
    action: String(row.action),
    target: row.target ? String(row.target) : undefined,
    detail: row.detail ? safeJson(String(row.detail)) : undefined,
    ip: row.ip ? String(row.ip) : undefined,
    createdAt: Number(row.created_at),
  }));
}
