import type { Db } from '../memory/db.js';
import { dayKey, newId, safeTimezone } from '../util/ids.js';
import { truncate } from '../util/text.js';

export type HumanAvailability = 'available' | 'busy' | 'resting' | 'away';
export type EmotionalTemperature = 'warm' | 'neutral' | 'playful' | 'tense' | 'sad';
export type HumanMemoryKind =
  | 'moment'
  | 'emotion'
  | 'interest'
  | 'boundary'
  | 'joke'
  | 'commitment'
  | 'repair';

export interface SelfState {
  values: string[];
  tastes: string[];
  opinions: string[];
  projects: string[];
  boundaries: string[];
  moodNote: string;
  energy: number;
  availability: HumanAvailability;
  availabilityNote: string;
  updatedAt: number;
}

export interface FocusState {
  channelId: string;
  guildId?: string;
  topic: string;
  participants: Array<{ userId: string; name?: string }>;
  openQuestions: string[];
  emotionalTemperature: EmotionalTemperature;
  updatedAt: number;
  expiresAt: number;
}

export interface SalientMemory {
  id: string;
  userId: string;
  guildId?: string;
  channelId?: string;
  kind: HumanMemoryKind;
  text: string;
  emotion?: string;
  salience: number;
  source?: string;
  createdAt: number;
  lastUsedAt?: number;
  expiresAt?: number;
}

export interface HumanThought {
  id: string;
  guildId?: string;
  channelId?: string;
  userId?: string;
  text: string;
  motive?: string;
  status: 'pending' | 'shared' | 'discarded';
  createdAt: number;
  sharedAt?: number;
}

export interface HumanReflection {
  id: string;
  guildId?: string;
  day: string;
  summary: string;
  insights: string[];
  createdAt: number;
}

export interface HumanSummary {
  self: Pick<
    SelfState,
    | 'energy'
    | 'availability'
    | 'availabilityNote'
    | 'moodNote'
    | 'tastes'
    | 'projects'
    | 'boundaries'
  >;
  focus: FocusState | null;
  memories: Array<{ kind: HumanMemoryKind; text: string; emotion?: string; salience: number }>;
  thoughts: Array<{ id: string; text: string; motive?: string }>;
}

const DEFAULT_SELF: Omit<SelfState, 'updatedAt'> = {
  values: [],
  tastes: [],
  opinions: [],
  projects: [],
  boundaries: [],
  moodNote: '',
  energy: 0.72,
  availability: 'available',
  availabilityNote: '',
};

const AVAILABILITY = new Set<HumanAvailability>(['available', 'busy', 'resting', 'away']);
const TEMPERATURES = new Set<EmotionalTemperature>([
  'warm',
  'neutral',
  'playful',
  'tense',
  'sad',
]);
const MEMORY_KINDS = new Set<HumanMemoryKind>([
  'moment',
  'emotion',
  'interest',
  'boundary',
  'joke',
  'commitment',
  'repair',
]);

function clamp(value: number, min = 0, max = 1): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function cleanList(value: unknown, maxItems = 12, maxChars = 160): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => truncate(item.replace(/\s+/g, ' ').trim(), maxChars))
    .filter(Boolean)
    .slice(0, maxItems);
}

function parseJson<T>(value: string | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/**
 * Estado humano persistente: cómo está, qué recuerda y qué piensa compartir.
 * No decide por el modelo; solo guarda y devuelve material para que el modelo
 * lo consulte y actualice con herramientas.
 */
export class HumanStateService {
  readonly timezone: string;

  constructor(
    private readonly db: Db,
    timezone = 'UTC',
  ) {
    this.timezone = safeTimezone(timezone, 'UTC');
  }

  getSelf(guildId = ''): SelfState {
    const key = `self:${guildId}`;
    const row = this.db
      .prepare('SELECT payload, updated_at FROM human_state WHERE key = ?')
      .get(key) as { payload: string; updated_at: number } | undefined;
    const saved = parseJson<Partial<SelfState>>(row?.payload, {});
    const state: SelfState = {
      ...DEFAULT_SELF,
      ...saved,
      values: Array.isArray(saved.values) ? saved.values : DEFAULT_SELF.values,
      tastes: Array.isArray(saved.tastes) ? saved.tastes : DEFAULT_SELF.tastes,
      opinions: Array.isArray(saved.opinions) ? saved.opinions : DEFAULT_SELF.opinions,
      projects: Array.isArray(saved.projects) ? saved.projects : DEFAULT_SELF.projects,
      boundaries: Array.isArray(saved.boundaries) ? saved.boundaries : DEFAULT_SELF.boundaries,
      energy: clamp(Number(saved.energy ?? DEFAULT_SELF.energy)),
      availability: AVAILABILITY.has(saved.availability as HumanAvailability)
        ? (saved.availability as HumanAvailability)
        : DEFAULT_SELF.availability,
      updatedAt: row?.updated_at ?? Date.now(),
    };
    // La energía se recupera con el tiempo, no con un timer. Se calcula al
    // leer y se persiste en la próxima actualización para no escribir en cada
    // mensaje.
    const elapsedHours = Math.max(0, Date.now() - state.updatedAt) / 3_600_000;
    const recovered = clamp(state.energy + elapsedHours * 0.04);
    if (recovered - state.energy > 0.001) state.energy = recovered;
    return state;
  }

  updateSelf(guildId = '', patch: Partial<SelfState>): SelfState {
    const current = this.getSelf(guildId);
    const next: SelfState = { ...current };
    for (const key of ['values', 'tastes', 'opinions', 'projects', 'boundaries'] as const) {
      const list = cleanList(patch[key]);
      if (list) next[key] = list;
    }
    if (typeof patch.energy === 'number' && Number.isFinite(patch.energy)) {
      next.energy = clamp(patch.energy);
    }
    if (patch.availability && AVAILABILITY.has(patch.availability)) {
      next.availability = patch.availability;
    }
    if (typeof patch.availabilityNote === 'string') {
      next.availabilityNote = truncate(patch.availabilityNote, 160);
    }
    if (typeof patch.moodNote === 'string') {
      next.moodNote = truncate(patch.moodNote, 200);
    }
    this.saveSelf(guildId, next);
    return next;
  }

  setEnergy(guildId = '', energy: number, availability?: HumanAvailability, note?: string): SelfState {
    return this.updateSelf(guildId, {
      energy: clamp(energy),
      ...(availability ? { availability } : {}),
      ...(note ? { availabilityNote: note } : {}),
    });
  }

  getFocus(channelId: string): FocusState | null {
    if (!channelId) return null;
    const row = this.db
      .prepare('SELECT payload FROM human_state WHERE key = ?')
      .get(`focus:${channelId}`) as { payload: string } | undefined;
    const focus = parseJson<FocusState | null>(row?.payload, null);
    if (!focus) return null;
    if (focus.expiresAt && focus.expiresAt <= Date.now()) {
      this.db.prepare('DELETE FROM human_state WHERE key = ?').run(`focus:${channelId}`);
      return null;
    }
    return focus;
  }

  setFocus(
    channelId: string,
    guildId: string | undefined,
    patch: {
      topic?: string;
      participants?: Array<{ userId: string; name?: string }>;
      openQuestions?: string[];
      emotionalTemperature?: EmotionalTemperature;
      ttlMinutes?: number;
    },
  ): FocusState {
    const current = this.getFocus(channelId);
    const now = Date.now();
    const ttlMinutes = Math.max(5, Math.min(720, patch.ttlMinutes ?? 120));
    const next: FocusState = {
      channelId,
      ...(guildId ? { guildId } : {}),
      topic: truncate(patch.topic ?? current?.topic ?? '', 300),
      participants: (patch.participants ?? current?.participants ?? [])
        .filter((entry) => entry && typeof entry.userId === 'string')
        .slice(0, 25),
      openQuestions: (patch.openQuestions ?? current?.openQuestions ?? [])
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => truncate(entry, 200))
        .slice(0, 10),
      emotionalTemperature:
        patch.emotionalTemperature && TEMPERATURES.has(patch.emotionalTemperature)
          ? patch.emotionalTemperature
          : current?.emotionalTemperature ?? 'neutral',
      updatedAt: now,
      expiresAt: now + ttlMinutes * 60_000,
    };
    this.db
      .prepare(
        `INSERT INTO human_state(key, payload, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
      )
      .run(`focus:${channelId}`, JSON.stringify(next), now);
    return next;
  }

  rememberMoment(input: {
    userId: string;
    guildId?: string;
    channelId?: string;
    kind?: HumanMemoryKind;
    text: string;
    emotion?: string;
    salience?: number;
    source?: string;
    ttlDays?: number;
  }): SalientMemory {
    const now = Date.now();
    const kind = input.kind && MEMORY_KINDS.has(input.kind) ? input.kind : 'moment';
    const memory: SalientMemory = {
      id: newId('human'),
      userId: input.userId,
      ...(input.guildId ? { guildId: input.guildId } : {}),
      ...(input.channelId ? { channelId: input.channelId } : {}),
      kind,
      text: truncate(input.text.replace(/\s+/g, ' ').trim(), 500),
      ...(input.emotion ? { emotion: truncate(input.emotion, 80) } : {}),
      salience: clamp(input.salience ?? 0.6),
      ...(input.source ? { source: truncate(input.source, 80) } : {}),
      createdAt: now,
      ...(input.ttlDays && input.ttlDays > 0
        ? { expiresAt: now + Math.min(3650, input.ttlDays) * 86_400_000 }
        : {}),
    };
    this.db
      .prepare(
        `INSERT INTO human_memories(
           id, user_id, guild_id, channel_id, kind, text, emotion, salience, source,
           created_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        memory.id,
        memory.userId,
        memory.guildId ?? null,
        memory.channelId ?? null,
        memory.kind,
        memory.text,
        memory.emotion ?? null,
        memory.salience,
        memory.source ?? null,
        memory.createdAt,
        memory.expiresAt ?? null,
      );
    this.pruneMemories(input.userId, input.guildId ?? '');
    return memory;
  }

  recallMoments(input: {
    userId?: string;
    guildId?: string;
    query?: string;
    limit?: number;
    includeExpired?: boolean;
  } = {}): SalientMemory[] {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (input.userId) {
      conditions.push('user_id = ?');
      params.push(input.userId);
    }
    if (input.guildId !== undefined) {
      conditions.push("ifnull(guild_id, '') = ?");
      params.push(input.guildId);
    }
    if (input.query?.trim()) {
      conditions.push('text LIKE ?');
      params.push(`%${input.query.trim().slice(0, 100)}%`);
    }
    if (!input.includeExpired) {
      conditions.push('(expires_at IS NULL OR expires_at > ?)');
      params.push(Date.now());
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM human_memories ${where}
         ORDER BY salience DESC, created_at DESC LIMIT ?`,
      )
      .all(...params, Math.max(1, Math.min(30, input.limit ?? 8))) as Array<{
      id: string;
      user_id: string;
      guild_id: string | null;
      channel_id: string | null;
      kind: string;
      text: string;
      emotion: string | null;
      salience: number;
      source: string | null;
      created_at: number;
      last_used_at: number | null;
      expires_at: number | null;
    }>;
    const memories = rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      ...(row.guild_id ? { guildId: row.guild_id } : {}),
      ...(row.channel_id ? { channelId: row.channel_id } : {}),
      kind: row.kind as HumanMemoryKind,
      text: row.text,
      ...(row.emotion ? { emotion: row.emotion } : {}),
      salience: row.salience,
      ...(row.source ? { source: row.source } : {}),
      createdAt: row.created_at,
      ...(row.last_used_at ? { lastUsedAt: row.last_used_at } : {}),
      ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
    }));
    if (memories.length > 0) {
      const now = Date.now();
      const update = this.db.prepare('UPDATE human_memories SET last_used_at = ? WHERE id = ?');
      for (const memory of memories) update.run(now, memory.id);
    }
    return memories;
  }

  noteThought(input: {
    guildId?: string;
    channelId?: string;
    userId?: string;
    text: string;
    motive?: string;
  }): HumanThought {
    const thought: HumanThought = {
      id: newId('thought'),
      ...(input.guildId ? { guildId: input.guildId } : {}),
      ...(input.channelId ? { channelId: input.channelId } : {}),
      ...(input.userId ? { userId: input.userId } : {}),
      text: truncate(input.text.replace(/\s+/g, ' ').trim(), 500),
      ...(input.motive ? { motive: truncate(input.motive, 200) } : {}),
      status: 'pending',
      createdAt: Date.now(),
    };
    this.db
      .prepare(
        `INSERT INTO human_thoughts(
           id, guild_id, channel_id, user_id, text, motive, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        thought.id,
        thought.guildId ?? null,
        thought.channelId ?? null,
        thought.userId ?? null,
        thought.text,
        thought.motive ?? null,
        thought.createdAt,
      );
    return thought;
  }

  listThoughts(input: {
    guildId?: string;
    userId?: string;
    status?: 'pending' | 'shared' | 'discarded';
    limit?: number;
  } = {}): HumanThought[] {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (input.guildId !== undefined) {
      conditions.push("ifnull(guild_id, '') = ?");
      params.push(input.guildId);
    }
    if (input.userId) {
      conditions.push('user_id = ?');
      params.push(input.userId);
    }
    if (input.status) {
      conditions.push('status = ?');
      params.push(input.status);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM human_thoughts ${where} ORDER BY created_at DESC LIMIT ?`,
      )
      .all(...params, Math.max(1, Math.min(30, input.limit ?? 8))) as Array<{
      id: string;
      guild_id: string | null;
      channel_id: string | null;
      user_id: string | null;
      text: string;
      motive: string | null;
      status: string;
      created_at: number;
      shared_at: number | null;
    }>;
    return rows.map((row) => ({
      id: row.id,
      ...(row.guild_id ? { guildId: row.guild_id } : {}),
      ...(row.channel_id ? { channelId: row.channel_id } : {}),
      ...(row.user_id ? { userId: row.user_id } : {}),
      text: row.text,
      ...(row.motive ? { motive: row.motive } : {}),
      status: row.status as HumanThought['status'],
      createdAt: row.created_at,
      ...(row.shared_at ? { sharedAt: row.shared_at } : {}),
    }));
  }

  markThought(id: string, status: HumanThought['status']): boolean {
    const result = this.db
      .prepare('UPDATE human_thoughts SET status = ?, shared_at = ? WHERE id = ?')
      .run(status, status === 'shared' ? Date.now() : null, id);
    return result.changes > 0;
  }

  saveReflection(input: {
    guildId?: string;
    summary: string;
    insights?: string[];
  }): HumanReflection {
    const reflection: HumanReflection = {
      id: newId('reflect'),
      ...(input.guildId ? { guildId: input.guildId } : {}),
      day: dayKey(new Date(), this.timezone),
      summary: truncate(input.summary.replace(/\s+/g, ' ').trim(), 1_500),
      insights: (input.insights ?? [])
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => truncate(entry, 240))
        .slice(0, 12),
      createdAt: Date.now(),
    };
    this.db
      .prepare(
        `INSERT INTO human_reflections(id, guild_id, day, summary, insights, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        reflection.id,
        reflection.guildId ?? null,
        reflection.day,
        reflection.summary,
        JSON.stringify(reflection.insights),
        reflection.createdAt,
      );
    return reflection;
  }

  recentReflections(guildId = '', limit = 5): HumanReflection[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM human_reflections WHERE ifnull(guild_id, '') = ?
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(guildId, Math.max(1, Math.min(20, limit))) as Array<{
      id: string;
      guild_id: string | null;
      day: string;
      summary: string;
      insights: string | null;
      created_at: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      ...(row.guild_id ? { guildId: row.guild_id } : {}),
      day: row.day,
      summary: row.summary,
      insights: parseJson<string[]>(row.insights ?? undefined, []),
      createdAt: row.created_at,
    }));
  }

  summary(input: {
    guildId?: string;
    channelId?: string;
    userId?: string;
    /** Canales del servidor cuyo contenido se puede citar desde el canal actual. */
    visibleChannelIds?: ReadonlySet<string>;
  }): HumanSummary {
    const guildId = input.guildId ?? '';
    const self = this.getSelf(guildId);
    // En un servidor, un momento guardado en otro canal solo entra si ese
    // canal es visible desde el actual; sin conjunto, solo el canal actual.
    const memories = input.userId
      ? this.recallMoments({
          userId: input.userId,
          guildId: input.guildId ?? '',
          limit: guildId ? 30 : 6,
        })
          .filter(
            (memory) =>
              !guildId ||
              !memory.channelId ||
              memory.channelId === input.channelId ||
              input.visibleChannelIds?.has(memory.channelId) === true,
          )
          .slice(0, 6)
      : [];
    const thoughts = this.listThoughts({
      guildId: input.guildId ?? '',
      status: 'pending',
      limit: 12,
    }).filter(
      (thought) =>
        !thought.userId ||
        thought.userId === input.userId ||
        (input.channelId !== undefined && thought.channelId === input.channelId),
    );
    return {
      self: {
        energy: Number(self.energy.toFixed(2)),
        availability: self.availability,
        availabilityNote: self.availabilityNote,
        moodNote: self.moodNote,
        tastes: self.tastes.slice(0, 6),
        projects: self.projects.slice(0, 6),
        boundaries: self.boundaries.slice(0, 6),
      },
      focus: input.channelId ? this.getFocus(input.channelId) : null,
      memories: memories.map((memory) => ({
        kind: memory.kind,
        text: memory.text,
        ...(memory.emotion ? { emotion: memory.emotion } : {}),
        salience: Number(memory.salience.toFixed(2)),
      })),
      thoughts: thoughts.slice(0, 6).map((thought) => ({
        id: thought.id,
        text: thought.text,
        ...(thought.motive ? { motive: thought.motive } : {}),
      })),
    };
  }

  stats(guildId = ''): {
    memories: number;
    pendingThoughts: number;
    reflections: number;
    energy: number;
    availability: HumanAvailability;
  } {
    const memories = (
      this.db
        .prepare("SELECT COUNT(*) AS count FROM human_memories WHERE ifnull(guild_id, '') = ?")
        .get(guildId) as { count: number }
    ).count;
    const pendingThoughts = (
      this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM human_thoughts WHERE ifnull(guild_id, '') = ? AND status = 'pending'",
        )
        .get(guildId) as { count: number }
    ).count;
    const reflections = (
      this.db
        .prepare("SELECT COUNT(*) AS count FROM human_reflections WHERE ifnull(guild_id, '') = ?")
        .get(guildId) as { count: number }
    ).count;
    const self = this.getSelf(guildId);
    return {
      memories,
      pendingThoughts,
      reflections,
      energy: Number(self.energy.toFixed(2)),
      availability: self.availability,
    };
  }

  private saveSelf(guildId: string, state: SelfState): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO human_state(key, payload, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
      )
      .run(`self:${guildId}`, JSON.stringify({ ...state, updatedAt: now }), now);
  }

  private pruneMemories(userId: string, guildId: string): void {
    const count = (
      this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM human_memories WHERE user_id = ? AND ifnull(guild_id, '') = ?",
        )
        .get(userId, guildId) as { count: number }
    ).count;
    if (count <= 400) return;
    this.db
      .prepare(
        `DELETE FROM human_memories WHERE id IN (
           SELECT id FROM human_memories
           WHERE user_id = ? AND ifnull(guild_id, '') = ?
           ORDER BY salience ASC, created_at ASC LIMIT ?
         )`,
      )
      .run(userId, guildId, count - 400);
  }
}
