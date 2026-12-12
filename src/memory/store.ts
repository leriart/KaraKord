import type { Db } from './db.js';
import { stripResidualDirectives } from '../actions/toolDirectives.js';
import {
  blobToVector,
  cosine,
  vectorToBlob,
  type EmbeddingResult,
  type EmbeddingService,
} from './embeddings.js';
import { factText, type ExtractedFact, type FactPredicate } from './facts.js';
import { SocialMemory } from './social.js';
import { dayKey, newId } from '../util/ids.js';
import { normalize, tokenize, truncate } from '../util/text.js';

export type ChannelPolicy = 'social' | 'on-topic' | 'off';
export type FactScope = 'guild' | 'dm' | 'user';
export type RecallScope = 'guild' | 'dm' | 'all';

export interface ChannelRecord {
  id: string;
  guildId?: string;
  name?: string;
  policy: ChannelPolicy;
  lastReplyAt?: number;
  lastChimeAt?: number;
  lastReactAt?: number;
  replies: number;
  chimes: number;
  reactions: number;
  costCents: number;
}

export interface UserRecord {
  id: string;
  username: string;
  displayName?: string;
  firstSeen: number;
  lastSeen: number;
  notes?: string;
}

export interface GuildRecord {
  id: string;
  name?: string;
  icon?: string;
  memberCount?: number;
  joinedAt: number;
  updatedAt: number;
}

export interface MessageInput {
  id: string;
  channelId: string;
  guildId?: string;
  userId: string;
  authorName?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  isDm?: boolean;
  createdAt?: number;
  tokensIn?: number;
  tokensOut?: number;
  costCents?: number;
  /** Mensaje al que responde, si es una respuesta. */
  replyToId?: string;
  /** Superficie donde se dijo; permite separar voz de texto sin ambigüedad. */
  surface?: 'text' | 'voice' | 'dm';
  /** Adjuntos reales del mensaje. */
  attachments?: MessageAttachment[];
}

export interface MessageRecord {
  id: string;
  channelId: string;
  guildId?: string;
  userId: string;
  authorName?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: number;
  isDm: boolean;
  /** Superficie donde se dijo: texto, voz o MD. */
  surface?: 'text' | 'voice' | 'dm';
  /** Mensaje al que responde, si es una respuesta. */
  replyToId?: string;
  /** Adjuntos reales del mensaje (imagen, gif, sticker, audio, archivo). */
  attachments?: MessageAttachment[];
}

/** Adjunto tal como se vería en Discord. */
export interface MessageAttachment {
  kind: 'image' | 'gif' | 'sticker' | 'audio' | 'video' | 'file';
  url: string;
  name?: string;
  mime?: string;
  /** Id del dibujo de la galería, si salió de ahí. */
  imageId?: string;
  durationMs?: number;
}

export interface FactRecord {
  id: string;
  subjectId: string;
  subjectName?: string;
  predicate: FactPredicate;
  object: string;
  text: string;
  confidence: number;
  source: string;
  scope: FactScope;
  channelId?: string;
  originMessageId?: string;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
}

export interface EpisodeRecord {
  id: string;
  channelId: string;
  guildId?: string;
  day: string;
  summary: string;
  topics: string[];
  messageCount: number;
  createdAt: number;
}

/** Quién estuvo en una llamada de voz; el nombre es cosmético. */
export interface VoiceCallParticipant {
  id: string;
  name?: string;
}

/** Cabecera consultable de una llamada de voz. */
export interface VoiceCallRecord {
  id: string;
  guildId: string;
  channelId: string;
  startedAt: number;
  endedAt?: number;
  participants: VoiceCallParticipant[];
  summary?: string;
  topics: string[];
  messageCount: number;
}

export interface RecallHit {
  kind: 'fact' | 'message' | 'episode' | 'person';
  id: string;
  text: string;
  score: number;
  confidence: number;
  scope: string;
  subjectId?: string;
  channelId?: string;
  createdAt: number;
}

export interface OpenThread {
  id: string;
  guildId: string;
  userId?: string;
  channelId?: string;
  text: string;
  dueAt?: number;
  status: 'open' | 'closed';
  createdAt: number;
}

function mapThread(row: Record<string, unknown>): OpenThread {
  return {
    id: String(row.id),
    guildId: String(row.guild_id),
    ...(row.user_id ? { userId: String(row.user_id) } : {}),
    ...(row.channel_id ? { channelId: String(row.channel_id) } : {}),
    text: String(row.text),
    ...(row.due_at ? { dueAt: Number(row.due_at) } : {}),
    status: row.status === 'closed' ? 'closed' : 'open',
    createdAt: Number(row.created_at),
  };
}

export interface BotMood {
  valence: number;
  energy: number;
  irritation: number;
  updatedAt: number;
}

export type MoodSignal = 'playful' | 'warm' | 'tense' | 'serious' | 'neutral';


interface CharacterRow {
  id: string;
  scope: string;
  name: string;
  aliases: string;
  traits: string;
  reference_url: string | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
}

export interface CharacterRecord {
  id: string;
  scope: string;
  name: string;
  aliases: string[];
  traits: string;
  referenceUrl?: string;
  createdBy?: string;
  createdAt: number;
  updatedAt: number;
}

function mapCharacter(row: CharacterRow): CharacterRecord {
  let aliases: string[] = [];
  try {
    const parsed = JSON.parse(row.aliases) as unknown;
    if (Array.isArray(parsed)) aliases = parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    aliases = [];
  }
  return {
    id: row.id,
    scope: row.scope,
    name: row.name,
    aliases,
    traits: row.traits,
    ...(row.reference_url ? { referenceUrl: row.reference_url } : {}),
    ...(row.created_by ? { createdBy: row.created_by } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]]/g, '\$&');
}

export interface GuildPersonaOverrides {
  name?: string;
  nickname?: string;
  tone?: string;
  systemPrompt?: string;
  language?: 'es' | 'en' | 'auto';
}

export interface RecallOptions {
  query: string;
  topK?: number;
  minConfidence?: number;
  scope: RecallScope;
  channelId?: string;
  guildId?: string;
  userId?: string;
  now?: number;
  /**
   * Si es `false`, se omite la búsqueda por embeddings y solo se usa texto/FTS
   * más relaciones. Por defecto `true` para no cambiar el comportamiento.
   */
  semantic?: boolean;
  /**
   * Mensajes que no deben volver como recuerdo: el que se está contestando
   * (ya guardado antes de responder) y los de su misma ráfaga. Sin esto el
   * mensaje se encuentra a sí mismo y parece que «ya lo dijeron antes».
   */
  excludeMessageIds?: readonly string[];
  /**
   * Canales cuya memoria puede entrar en este recall. Cuando se pasa, los
   * hechos y episodios con canal de origen fuera del conjunto se filtran en
   * SQL (antes del LIMIT). Sin la opción el comportamiento no cambia: la voz,
   * el dashboard y la evaluación siguen consultando como siempre.
   */
  visibleChannelIds?: ReadonlySet<string> | readonly string[];
}

export interface RecallResult {
  hits: RecallHit[];
  context: string;
  tokensUsed: number;
}

export interface AuditInput {
  actor?: string;
  action: string;
  target?: string;
  detail?: unknown;
  ip?: string;
  createdAt?: number;
}

export interface CostInput {
  day?: string;
  channelId?: string;
  kind: string;
  tokensIn?: number;
  tokensOut?: number;
  costCents: number;
  createdAt?: number;
}

export interface DmConversation {
  channelId: string;
  partnerId: string;
  partnerName?: string;
  messages: number;
  lastAt: number;
  lastRole: 'user' | 'assistant';
  lastPreview: string;
}

/**
 * `sending` es el estado intermedio del compare-and-set: una sola aprobación
 * puede reclamar la solicitud y enviar el MD. La reserva solo caduca para
 * recuperar el trabajo de un proceso muerto entre el claim y el envío; por eso
 * el lease es deliberadamente largo (10 min), muy por encima de cualquier envío
 * real de Discord, y una negativa durante `sending` no puede volver a reclamar
 * la solicitud ni fingir que se canceló.
 */
export type DmApprovalStatus = 'pending' | 'sending' | 'sent' | 'denied' | 'failed';

/** Vigencia de la reserva `sending`; solo para recuperar claims huérfanos. */
export const DM_APPROVAL_LEASE_MS = 10 * 60_000;

export interface DmApproval {
  id: string;
  targetUserId: string;
  targetName?: string;
  content: string;
  reason?: string;
  sourceChannelId?: string;
  sourceGuildId?: string;
  requestMessageId?: string;
  status: DmApprovalStatus;
  createdAt: number;
  resolvedAt?: number;
  resolvedBy?: string;
  error?: string;
}

export interface MemoryStats {
  users: number;
  channels: number;
  messages: number;
  facts: number;
  episodes: number;
  replies: number;
  chimes: number;
  reactions: number;
  costTodayCents: number;
}

interface FactRow {
  id: string;
  subject_id: string;
  subject_name: string | null;
  predicate: string;
  object: string;
  text: string;
  confidence: number;
  source: string;
  scope: string;
  channel_id: string | null;
  origin_message_id: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
}

interface MessageRow {
  id: string;
  channel_id: string;
  guild_id: string | null;
  user_id: string;
  author_name: string | null;
  role: string;
  content: string;
  created_at: number;
  is_dm: number;
  surface?: string | null;
  reply_to_id?: string | null;
  attachments?: string | null;
}

interface ChannelRow {
  id: string;
  guild_id: string | null;
  name: string | null;
  policy: string;
  last_reply_at: number | null;
  last_chime_at: number | null;
  last_react_at: number | null;
  replies: number;
  chimes: number;
  reactions: number;
  cost_cents: number;
}

interface EpisodeRow {
  id: string;
  channel_id: string;
  guild_id: string | null;
  day: string;
  summary: string;
  topics: string | null;
  message_count: number;
  created_at: number;
}

interface VoiceCallRow {
  id: string;
  guild_id: string;
  channel_id: string;
  started_at: number;
  ended_at: number | null;
  participants: string | null;
  summary: string | null;
  topics: string | null;
  message_count: number;
  created_at: number;
  updated_at: number;
}

export interface MemoryStoreOptions {
  defaultPolicies?: Record<string, ChannelPolicy>;
  socialChannels?: ReadonlySet<string>;
  ignoredChannels?: ReadonlySet<string>;
  timezone?: string;
}

export interface UserDataDeletionScope {
  /**
   * Si se indica, el borrado se limita a ese servidor: mensajes del guild,
   * hechos de sus canales (y los globales aprendidos allí), perfil, relación,
   * compromisos, bromas, feedback, iniciativa, estado humano y resúmenes de los
   * canales donde participó. Sin `guildId` el borrado es global (todas partes,
   * incluidos MD), como usa el dashboard.
   */
  guildId?: string;
}

export interface UserDataDeletionResult {
  messages: number;
  facts: number;
  relations: number;
  profiles: number;
  commitments: number;
  feedback: number;
  jokes: number;
  humanMemories: number;
  humanThoughts: number;
  initiative: number;
  dmApprovals: number;
  socialEvents: number;
  jobs: number;
  episodes: number;
  /** Llamadas de voz donde la persona figuraba como participante. */
  voiceCalls: number;
}

export class MemoryStore {
  readonly timezone: string;
  private readonly social: SocialMemory;

  constructor(
    private readonly db: Db,
    private readonly embeddings: EmbeddingService,
    private readonly options: MemoryStoreOptions = {},
  ) {
    this.timezone = options.timezone ?? 'UTC';
    this.social = new SocialMemory(db, { timezone: this.timezone });
  }

  // ------------------------------------------------------------------ users

  ensureUser(id: string, username: string, displayName?: string, now = Date.now()): UserRecord {
    const existing = this.getUser(id);
    if (existing) {
      this.db
        .prepare('UPDATE users SET username = ?, display_name = ?, last_seen = ? WHERE id = ?')
        .run(username, displayName ?? existing.displayName ?? null, now, id);
      return { ...existing, username, displayName: displayName ?? existing.displayName, lastSeen: now };
    }
    this.db
      .prepare(
        'INSERT INTO users(id, username, display_name, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, username, displayName ?? null, now, now);
    return { id, username, displayName, firstSeen: now, lastSeen: now };
  }

  getUser(id: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT id, username, display_name, first_seen, last_seen, notes FROM users WHERE id = ?')
      .get(id) as
      | {
          id: string;
          username: string;
          display_name: string | null;
          first_seen: number;
          last_seen: number;
          notes: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name ?? undefined,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      notes: row.notes ?? undefined,
    };
  }

  listUsers(limit = 100, guildId?: string): UserRecord[] {
    if (guildId) {
      const rows = this.db
        .prepare(
          `SELECT u.*, MAX(m.created_at) AS guild_last_seen
           FROM users u JOIN messages m ON m.user_id = u.id
           WHERE m.guild_id = ? AND m.role = 'user'
           GROUP BY u.id
           ORDER BY guild_last_seen DESC LIMIT ?`,
        )
        .all(guildId, limit) as Array<Record<string, unknown>>;
      return rows.map((row) => ({
        id: String(row.id),
        username: String(row.username),
        displayName: row.display_name ? String(row.display_name) : undefined,
        firstSeen: Number(row.first_seen),
        lastSeen: Number(row.guild_last_seen ?? row.last_seen),
        notes: row.notes ? String(row.notes) : undefined,
      }));
    }
    const rows = this.db
      .prepare('SELECT * FROM users ORDER BY last_seen DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      username: String(row.username),
      displayName: row.display_name ? String(row.display_name) : undefined,
      firstSeen: Number(row.first_seen),
      lastSeen: Number(row.last_seen),
      notes: row.notes ? String(row.notes) : undefined,
    }));
  }

  setUserNotes(userId: string, notes: string): void {
    this.db.prepare('UPDATE users SET notes = ? WHERE id = ?').run(notes, userId);
  }

  // ------------------------------------------------------------------- mood

  /** Estado de ánimo persistente del bot por servidor, con decaimiento suave. */
  getMood(guildId: string, now = Date.now()): BotMood {
    const baseline = { valence: 0.5, energy: 0.5, irritation: 0.1 };
    const row = this.db
      .prepare('SELECT * FROM bot_mood WHERE guild_id = ?')
      .get(guildId) as
      | { valence: number; energy: number; irritation: number; updated_at: number }
      | undefined;
    if (!row) return { ...baseline, updatedAt: now };
    const elapsed = Math.max(0, now - row.updated_at);
    const factor = Math.pow(0.5, elapsed / (6 * 60 * 60 * 1_000));
    const decay = (value: number, base: number) => base + (value - base) * factor;
    return {
      valence: decay(row.valence, baseline.valence),
      energy: decay(row.energy, baseline.energy),
      irritation: decay(row.irritation, baseline.irritation),
      updatedAt: now,
    };
  }

  nudgeMood(guildId: string, signal: MoodSignal, now = Date.now()): BotMood {
    const current = this.getMood(guildId, now);
    const deltas: Record<MoodSignal, { valence: number; energy: number; irritation: number }> = {
      playful: { valence: 0.04, energy: 0.05, irritation: -0.02 },
      warm: { valence: 0.06, energy: 0.02, irritation: -0.04 },
      tense: { valence: -0.08, energy: 0.03, irritation: 0.12 },
      serious: { valence: -0.01, energy: -0.02, irritation: 0.01 },
      neutral: { valence: 0, energy: 0.01, irritation: 0 },
    };
    const delta = deltas[signal];
    const clamp = (value: number) => Math.max(0, Math.min(1, value));
    const next: BotMood = {
      valence: clamp(current.valence + delta.valence),
      energy: clamp(current.energy + delta.energy),
      irritation: clamp(current.irritation + delta.irritation),
      updatedAt: now,
    };
    this.db
      .prepare(
        `INSERT INTO bot_mood(guild_id, valence, energy, irritation, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(guild_id) DO UPDATE SET
           valence = excluded.valence, energy = excluded.energy,
           irritation = excluded.irritation, updated_at = excluded.updated_at`,
      )
      .run(guildId, next.valence, next.energy, next.irritation, now);
    return next;
  }


  // --------------------------------------------------------------- personajes

  saveCharacter(input: {
    scope: string;
    name: string;
    traits: string;
    aliases?: string[];
    referenceUrl?: string;
    createdBy?: string;
  }): CharacterRecord {
    const now = Date.now();
    const scope = input.scope.trim();
    const name = input.name.trim().slice(0, 60);
    const traits = input.traits.trim().slice(0, 1_200);
    const aliases = (input.aliases ?? []).map((alias) => alias.trim()).filter(Boolean).slice(0, 8);
    const row = this.db
      .prepare('SELECT * FROM characters WHERE scope = ? AND name = ?')
      .get(scope, name) as CharacterRow | undefined;
    const id = row?.id ?? newId('char');
    if (row) {
      this.db
        .prepare(
          `UPDATE characters SET traits = ?, aliases = ?, reference_url = COALESCE(?, reference_url),
             updated_at = ? WHERE id = ?`,
        )
        .run(traits, JSON.stringify(aliases), input.referenceUrl ?? null, now, id);
    } else {
      this.db
        .prepare(
          `INSERT INTO characters(id, scope, name, aliases, traits, reference_url, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          scope,
          name,
          JSON.stringify(aliases),
          traits,
          input.referenceUrl ?? null,
          input.createdBy ?? null,
          now,
          now,
        );
    }
    return this.getCharacter(scope, name) as CharacterRecord;
  }

  getCharacter(scope: string, name: string): CharacterRecord | null {
    const row = this.db
      .prepare('SELECT * FROM characters WHERE scope = ? AND name = ? COLLATE NOCASE')
      .get(scope, name) as CharacterRow | undefined;
    return row ? mapCharacter(row) : null;
  }

  listCharacters(scope: string): CharacterRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM characters WHERE scope = ? ORDER BY updated_at DESC')
      .all(scope) as CharacterRow[];
    return rows.map(mapCharacter);
  }

  /** Personajes nombrados en un texto (por nombre o alias). */
  charactersInText(scope: string, text: string): CharacterRecord[] {
    const folded = text.toLowerCase();
    return this.listCharacters(scope).filter((character) => {
      const names = [character.name, ...character.aliases];
      return names.some((candidate) => {
        const needle = candidate.toLowerCase().trim();
        if (needle.length < 2) return false;
        return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}([^\\p{L}\\p{N}]|$)`, 'u').test(
          folded,
        );
      });
    });
  }

  // ---------------------------------------------------------- guild personas

  getGuildPersona(guildId: string): GuildPersonaOverrides | null {
    const row = this.db
      .prepare('SELECT * FROM guild_personas WHERE guild_id = ?')
      .get(guildId) as
      | {
          name: string | null;
          nickname: string | null;
          tone: string | null;
          system_prompt: string | null;
          language: string | null;
        }
      | undefined;
    if (!row) return null;
    const language =
      row.language === 'es' || row.language === 'en' || row.language === 'auto'
        ? row.language
        : undefined;
    return {
      name: row.name ?? undefined,
      nickname: row.nickname ?? undefined,
      tone: row.tone ?? undefined,
      systemPrompt: row.system_prompt ?? undefined,
      language,
    };
  }

  setGuildPersona(guildId: string, patch: GuildPersonaOverrides): GuildPersonaOverrides {
    const existing = this.getGuildPersona(guildId) ?? {};
    const merged = { ...existing, ...patch };
    this.db
      .prepare(
        `INSERT INTO guild_personas(guild_id, name, nickname, tone, system_prompt, language, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(guild_id) DO UPDATE SET
           name = excluded.name, nickname = excluded.nickname, tone = excluded.tone,
           system_prompt = excluded.system_prompt, language = excluded.language,
           updated_at = excluded.updated_at`,
      )
      .run(
        guildId,
        merged.name ?? null,
        merged.nickname ?? null,
        merged.tone ?? null,
        merged.systemPrompt ?? null,
        merged.language ?? null,
        Date.now(),
      );
    return merged;
  }

  // --------------------------------------------------------------- channels

  ensureChannel(id: string, guildId?: string, name?: string, now = Date.now()): ChannelRecord {
    const existing = this.getChannel(id);
    if (!existing) {
      const policy: ChannelPolicy = this.options.ignoredChannels?.has(id)
        ? 'off'
        : this.options.socialChannels?.has(id)
          ? 'social'
          : 'on-topic';
      this.db
        .prepare(
          `INSERT INTO channels(id, guild_id, name, policy, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO NOTHING`,
        )
        .run(id, guildId ?? null, name ?? null, policy, now);
      return this.getChannel(id) as ChannelRecord;
    }
    if ((guildId && guildId !== existing.guildId) || (name && name !== existing.name)) {
      this.db
        .prepare('UPDATE channels SET guild_id = ?, name = ?, updated_at = ? WHERE id = ?')
        .run(guildId ?? existing.guildId ?? null, name ?? existing.name ?? null, now, id);
      return this.getChannel(id) as ChannelRecord;
    }
    return existing;
  }

  getChannel(id: string): ChannelRecord | null {
    const row = this.db.prepare('SELECT * FROM channels WHERE id = ?').get(id) as
      | ChannelRow
      | undefined;
    return row ? mapChannel(row) : null;
  }

  listChannels(limit = 200, guildId?: string): ChannelRecord[] {
    const rows = guildId
      ? (this.db
          .prepare('SELECT * FROM channels WHERE guild_id = ? ORDER BY updated_at DESC LIMIT ?')
          .all(guildId, limit) as ChannelRow[])
      : (this.db.prepare('SELECT * FROM channels ORDER BY updated_at DESC LIMIT ?').all(limit) as ChannelRow[]);
    return rows.map(mapChannel);
  }

  upsertGuild(
    id: string,
    name?: string,
    icon?: string | null,
    memberCount?: number | null,
    now = Date.now(),
  ): void {
    this.db
      .prepare(
        `INSERT INTO guilds(id, name, icon, member_count, joined_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = COALESCE(excluded.name, guilds.name),
           icon = COALESCE(excluded.icon, guilds.icon),
           member_count = COALESCE(excluded.member_count, guilds.member_count),
           updated_at = excluded.updated_at`,
      )
      .run(id, name ?? null, icon ?? null, memberCount ?? null, now, now);
  }

  getGuild(id: string): GuildRecord | null {
    const row = this.db.prepare('SELECT * FROM guilds WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      name: row.name ? String(row.name) : undefined,
      icon: row.icon ? String(row.icon) : undefined,
      memberCount: row.member_count === null || row.member_count === undefined ? undefined : Number(row.member_count),
      joinedAt: Number(row.joined_at),
      updatedAt: Number(row.updated_at),
    };
  }

  listGuilds(limit = 200): GuildRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM guilds ORDER BY updated_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      name: row.name ? String(row.name) : undefined,
      icon: row.icon ? String(row.icon) : undefined,
      memberCount: row.member_count === null || row.member_count === undefined ? undefined : Number(row.member_count),
      joinedAt: Number(row.joined_at),
      updatedAt: Number(row.updated_at),
    }));
  }

  listGuildIds(): string[] {
    const rows = this.db
      .prepare(
        `SELECT id FROM guilds
         UNION
         SELECT guild_id AS id FROM channels WHERE guild_id IS NOT NULL
         UNION
         SELECT guild_id AS id FROM messages WHERE guild_id IS NOT NULL`,
      )
      .all() as Array<{ id: string }>;
    return [...new Set(rows.map((row) => String(row.id)))];
  }

  lastActivity(guildId?: string): number | undefined {
    const row = guildId
      ? (this.db.prepare('SELECT MAX(created_at) AS last FROM messages WHERE guild_id = ?').get(guildId) as
          | { last: number | null }
          | undefined)
      : (this.db.prepare('SELECT MAX(created_at) AS last FROM messages').get() as
          | { last: number | null }
          | undefined);
    return row?.last ?? undefined;
  }

  setChannelPolicy(id: string, policy: ChannelPolicy): void {
    this.db
      .prepare(
        `INSERT INTO channels(id, policy, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET policy = excluded.policy, updated_at = excluded.updated_at`,
      )
      .run(id, policy, Date.now());
  }

  markReply(channelId: string, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO channels(id, last_reply_at, replies, updated_at) VALUES (?, ?, 1, ?)
         ON CONFLICT(id) DO UPDATE SET last_reply_at = excluded.last_reply_at,
           replies = channels.replies + 1, updated_at = excluded.updated_at`,
      )
      .run(channelId, now, now);
  }

  markChime(channelId: string, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO channels(id, last_chime_at, chimes, updated_at) VALUES (?, ?, 1, ?)
         ON CONFLICT(id) DO UPDATE SET last_chime_at = excluded.last_chime_at,
           chimes = channels.chimes + 1, updated_at = excluded.updated_at`,
      )
      .run(channelId, now, now);
  }

  markReact(channelId: string, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO channels(id, last_react_at, reactions, updated_at) VALUES (?, ?, 1, ?)
         ON CONFLICT(id) DO UPDATE SET last_react_at = excluded.last_react_at,
           reactions = channels.reactions + 1, updated_at = excluded.updated_at`,
      )
      .run(channelId, now, now);
  }

  // --------------------------------------------------------------- messages

  /** Hilos que Neisa quiere retomar por su cuenta. */
  addThread(input: {
    guildId: string;
    text: string;
    userId?: string;
    channelId?: string;
    dueAt?: number;
  }): OpenThread {
    const thread: OpenThread = {
      id: newId('thread'),
      guildId: input.guildId,
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.channelId ? { channelId: input.channelId } : {}),
      text: input.text.slice(0, 500),
      ...(input.dueAt ? { dueAt: input.dueAt } : {}),
      status: 'open',
      createdAt: Date.now(),
    };
    this.db
      .prepare(
        `INSERT INTO open_threads(id, guild_id, user_id, channel_id, text, due_at, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
      )
      .run(
        thread.id,
        thread.guildId,
        thread.userId ?? null,
        thread.channelId ?? null,
        thread.text,
        thread.dueAt ?? null,
        thread.createdAt,
      );
    return thread;
  }

  listThreads(options: {
    guildId: string;
    userId?: string;
    status?: 'open' | 'closed';
    limit?: number;
  }): OpenThread[] {
    const conditions = ['guild_id = ?', 'status = ?'];
    const params: unknown[] = [options.guildId, options.status ?? 'open'];
    if (options.userId) {
      conditions.push('user_id = ?');
      params.push(options.userId);
    }
    params.push(Math.max(1, Math.min(50, options.limit ?? 20)));
    const rows = this.db
      .prepare(
        `SELECT * FROM open_threads WHERE ${conditions.join(' AND ')}
          ORDER BY COALESCE(due_at, created_at) ASC LIMIT ?`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(mapThread);
  }

  /** Hilos ya vencidos, para que la iniciativa los retome. */
  dueThreads(now = Date.now(), limit = 5): OpenThread[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM open_threads
          WHERE status = 'open' AND due_at IS NOT NULL AND due_at <= ?
          ORDER BY due_at ASC LIMIT ?`,
      )
      .all(now, Math.max(1, Math.min(20, limit))) as Array<Record<string, unknown>>;
    return rows.map(mapThread);
  }

  /** Busca en los hechos archivados; se pueden recuperar. */
  searchArchived(query: string, limit = 8): FactRecord[] {
    const term = query.trim();
    const capped = Math.max(1, Math.min(30, limit));
    const rows = (
      term
        ? this.db
            .prepare(
              `SELECT * FROM facts
                WHERE archived_at IS NOT NULL AND text LIKE ?
                ORDER BY archived_at DESC LIMIT ?`,
            )
            .all(`%${term}%`, capped)
        : this.db
            .prepare(
              'SELECT * FROM facts WHERE archived_at IS NOT NULL ORDER BY archived_at DESC LIMIT ?',
            )
            .all(capped)
    ) as FactRow[];
    return rows.map(mapFact);
  }

  /** Devuelve un hecho archivado a la memoria activa. */
  restoreArchived(id: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE facts SET archived_at = NULL, confidence = 0.3, updated_at = ?
          WHERE id = ? AND archived_at IS NOT NULL`,
      )
      .run(Date.now(), id);
    return result.changes > 0;
  }

  closeThread(id: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE open_threads SET status = 'closed', closed_at = ?
          WHERE id = ? AND status = 'open'`,
      )
      .run(Date.now(), id);
    return result.changes > 0;
  }

  recordMessage(input: MessageInput): boolean {
    const createdAt = input.createdAt ?? Date.now();
    // Ningún marcador interno entra al historial: si el modelo lo ve, lo imita.
    const content =
      typeof input.content === 'string' && input.content.includes('[[')
        ? stripResidualDirectives(input.content)
        : input.content;
    const result = this.db
      .prepare(
        `INSERT INTO messages(id, channel_id, guild_id, user_id, author_name, role, content,
           created_at, tokens_in, tokens_out, cost_cents, is_dm, surface, reply_to_id, attachments)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        input.id,
        input.channelId,
        input.guildId ?? null,
        input.userId,
        input.authorName ?? null,
        input.role,
        content,
        createdAt,
        input.tokensIn ?? 0,
        input.tokensOut ?? 0,
        input.costCents ?? 0,
        input.isDm ? 1 : 0,
        input.surface ?? (input.isDm ? 'dm' : 'text'),
        input.replyToId ?? null,
        input.attachments && input.attachments.length > 0
          ? JSON.stringify(input.attachments.slice(0, 8))
          : null,
      );
    if (result.changes > 0 && input.role === 'user') {
      this.ensureUser(input.userId, input.authorName ?? 'unknown', undefined, createdAt);
    }
    return result.changes > 0;
  }

  /** Actualiza el texto guardado (p. ej. con transcripciones o descripcion de adjuntos). */
  updateMessageContent(id: string, content: string): void {
    if (!content.trim()) return;
    this.db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, id);
  }

  /** Elimina un mensaje de la memoria (por ejemplo, si el autor lo borró). */
  deleteMessage(id: string): boolean {
    return this.db.transaction(() => {
      const result = this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
      this.db.prepare("DELETE FROM embeddings WHERE owner_type = 'message' AND owner_id = ?").run(id);
      return result.changes > 0;
    });
  }

  recentMessages(channelId: string, limit = 12): MessageRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE channel_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(channelId, Math.max(0, limit)) as MessageRow[];
    return rows.reverse().map(mapMessage);
  }

  /**
   * Chats con actividad (servidores y MD) para el panel, del más reciente al
   * más antiguo. Incluye el último mensaje y cuántos adjuntos hay guardados.
   */
  listChatSummaries(options: { guildId?: string; limit?: number; dmOnly?: boolean } = {}): Array<{
    channelId: string;
    guildId?: string;
    name?: string;
    isDm: boolean;
    messages: number;
    lastAt: number;
    lastRole: string;
    lastPreview: string;
  }> {
    const limit = Math.max(1, Math.min(500, options.limit ?? 200));
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (options.guildId) {
      conditions.push('m.guild_id = ?');
      params.push(options.guildId);
    }
    if (options.dmOnly) conditions.push('m.is_dm = 1');
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT m.channel_id AS channel_id, MAX(m.guild_id) AS guild_id, MAX(m.is_dm) AS is_dm,
                COUNT(*) AS messages, MAX(m.created_at) AS last_at, c.name AS name
           FROM messages m LEFT JOIN channels c ON c.id = m.channel_id
           ${where}
          GROUP BY m.channel_id ORDER BY last_at DESC LIMIT ?`,
      )
      .all(...params, limit) as Array<{
      channel_id: string;
      guild_id: string | null;
      is_dm: number;
      messages: number;
      last_at: number;
      name: string | null;
    }>;
    const lastStmt = this.db.prepare(
      'SELECT role, content FROM messages WHERE channel_id = ? ORDER BY created_at DESC LIMIT 1',
    );
    return rows.map((row) => {
      const last = lastStmt.get(row.channel_id) as { role: string; content: string } | undefined;
      return {
        channelId: row.channel_id,
        ...(row.guild_id ? { guildId: row.guild_id } : {}),
        ...(row.name ? { name: row.name } : {}),
        isDm: row.is_dm === 1,
        messages: row.messages,
        lastAt: row.last_at,
        lastRole: last?.role ?? 'user',
        lastPreview: (last?.content ?? '').replace(/\s+/g, ' ').slice(0, 140),
      };
    });
  }

  /** Página de mensajes de un chat: los `limit` anteriores a `before` (o los últimos). */
  messagesPage(channelId: string, options: { before?: number; limit?: number; query?: string } = {}): MessageRecord[] {
    const limit = Math.max(1, Math.min(300, options.limit ?? 80));
    const conditions = ['channel_id = ?'];
    const params: unknown[] = [channelId];
    if (typeof options.before === 'number' && Number.isFinite(options.before)) {
      conditions.push('created_at < ?');
      params.push(options.before);
    }
    if (options.query && options.query.trim()) {
      conditions.push("content LIKE ? ESCAPE '\\'");
      params.push(`%${options.query.trim().replace(/[\\%_]/g, (char) => '\\' + char)}%`);
    }
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as MessageRow[];
    return rows.reverse().map(mapMessage);
  }

  /**
   * Búsqueda de texto literal entre todos los chats (servidores y MD) para el
   * panel. Devuelve el mensaje con el nombre del canal y del servidor.
   */
  searchAllMessages(options: {
    query: string;
    guildId?: string;
    dmOnly?: boolean;
    before?: number;
    limit?: number;
  }): Array<MessageRecord & { channelName?: string }> {
    const term = options.query.trim();
    if (!term) return [];
    const limit = Math.max(1, Math.min(200, options.limit ?? 60));
    const conditions = ["m.content LIKE ? ESCAPE '\\'"];
    const params: unknown[] = [`%${term.replace(/[\\%_]/g, (char) => '\\' + char)}%`];
    if (options.guildId) {
      conditions.push('m.guild_id = ?');
      params.push(options.guildId);
    }
    if (options.dmOnly) conditions.push('m.is_dm = 1');
    if (typeof options.before === 'number' && Number.isFinite(options.before)) {
      conditions.push('m.created_at < ?');
      params.push(options.before);
    }
    const rows = this.db
      .prepare(
        `SELECT m.*, c.name AS channel_name FROM messages m LEFT JOIN channels c ON c.id = m.channel_id
          WHERE ${conditions.join(' AND ')} ORDER BY m.created_at DESC LIMIT ?`,
      )
      .all(...params, limit) as Array<MessageRow & { channel_name: string | null }>;
    return rows.map((row) => ({
      ...mapMessage(row),
      ...(row.channel_name ? { channelName: row.channel_name } : {}),
    }));
  }

  /** Todos los mensajes de un chat en orden cronológico (tope para exportar). */
  exportMessages(channelId: string, limit = 5000): MessageRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE channel_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(channelId, Math.max(1, Math.min(20_000, limit))) as MessageRow[];
    return rows.reverse().map(mapMessage);
  }

  /** Último mensaje de una persona en cualquier canal (servidor o MD). */
  lastMessageOfUser(userId: string, excludeId?: string): MessageRecord | null {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM messages m LEFT JOIN channels c ON c.id = m.channel_id
          WHERE m.user_id = ? AND m.role = 'user' AND COALESCE(c.policy, '') != 'off'
            AND (? IS NULL OR m.id != ?)
          ORDER BY m.created_at DESC LIMIT 1`,
      )
      .all(userId, excludeId ?? null, excludeId ?? null) as MessageRow[];
    return rows[0] ? mapMessage(rows[0]) : null;
  }

  /** MD que el propio bot envió desde `since`, con el nombre guardado del canal MD. */
  recentBotDms(
    since: number,
    limit = 10,
  ): Array<{ channelId: string; recipient?: string; content: string; createdAt: number }> {
    const rows = this.db
      .prepare(
        `SELECT m.channel_id AS channel_id, c.name AS name, m.content AS content, m.created_at AS created_at
           FROM messages m LEFT JOIN channels c ON c.id = m.channel_id
          WHERE m.is_dm = 1 AND m.role = 'assistant' AND m.created_at >= ?
          ORDER BY m.created_at DESC LIMIT ?`,
      )
      .all(since, Math.max(1, Math.min(50, limit))) as Array<{
      channel_id: string;
      name: string | null;
      content: string;
      created_at: number;
    }>;
    return rows.map((row) => ({
      channelId: row.channel_id,
      ...(row.name ? { recipient: row.name } : {}),
      content: row.content,
      createdAt: row.created_at,
    }));
  }

  /** Contexto reciente de todo el guild; útil para voz, donde el canal cambia. */
  recentGuildMessages(guildId: string, limit = 20): MessageRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM messages WHERE guild_id = ? AND is_dm = 0 ORDER BY created_at DESC LIMIT ?',
      )
      .all(guildId, Math.max(0, limit)) as MessageRow[];
    return rows.reverse().map(mapMessage);
  }

  /** Canales con mensajes desde `since`, con su guild y volumen. */
  activeChannelsSince(
    since: number,
    limit = 100,
  ): Array<{ channelId: string; guildId?: string; messages: number }> {
    const rows = this.db
      .prepare(
        `SELECT channel_id, guild_id, COUNT(*) AS messages
           FROM messages
          WHERE created_at >= ? AND is_dm = 0
          GROUP BY channel_id
          ORDER BY messages DESC
          LIMIT ?`,
      )
      .all(since, Math.max(1, limit)) as Array<{
      channel_id: string;
      guild_id?: string | null;
      messages: number;
    }>;
    return rows.map((row) => ({
      channelId: row.channel_id,
      ...(row.guild_id ? { guildId: row.guild_id } : {}),
      messages: row.messages,
    }));
  }

  /** Últimos mensajes dichos en canales de voz del guild. */
  recentVoiceMessages(guildId: string, limit = 40): MessageRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM messages WHERE guild_id = ? AND is_dm = 0 AND surface = 'voice' ORDER BY created_at DESC LIMIT ?",
      )
      .all(guildId, Math.max(0, limit)) as MessageRow[];
    return rows.reverse().map(mapMessage);
  }

  /** Últimos mensajes del DM más reciente de una persona (contexto privado). */
  recentDmMessages(userId: string, limit = 10): MessageRecord[] {
    const row = this.db
      .prepare(
        'SELECT channel_id FROM messages WHERE is_dm = 1 AND user_id = ? ORDER BY created_at DESC LIMIT 1',
      )
      .get(userId) as { channel_id: string } | undefined;
    return row ? this.recentMessages(row.channel_id, limit) : [];
  }

  /**
   * Conversaciones privadas (DM) agrupadas por canal, ordenadas por actividad.
   * Se usa en el dashboard para supervisar los mensajes directos del bot.
   */
  listDmConversations(botUserId: string, limit = 100): DmConversation[] {
    const rows = this.db
      .prepare(
        `SELECT channel_id, COUNT(*) AS messages, MAX(created_at) AS last_at
         FROM messages WHERE is_dm = 1
         GROUP BY channel_id ORDER BY last_at DESC LIMIT ?`,
      )
      .all(Math.max(1, Math.min(500, limit))) as Array<{
      channel_id: string;
      messages: number;
      last_at: number;
    }>;
    return rows.map((row) => {
      const partner = this.db
        .prepare(
          `SELECT user_id, author_name FROM messages
           WHERE channel_id = ? AND is_dm = 1 AND user_id <> ? AND role = 'user'
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(row.channel_id, botUserId) as
        | { user_id: string; author_name: string | null }
        | undefined;
      const last = this.db
        .prepare(
          'SELECT role, content FROM messages WHERE channel_id = ? AND is_dm = 1 ORDER BY created_at DESC LIMIT 1',
        )
        .get(row.channel_id) as { role: string; content: string } | undefined;
      return {
        channelId: row.channel_id,
        partnerId: partner?.user_id ?? '',
        partnerName: partner?.author_name ?? undefined,
        messages: row.messages,
        lastAt: row.last_at,
        lastRole: last?.role === 'assistant' ? 'assistant' : 'user',
        lastPreview: truncate((last?.content ?? '').replace(/\s+/g, ' ').trim(), 160),
      };
    });
  }

  /** Transcripción de una conversación privada, de la más vieja a la más nueva. */
  dmTranscript(channelId: string, limit = 200): MessageRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT *, rowid AS _rowid FROM messages WHERE channel_id = ? AND is_dm = 1
           ORDER BY created_at DESC, rowid DESC LIMIT ?
         ) ORDER BY created_at ASC, _rowid ASC`,
      )
      .all(channelId, Math.max(1, Math.min(1_000, limit))) as MessageRow[];
    return rows.map(mapMessage);
  }

  /** Crea una solicitud de MD pendiente de aprobación del owner. */
  createDmApproval(input: {
    targetUserId: string;
    targetName?: string;
    content: string;
    reason?: string;
    sourceChannelId?: string;
    sourceGuildId?: string;
  }): DmApproval {
    const createdAt = Date.now();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = newId().replace(/-/g, '').slice(0, 8);
      try {
        this.db
          .prepare(
            `INSERT INTO dm_approvals
               (id, target_user_id, target_name, content, reason, source_channel_id, source_guild_id, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
          )
          .run(
            id,
            input.targetUserId,
            input.targetName ?? null,
            input.content,
            input.reason ?? null,
            input.sourceChannelId ?? null,
            input.sourceGuildId ?? null,
            createdAt,
          );
        return this.getDmApproval(id) as DmApproval;
      } catch (error) {
        if (attempt === 4) throw error;
      }
    }
    throw new Error('no se pudo crear la solicitud de DM');
  }

  getDmApproval(id: string): DmApproval | null {
    const row = this.db
      .prepare('SELECT * FROM dm_approvals WHERE id = ? LIMIT 1')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapDmApproval(row) : null;
  }

  findDmApprovalByRequestMessage(messageId: string): DmApproval | null {
    const row = this.db
      .prepare(
        "SELECT * FROM dm_approvals WHERE request_message_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
      )
      .get(messageId) as Record<string, unknown> | undefined;
    return row ? mapDmApproval(row) : null;
  }

  listDmApprovals(status: DmApprovalStatus = 'pending', limit = 20): DmApproval[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM dm_approvals WHERE status = ? ORDER BY created_at DESC LIMIT ?',
      )
      .all(status, Math.max(1, Math.min(100, limit))) as Array<Record<string, unknown>>;
    return rows.map(mapDmApproval);
  }

  setDmApprovalRequestMessage(id: string, messageId: string): void {
    this.db
      .prepare('UPDATE dm_approvals SET request_message_id = ? WHERE id = ?')
      .run(messageId, id);
  }

  /**
   * Compare-and-set: mueve la solicitud de `pending` a `sending` para que solo
   * una aprobación (texto o botón) envíe el MD. Devuelve `false` si otra ya la
   * reclamó o si ya estaba resuelta. La reserva solo caduca tras
   * `DM_APPROVAL_LEASE_MS` (10 min), para recuperar un claim huérfano de un
   * proceso muerto sin permitir que un envío real se reenvíe.
   */
  claimDmApproval(id: string, leaseMs = DM_APPROVAL_LEASE_MS): boolean {
    const now = Date.now();
    const result = this.db
      .prepare(
        `UPDATE dm_approvals SET status = 'sending', resolved_at = ?
         WHERE id = ?
           AND (status = 'pending' OR (status = 'sending' AND ifnull(resolved_at, 0) < ?))`,
      )
      .run(now, id, now - Math.max(1_000, leaseMs));
    return result.changes > 0;
  }

  /**
   * Cierra una solicitud reclamada (`sending` → `sent`/`failed`). Conserva una
   * nota previa (por ejemplo una negativa que llegó tarde) si no se da `error`.
   */
  finalizeDmApproval(
    id: string,
    status: 'sent' | 'failed',
    resolvedBy: string,
    error?: string,
  ): boolean {
    const result = this.db
      .prepare(
        "UPDATE dm_approvals SET status = ?, resolved_at = ?, resolved_by = ?, error = coalesce(?, error) WHERE id = ? AND status = 'sending'",
      )
      .run(status, Date.now(), resolvedBy, error ?? null, id);
    return result.changes > 0;
  }

  /**
   * Registra una negativa que llega cuando el envío ya está en curso. No
   * cambia el estado ni cancela el MD (ya no se puede detener): deja una nota
   * para que el handler responda con honestidad. Devuelve `false` si la
   * solicitud ya no está en `sending`.
   */
  denyDmApprovalWhileSending(id: string, resolvedBy: string): boolean {
    const result = this.db
      .prepare(
        "UPDATE dm_approvals SET resolved_by = ?, error = ? WHERE id = ? AND status = 'sending'",
      )
      .run(resolvedBy, 'negativa pedida durante el envío; ya no se pudo detener', id);
    return result.changes > 0;
  }

  resolveDmApproval(
    id: string,
    status: Exclude<DmApprovalStatus, 'pending' | 'sending'>,
    resolvedBy: string,
    error?: string,
  ): boolean {
    const result = this.db
      .prepare(
        "UPDATE dm_approvals SET status = ?, resolved_at = ?, resolved_by = ?, error = ? WHERE id = ? AND status = 'pending'",
      )
      .run(status, Date.now(), resolvedBy, error ?? null, id);
    return result.changes > 0;
  }

  /** Mensajes escritos por una persona en cualquier servidor o DM. */
  recentUserMessages(
    userId: string,
    limit = 30,
    options: { excludeChannelId?: string; includeDms?: boolean } = {},
  ): MessageRecord[] {
    const conditions = ["user_id = ?", "role = 'user'"];
    const params: unknown[] = [userId];
    if (options.excludeChannelId) {
      conditions.push('channel_id <> ?');
      params.push(options.excludeChannelId);
    }
    if (options.includeDms === false) {
      conditions.push('is_dm = 0');
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM messages WHERE ${conditions.join(' AND ')}
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(...params, Math.max(0, limit)) as MessageRow[];
    return rows.reverse().map(mapMessage);
  }

  /** Busca mensajes escritos por una persona en todos sus canales y servidores. */
  searchUserMessages(userId: string, query: string, limit = 20): MessageRecord[] {
    const term = toFtsQuery(query);
    if (!term) return [];
    const capped = Math.max(1, Math.min(50, limit));
    try {
      const rows = this.db
        .prepare(
          `SELECT m.* FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
           WHERE messages_fts MATCH ? AND m.user_id = ? AND m.role = 'user'
           ORDER BY bm25(messages_fts) LIMIT ?`,
        )
        .all(term, userId, capped) as MessageRow[];
      return rows.map(mapMessage);
    } catch {
      return [];
    }
  }

  /** Canales donde el usuario habló recientemente, del más reciente al más viejo. */
  channelsForUser(
    userId: string,
    guildId: string,
    since: number,
    limit = 5,
  ): Array<{ channelId: string; lastAt: number }> {
    const rows = this.db
      .prepare(
        `SELECT channel_id, MAX(created_at) AS last_at
         FROM messages
         WHERE user_id = ? AND guild_id = ? AND role = 'user' AND created_at >= ?
         GROUP BY channel_id ORDER BY last_at DESC LIMIT ?`,
      )
      .all(userId, guildId, since, Math.max(1, Math.min(10, limit))) as Array<{
      channel_id: string;
      last_at: number;
    }>;
    return rows.map((row) => ({ channelId: row.channel_id, lastAt: row.last_at }));
  }

  /** Busca mensajes guardados por texto (FTS) dentro de un guild o canal. */
  searchMessages(
    query: string,
    options: { guildId?: string; channelId?: string; limit?: number } = {},
  ): MessageRecord[] {
    const term = toFtsQuery(query);
    if (!term) return [];
    const conditions = ['messages_fts MATCH ?'];
    const params: unknown[] = [term];
    if (options.channelId) {
      conditions.push('m.channel_id = ?');
      params.push(options.channelId);
    } else if (options.guildId) {
      conditions.push('m.guild_id = ?');
      params.push(options.guildId);
    }
    const limit = Math.max(1, Math.min(50, options.limit ?? 8));
    try {
      const rows = this.db
        .prepare(
          `SELECT m.* FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
           WHERE ${conditions.join(' AND ')} ORDER BY bm25(messages_fts) LIMIT ?`,
        )
        .all(...params, limit) as MessageRow[];
      return rows.map(mapMessage);
    } catch {
      return [];
    }
  }

  /**
   * Busca mensajes por FTS dentro de un canal (o guild) con filtros de autor,
   * rol, fecha mínima y exclusiones. Devuelve el total real de coincidencias
   * además de la página pedida; lo usan las herramientas de historial del
   * agente para no afirmar cosas que no están guardadas.
   */
  searchChannelMessages(options: {
    query: string;
    channelId?: string;
    guildId?: string;
    userId?: string;
    role?: 'user' | 'assistant' | 'system';
    since?: number;
    excludeIds?: string[];
    limit?: number;
  }): { total: number; messages: MessageRecord[] } {
    const term = toFtsQuery(options.query);
    if (!term) return { total: 0, messages: [] };
    const conditions = ['messages_fts MATCH ?'];
    const params: unknown[] = [term];
    if (options.channelId) {
      conditions.push('m.channel_id = ?');
      params.push(options.channelId);
    } else if (options.guildId) {
      conditions.push('m.guild_id = ?');
      params.push(options.guildId);
    }
    if (options.userId) {
      conditions.push('m.user_id = ?');
      params.push(options.userId);
    }
    if (options.role) {
      conditions.push('m.role = ?');
      params.push(options.role);
    }
    if (typeof options.since === 'number' && Number.isFinite(options.since)) {
      conditions.push('m.created_at >= ?');
      params.push(options.since);
    }
    const excluded = (options.excludeIds ?? []).filter((id) => id.trim().length > 0);
    if (excluded.length > 0) {
      conditions.push(`m.id NOT IN (${excluded.map(() => '?').join(', ')})`);
      params.push(...excluded);
    }
    const limit = Math.max(1, Math.min(100, options.limit ?? 8));
    try {
      const count = this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM messages_fts
           JOIN messages m ON m.rowid = messages_fts.rowid
           WHERE ${conditions.join(' AND ')}`,
        )
        .get(...params) as { count: number };
      const rows = this.db
        .prepare(
          `SELECT m.* FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
           WHERE ${conditions.join(' AND ')}
           ORDER BY bm25(messages_fts), m.created_at DESC LIMIT ?`,
        )
        .all(...params, limit) as MessageRow[];
      return { total: count.count, messages: rows.map(mapMessage) };
    } catch {
      return { total: 0, messages: [] };
    }
  }

  recentBotMessages(channelId: string, limit = 5): string[] {
    const rows = this.db
      .prepare(
        "SELECT content FROM messages WHERE channel_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT ?",
      )
      .all(channelId, Math.max(1, limit)) as Array<{ content: string }>;
    return rows.map((row) => row.content);
  }

  messagesSince(channelId: string, since: number, limit = 500): MessageRecord[] {
    // Los resúmenes necesitan la cola reciente, no los primeros 500 mensajes
    // de la ventana. Se pide al revés y se devuelve en orden cronológico.
    const rows = this.db
      .prepare(
        'SELECT * FROM messages WHERE channel_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT ?',
      )
      .all(channelId, since, limit) as MessageRow[];
    return rows.reverse().map(mapMessage);
  }

  messageCountSince(channelId: string, since: number): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM messages WHERE channel_id = ? AND created_at >= ?')
      .get(channelId, since) as { count: number };
    return row.count;
  }

  botResponseCountSince(channelId: string, since: number): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM messages WHERE channel_id = ? AND role = 'assistant' AND created_at >= ?",
      )
      .get(channelId, since) as { count: number };
    return row.count;
  }

  claimMessage(messageId: string, channelId: string, verdict: string): boolean {
    const result = this.db
      .prepare(
        'INSERT INTO processed_messages(message_id, channel_id, at, verdict) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
      )
      .run(messageId, channelId, Date.now(), verdict);
    return result.changes > 0;
  }

  /** Libera un claim si el turno no llegó a enviar nada, para poder reintentar. */
  releaseClaim(messageId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM processed_messages WHERE message_id = ?')
      .run(messageId);
    return result.changes > 0;
  }

  /**
   * ¿El mensaje ya fue reclamado por un turno (en curso o terminado)? Sirve
   * para no volver a pasar una edición por el juez si el turno original ya
   * tomó el claim: el trabajo se perdería en `claimMessage` y solo gastaría.
   */
  isMessageClaimed(messageId: string): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM processed_messages WHERE message_id = ? LIMIT 1').get(messageId),
    );
  }

  /** Asegura que un canal DM exista en la tabla channels (para listar chats). */
  ensureDmChannel(channelId: string, name?: string): void {
    try {
      const now = Date.now();
      const row = this.db.prepare('SELECT 1 AS ok FROM channels WHERE id = ?').get(channelId);
      if (row) {
        this.db.prepare('UPDATE channels SET updated_at = ? WHERE id = ?').run(now, channelId);
        return;
      }
      this.db
        .prepare('INSERT INTO channels(id, name, policy, updated_at) VALUES (?, ?, ?, ?)')
        .run(channelId, name ?? null, 'normal', now);
    } catch {
      // El registro del canal es cosmético: nunca debe romper un envío.
    }
  }

  // ------------------------------------------------------------------ aliases

  /** Guarda alias de una persona ("también le dicen X"). Devuelve la lista final. */
  saveAlias(userId: string, names: string[]): string[] {
    const existing = this.aliasesFor(userId);
    const merged = new Set(existing);
    for (const name of names) {
      const clean = name.trim();
      if (clean.length >= 2 && clean.length <= 60) merged.add(clean);
    }
    const value = JSON.stringify([...merged]);
    const now = Date.now();
    const row = this.db.prepare('SELECT 1 AS ok FROM user_aliases WHERE user_id = ?').get(userId);
    if (row) {
      this.db
        .prepare('UPDATE user_aliases SET aliases = ?, updated_at = ? WHERE user_id = ?')
        .run(value, now, userId);
    } else {
      this.db
        .prepare('INSERT INTO user_aliases(user_id, aliases, updated_at) VALUES (?, ?, ?)')
        .run(userId, value, now);
    }
    return [...merged];
  }
  
  /** Alias guardados de una persona. */
  aliasesFor(userId: string): string[] {
    try {
      const row = this.db
        .prepare('SELECT aliases FROM user_aliases WHERE user_id = ?')
        .get(userId) as { aliases: string } | undefined;
      if (!row) return [];
      const parsed = JSON.parse(row.aliases);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch {
      return [];
    }
  }

  // ------------------------------------------------------------------ facts

  async saveFacts(
    userId: string,
    facts: ExtractedFact[],
    options: {
      scope: FactScope;
      channelId?: string;
      messageId?: string;
      source?: string;
      now?: number;
      subjectName?: string;
    },
  ): Promise<FactRecord[]> {
    if (facts.length === 0) return [];
    const now = options.now ?? Date.now();
    const user = this.getUser(userId);
    const subjectName = options.subjectName ?? user?.displayName ?? user?.username ?? userId;
    const saved: FactRecord[] = [];

    for (const fact of facts) {
      const text = factText(subjectName, fact.predicate, fact.object);
      const existing = this.db
        .prepare(
          `SELECT * FROM facts
           WHERE subject_id = ? AND predicate = ? AND lower(object) = lower(?)
             AND scope = ? AND ifnull(channel_id, '') = ifnull(?, '')`,
        )
        .get(userId, fact.predicate, fact.object, options.scope, options.channelId ?? null) as
        | FactRow
        | undefined;

      if (existing) {
        this.db
          .prepare(
            `UPDATE facts SET object = ?, text = ?, confidence = ?, source = ?,
               origin_message_id = ?, updated_at = ?, expires_at = ? WHERE id = ?`,
          )
          .run(
            fact.object,
            text,
            Math.max(existing.confidence, fact.confidence),
            options.source ?? 'rule',
            options.messageId ?? existing.origin_message_id,
            now,
            fact.expiresAt ?? existing.expires_at,
            existing.id,
          );
        const updated = this.getFact(existing.id);
        if (updated) {
          saved.push(updated);
          await this.indexText('fact', updated.id, updated.text);
        }
        continue;
      }

      const id = newId('fact');
      this.db
        .prepare(
          `INSERT INTO facts(id, subject_id, subject_name, predicate, object, text, confidence,
             source, scope, channel_id, origin_message_id, created_at, updated_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          userId,
          subjectName,
          fact.predicate,
          fact.object,
          text,
          fact.confidence,
          options.source ?? 'rule',
          options.scope,
          options.channelId ?? null,
          options.messageId ?? null,
          now,
          now,
          fact.expiresAt ?? null,
        );
      const record: FactRecord = {
        id,
        subjectId: userId,
        subjectName,
        predicate: fact.predicate,
        object: fact.object,
        text,
        confidence: fact.confidence,
        source: options.source ?? 'rule',
        scope: options.scope,
        channelId: options.channelId,
        originMessageId: options.messageId,
        createdAt: now,
        updatedAt: now,
        expiresAt: fact.expiresAt,
      };
      saved.push(record);
      await this.indexText('fact', id, text);
    }
    return saved;
  }

  getFact(id: string): FactRecord | null {
    const row = this.db.prepare('SELECT * FROM facts WHERE id = ?').get(id) as FactRow | undefined;
    return row ? mapFact(row) : null;
  }

  /** Hechos estables de una persona compartidos entre servidores. */
  listGlobalFacts(userId: string, limit = 12): FactRecord[] {
    const now = Date.now();
    const rows = this.db
      .prepare(
        `SELECT * FROM facts
         WHERE subject_id = ? AND scope = 'user' AND predicate <> 'note'
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(userId, now, Math.max(1, Math.min(50, limit))) as FactRow[];
    return rows.map(mapFact);
  }

  /** Notas privadas del usuario (importadas de Kara u otras fuentes), por relevancia. */
  searchUserNotes(userId: string, query: string, limit = 3): FactRecord[] {
    const term = toFtsQuery(query);
    const capped = Math.max(1, Math.min(8, limit));
    if (!term) {
      return this.db
        .prepare(
          `SELECT * FROM facts WHERE subject_id = ? AND predicate = 'note' AND scope = 'user'
           ORDER BY updated_at DESC LIMIT ?`,
        )
        .all(userId, capped)
        .map((row) => mapFact(row as FactRow));
    }
    try {
      const rows = this.db
        .prepare(
          `SELECT f.* FROM facts_fts JOIN facts f ON f.rowid = facts_fts.rowid
           WHERE facts_fts MATCH ? AND f.subject_id = ? AND f.predicate = 'note' AND f.scope = 'user'
           ORDER BY bm25(facts_fts) LIMIT ?`,
        )
        .all(term, userId, capped) as FactRow[];
      return rows.map(mapFact);
    } catch {
      return [];
    }
  }

  /** Notas heredadas de Kara (amistades, anécdotas) relevantes al turno. */
  searchLegacyNotes(query: string, limit = 3): FactRecord[] {
    const term = toFtsQuery(query);
    const capped = Math.max(1, Math.min(8, limit));
    if (!term) {
      return this.db
        .prepare(
          `SELECT * FROM facts WHERE source = 'kara-import' ORDER BY updated_at DESC LIMIT ?`,
        )
        .all(capped)
        .map((row) => mapFact(row as FactRow));
    }
    try {
      const rows = this.db
        .prepare(
          `SELECT f.* FROM facts_fts JOIN facts f ON f.rowid = facts_fts.rowid
           WHERE facts_fts MATCH ? AND f.source = 'kara-import'
           ORDER BY bm25(facts_fts) LIMIT ?`,
        )
        .all(term, capped) as FactRow[];
      return rows.map(mapFact);
    } catch {
      return [];
    }
  }

  listFacts(
    options: {
      userId?: string;
      guildId?: string;
      channelId?: string;
      limit?: number;
      includeExpired?: boolean;
      includeArchived?: boolean;
    } = {},
  ): FactRecord[] {
    const now = Date.now();
    const limit = options.limit ?? 100;
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (options.userId) {
      conditions.push('f.subject_id = ?');
      params.push(options.userId);
    }
    if (options.guildId) {
      conditions.push('c.guild_id = ?');
      params.push(options.guildId);
    }
    if (options.channelId) {
      conditions.push('f.channel_id = ?');
      params.push(options.channelId);
    }
    if (!options.includeArchived) {
      conditions.push('f.archived_at IS NULL');
    }
    if (!options.includeExpired) {
      conditions.push('(f.expires_at IS NULL OR f.expires_at > ?)');
      params.push(now);
    }
    const join = options.guildId ? 'JOIN channels c ON c.id = f.channel_id' : '';
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT f.* FROM facts f ${join} ${where} ORDER BY f.updated_at DESC LIMIT ?`)
      .all(...params, limit) as FactRow[];
    return rows.map(mapFact);
  }

  deleteFact(id: string, actorUserId?: string): boolean {
    if (actorUserId) {
      const fact = this.getFact(id);
      if (!fact || fact.subjectId !== actorUserId) return false;
    }
    return this.db.transaction(() => {
      const result = this.db.prepare('DELETE FROM facts WHERE id = ?').run(id);
      this.db.prepare("DELETE FROM embeddings WHERE owner_type = 'fact' AND owner_id = ?").run(id);
      return result.changes > 0;
    });
  }

  /**
   * Borra los datos de una persona en una transacción única. Por defecto el
   * ámbito es global (todas partes, incluidos MD), que es lo que usa el
   * dashboard. Con `scope.guildId` solo se borra lo de ese servidor.
   *
   * Qué NO borra en ámbito de servidor: `users` (identidad compartida),
   * `users.notes` (notas globales), `relations` (grafo global sin guild),
   * hechos globales aprendidos fuera del servidor y `self_statements` (frases
   * del bot por guild). Esas piezas solo caen en el borrado global.
   */
  deleteUserData(
    userId: string,
    scope: UserDataDeletionScope = {},
  ): UserDataDeletionResult {
    const guildId = scope.guildId;
    const scoped = Boolean(guildId);
    const messageWhere = scoped ? 'user_id = ? AND guild_id = ?' : 'user_id = ?';
    const messageParams: unknown[] = scoped ? [userId, guildId] : [userId];
    const count = (sql: string, ...params: unknown[]): number =>
      (this.db.prepare(sql).get(...params) as { count: number } | undefined)?.count ?? 0;
    const guildScoped = (column: string): { sql: string; params: unknown[] } =>
      scoped
        ? { sql: `${column} = ?`, params: [guildId] }
        : { sql: '1 = 1', params: [] };
    const guildFilter = (column: string): { sql: string; params: unknown[] } =>
      scoped
        ? { sql: `ifnull(${column}, '') = ?`, params: [guildId] }
        : { sql: '1 = 1', params: [] };
    // Los jobs no tienen columna de guild: se deduce del payload. En ámbito de
    // servidor solo caen los que declaran ese guild o, sin guild (recordatorios
    // y similares), los que apuntan a un canal del servidor. Los de otros
    // servidores y los MD se conservan.
    const jobsMatch = `json_valid(payload) AND (
       json_extract(payload, '$.userId') = ?
       OR json_extract(payload, '$.authorId') = ?
       OR json_extract(payload, '$.requestedBy') = ?
     )`;
    const jobsScope = scoped
      ? ` AND (
           json_extract(payload, '$.guildId') = ?
           OR (
             ifnull(json_extract(payload, '$.guildId'), '') = ''
             AND json_extract(payload, '$.channelId') IN (
               SELECT id FROM channels WHERE guild_id = ?
             )
           )
         )`
      : '';
    const jobsWhere = `${jobsMatch}${jobsScope}`;
    const jobsParams: unknown[] = scoped
      ? [userId, userId, userId, guildId, guildId]
      : [userId, userId, userId];

    return this.db.transaction(() => {
      const messageIds = (
        this.db
          .prepare(`SELECT id, channel_id FROM messages WHERE ${messageWhere}`)
          .all(...messageParams) as Array<{ id: string; channel_id: string }>
      );
      const messageIdList = messageIds.map((row) => row.id);
      const channelIds = [...new Set(messageIds.map((row) => row.channel_id))];
      // En un servidor también caen los hechos globales aprendidos allí (por el
      // mensaje de origen); los aprendidos en otro servidor o por MD se quedan.
      const factWhere = scoped
        ? `subject_id = ? AND (
             channel_id IN (SELECT id FROM channels WHERE guild_id = ?)
             OR origin_message_id IN (
               SELECT id FROM messages WHERE guild_id = ?
             )
           )`
        : 'subject_id = ?';
      const factParams: unknown[] = scoped ? [userId, guildId, guildId] : [userId];
      const factIds = (
        this.db.prepare(`SELECT id FROM facts WHERE ${factWhere}`).all(...factParams) as Array<{
          id: string;
        }>
      ).map((row) => row.id);
      const episodeIds = channelIds.length
        ? (
            this.db
              .prepare(
                `SELECT id FROM episodes WHERE channel_id IN (${channelIds.map(() => '?').join(',')})`,
              )
              .all(...channelIds) as Array<{ id: string }>
          ).map((row) => row.id)
        : [];
      // Las llamadas se borran por participación real, no por mención en el
      // resumen: no hay forma fiable de saber a quién se refería el texto.
      const voiceCallIds = (
        this.db
          .prepare(
            scoped
              ? 'SELECT id, participants FROM voice_calls WHERE guild_id = ?'
              : 'SELECT id, participants FROM voice_calls',
          )
          .all(...(scoped ? [guildId] : [])) as Array<{
          id: string;
          participants: string | null;
        }>
      )
        .filter((row) =>
          parseVoiceParticipants(row.participants).some((person) => person.id === userId),
        )
        .map((row) => row.id);

      // Referencias indirectas: otras personas pueden responder a un mensaje o
      // citarlo en un hecho. Se limpian antes de borrar el mensaje original.
      this.db
        .prepare(
          `UPDATE messages SET reply_to_id = NULL
           WHERE reply_to_id IN (SELECT id FROM messages WHERE ${messageWhere})`,
        )
        .run(...messageParams);
      this.db
        .prepare(
          `UPDATE facts SET origin_message_id = NULL
           WHERE origin_message_id IN (SELECT id FROM messages WHERE ${messageWhere})`,
        )
        .run(...messageParams);
      this.db
        .prepare(
          `UPDATE commitments SET source_message_id = NULL
           WHERE source_message_id IN (SELECT id FROM messages WHERE ${messageWhere})`,
        )
        .run(...messageParams);
      this.db
        .prepare(
          `UPDATE inside_jokes SET origin_message_id = NULL
           WHERE origin_message_id IN (SELECT id FROM messages WHERE ${messageWhere})`,
        )
        .run(...messageParams);
      this.db
        .prepare(
          `UPDATE self_statements SET source_message_id = NULL
           WHERE source_message_id IN (SELECT id FROM messages WHERE ${messageWhere})`,
        )
        .run(...messageParams);
      this.db
        .prepare(
          `UPDATE interaction_feedback SET message_id = NULL
           WHERE message_id IN (SELECT id FROM messages WHERE ${messageWhere})`,
        )
        .run(...messageParams);
      this.db
        .prepare(
          `UPDATE interaction_feedback SET reply_id = NULL
           WHERE reply_id IN (SELECT id FROM messages WHERE ${messageWhere})`,
        )
        .run(...messageParams);
      this.db
        .prepare(
          `UPDATE channel_attention SET pending_reply_id = NULL
           WHERE pending_reply_id IN (SELECT id FROM messages WHERE ${messageWhere})`,
        )
        .run(...messageParams);

      const result: UserDataDeletionResult = {
        messages: messageIdList.length,
        facts: factIds.length,
        relations: 0,
        profiles: count(
          `SELECT COUNT(*) AS count FROM user_profiles WHERE user_id = ? AND ${guildScoped('guild_id').sql}`,
          userId,
          ...guildScoped('guild_id').params,
        ),
        commitments: count(
          `SELECT COUNT(*) AS count FROM commitments WHERE user_id = ? AND ${guildFilter('guild_id').sql}`,
          userId,
          ...guildFilter('guild_id').params,
        ),
        feedback: count(
          `SELECT COUNT(*) AS count FROM interaction_feedback WHERE user_id = ? AND ${guildFilter('guild_id').sql}`,
          userId,
          ...guildFilter('guild_id').params,
        ),
        jokes: count(
          `SELECT COUNT(*) AS count FROM inside_jokes WHERE user_id = ? AND ${guildScoped('guild_id').sql}`,
          userId,
          ...guildScoped('guild_id').params,
        ),
        humanMemories: count(
          `SELECT COUNT(*) AS count FROM human_memories WHERE user_id = ? AND ${guildFilter('guild_id').sql}`,
          userId,
          ...guildFilter('guild_id').params,
        ),
        humanThoughts: count(
          `SELECT COUNT(*) AS count FROM human_thoughts WHERE user_id = ? AND ${guildFilter('guild_id').sql}`,
          userId,
          ...guildFilter('guild_id').params,
        ),
        initiative: count(
          `SELECT COUNT(*) AS count FROM initiative_log WHERE user_id = ? AND ${guildFilter('guild_id').sql}`,
          userId,
          ...guildFilter('guild_id').params,
        ),
        dmApprovals: count(
          `SELECT COUNT(*) AS count FROM dm_approvals WHERE target_user_id = ? AND ${guildFilter('source_guild_id').sql}`,
          userId,
          ...guildFilter('source_guild_id').params,
        ),
        socialEvents: count(
          `SELECT COUNT(*) AS count FROM social_events
           WHERE (actor_id = ? OR target_id = ?) AND ${guildFilter('guild_id').sql}`,
          userId,
          userId,
          ...guildFilter('guild_id').params,
        ),
        jobs: count(
          `SELECT COUNT(*) AS count FROM jobs WHERE ${jobsWhere}`,
          ...jobsParams,
        ),
        episodes: episodeIds.length,
        voiceCalls: voiceCallIds.length,
      };

      // Perfiles sociales, relaciones, compromisos, feedback, bromas,
      // eventos, iniciativa, aprobaciones DM y estado humano.
      this.social.deleteProfile(userId, scoped ? guildId : undefined);

      this.db
        .prepare(
          `DELETE FROM facts WHERE id IN (${factIds.length ? factIds.map(() => '?').join(',') : "''"})`,
        )
        .run(...factIds);
      this.db
        .prepare(
          `DELETE FROM processed_messages WHERE message_id IN (
             SELECT id FROM messages WHERE ${messageWhere}
           )`,
        )
        .run(...messageParams);
      this.db.prepare(`DELETE FROM messages WHERE ${messageWhere}`).run(...messageParams);
      if (!scoped) {
        result.relations = this.db
          .prepare('DELETE FROM relations WHERE from_user_id = ? OR to_user_id = ?')
          .run(userId, userId).changes;
        this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      }
      // La actividad no se borra (puede ser de todo el canal), pero deja de
      // estar atribuida a la persona.
      if (scoped) {
        this.db
          .prepare('UPDATE community_activities SET started_by = NULL WHERE started_by = ? AND guild_id = ?')
          .run(userId, guildId as string);
      } else {
        this.db
          .prepare('UPDATE community_activities SET started_by = NULL WHERE started_by = ?')
          .run(userId);
      }
      this.db
        .prepare(`DELETE FROM jobs WHERE ${jobsWhere}`)
        .run(...jobsParams);
      if (episodeIds.length > 0) {
        this.db
          .prepare(`DELETE FROM episodes WHERE id IN (${episodeIds.map(() => '?').join(',')})`)
          .run(...episodeIds);
      }
      if (voiceCallIds.length > 0) {
        this.db
          .prepare(`DELETE FROM voice_calls WHERE id IN (${voiceCallIds.map(() => '?').join(',')})`)
          .run(...voiceCallIds);
      }
      // El borrado global se lleva además las frases del bot dichas en el MD
      // de esta persona (`scope = 'dm:<userId>'`), que llevan su contexto.
      if (!scoped) {
        this.db.prepare('DELETE FROM self_statements WHERE scope = ?').run(`dm:${userId}`);
      }
      for (const id of factIds) {
        this.db
          .prepare("DELETE FROM embeddings WHERE owner_type = 'fact' AND owner_id = ?")
          .run(id);
      }
      for (const id of messageIdList) {
        this.db
          .prepare("DELETE FROM embeddings WHERE owner_type = 'message' AND owner_id = ?")
          .run(id);
      }
      for (const id of episodeIds) {
        this.db
          .prepare("DELETE FROM embeddings WHERE owner_type = 'episode' AND owner_id = ?")
          .run(id);
      }
      // audit_log se conserva a propósito: es el rastro de seguridad global del
      // dashboard/bot. El endpoint que invoca este método audita el borrado.
      return result;
    });
  }

  // -------------------------------------------------------------- relations

  upsertRelation(
    fromUserId: string,
    toUserId: string,
    type: string,
    weight = 0.5,
    now = Date.now(),
  ): void {
    const id = `${fromUserId}:${toUserId}:${type}`;
    this.db
      .prepare(
        `INSERT INTO relations(id, from_user_id, to_user_id, type, weight, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(from_user_id, to_user_id, type) DO UPDATE SET
           weight = max(relations.weight, excluded.weight), updated_at = excluded.updated_at`,
      )
      .run(id, fromUserId, toUserId, type, weight, now, now);
  }

  relationsFor(userId: string): Array<{ toUserId: string; type: string; weight: number }> {
    const rows = this.db
      .prepare('SELECT to_user_id, type, weight FROM relations WHERE from_user_id = ? ORDER BY weight DESC')
      .all(userId) as Array<{ to_user_id: string; type: string; weight: number }>;
    return rows.map((row) => ({ toUserId: row.to_user_id, type: row.type, weight: row.weight }));
  }

  relationshipScore(userId: string, channelId?: string): number {
    const factCount = (
      this.db.prepare('SELECT COUNT(*) AS count FROM facts WHERE subject_id = ?').get(userId) as {
        count: number;
      }
    ).count;
    const messageCount = channelId
      ? (
          this.db
            .prepare('SELECT COUNT(*) AS count FROM messages WHERE user_id = ? AND channel_id = ?')
            .get(userId, channelId) as { count: number }
        ).count
      : (
          this.db.prepare('SELECT COUNT(*) AS count FROM messages WHERE user_id = ?').get(userId) as {
            count: number;
          }
        ).count;
    const relationMax = (
      this.db
        .prepare('SELECT COALESCE(MAX(weight), 0) AS weight FROM relations WHERE from_user_id = ? OR to_user_id = ?')
        .get(userId, userId) as { weight: number }
    ).weight;
    return Math.min(1, factCount / 12 + messageCount / 100 + relationMax * 0.5);
  }

  // --------------------------------------------------------------- episodes

  saveEpisode(episode: Omit<EpisodeRecord, 'id' | 'createdAt'> & { id?: string; createdAt?: number }): EpisodeRecord {
    const id = episode.id ?? newId('ep');
    const createdAt = episode.createdAt ?? Date.now();
    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO episodes(id, channel_id, guild_id, day, summary, topics, message_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(channel_id, day) DO UPDATE SET
             summary = excluded.summary, topics = excluded.topics,
             message_count = excluded.message_count, created_at = excluded.created_at`,
        )
        .run(
          id,
          episode.channelId,
          episode.guildId ?? null,
          episode.day,
          episode.summary,
          JSON.stringify(episode.topics),
          episode.messageCount,
          createdAt,
        );
      const row = this.db
        .prepare('SELECT * FROM episodes WHERE channel_id = ? AND day = ?')
        .get(episode.channelId, episode.day) as EpisodeRow;
      return mapEpisode(row);
    });
  }

  listEpisodes(options: {
    channelId?: string;
    guildId?: string;
    channelIds?: readonly string[];
    limit?: number;
  } = {}): EpisodeRecord[] {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (options.channelId) {
      conditions.push('channel_id = ?');
      params.push(options.channelId);
    }
    if (options.guildId) {
      conditions.push('guild_id = ?');
      params.push(options.guildId);
    }
    if (options.channelIds) {
      const ids = options.channelIds.slice(0, 900);
      conditions.push(
        ids.length === 0 ? '1 = 0' : `channel_id IN (${ids.map(() => '?').join(',')})`,
      );
      params.push(...ids);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM episodes ${where} ORDER BY day DESC LIMIT ?`)
      .all(...params, options.limit ?? 30) as EpisodeRow[];
    return rows.map(mapEpisode);
  }

  // ------------------------------------------------------------ voice calls

  /**
   * Crea o actualiza la cabecera de una llamada. Los campos opcionales que no
   * se pasan conservan su valor anterior (`COALESCE`), así el cierre o un
   * resumen parcial no borran lo que ya había. `created_at` solo se escribe en
   * el insert.
   */
  upsertVoiceCall(input: {
    id: string;
    guildId: string;
    channelId: string;
    startedAt: number;
    participants?: VoiceCallParticipant[];
    summary?: string;
    topics?: string[];
    messageCount?: number;
  }): void {
    const id = cleanVoiceId(input.id);
    const guildId = cleanVoiceId(input.guildId);
    const channelId = cleanVoiceId(input.channelId);
    if (!id || !guildId || !channelId || !isValidTimestamp(input.startedAt)) return;
    const now = Date.now();
    const participants =
      input.participants === undefined
        ? null
        : JSON.stringify(normalizeVoiceParticipants(input.participants));
    const topics =
      input.topics === undefined ? null : JSON.stringify(normalizeVoiceTopics(input.topics));
    const summary =
      input.summary === undefined ? null : truncate(input.summary.trim(), 4_000, '');
    const messageCount =
      input.messageCount === undefined || !Number.isFinite(input.messageCount)
        ? null
        : Math.max(0, Math.floor(input.messageCount));
    this.db
      .prepare(
        `INSERT INTO voice_calls(
           id, guild_id, channel_id, started_at, ended_at, participants, summary,
           topics, message_count, created_at, updated_at
         ) VALUES (?, ?, ?, ?, NULL, COALESCE(?, '[]'), ?, COALESCE(?, '[]'), COALESCE(?, 0), ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           guild_id = excluded.guild_id,
           channel_id = excluded.channel_id,
           started_at = excluded.started_at,
           participants = CASE WHEN ? THEN excluded.participants ELSE voice_calls.participants END,
           summary = CASE WHEN ? THEN excluded.summary ELSE voice_calls.summary END,
           topics = CASE WHEN ? THEN excluded.topics ELSE voice_calls.topics END,
           message_count = CASE WHEN ? THEN excluded.message_count ELSE voice_calls.message_count END,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        guildId,
        channelId,
        Math.floor(input.startedAt),
        participants,
        summary,
        topics,
        messageCount,
        now,
        now,
        participants === null ? 0 : 1,
        summary === null ? 0 : 1,
        topics === null ? 0 : 1,
        messageCount === null ? 0 : 1,
      );
  }

  /** Cierra una llamada existente; no crea filas nuevas. */
  finishVoiceCall(input: {
    id: string;
    endedAt: number;
    participants?: VoiceCallParticipant[];
    summary?: string;
    topics?: string[];
    messageCount?: number;
  }): void {
    const id = cleanVoiceId(input.id);
    if (!id || !isValidTimestamp(input.endedAt)) return;
    const existing = this.getVoiceCall(id);
    if (!existing) return;
    const endedAt = Math.max(Math.floor(input.endedAt), existing.startedAt);
    const participants =
      input.participants === undefined
        ? null
        : JSON.stringify(normalizeVoiceParticipants(input.participants));
    const topics =
      input.topics === undefined ? null : JSON.stringify(normalizeVoiceTopics(input.topics));
    const summary =
      input.summary === undefined ? null : truncate(input.summary.trim(), 4_000, '');
    const messageCount =
      input.messageCount === undefined || !Number.isFinite(input.messageCount)
        ? null
        : Math.max(0, Math.floor(input.messageCount));
    this.db
      .prepare(
        `UPDATE voice_calls SET
           ended_at = ?,
           participants = COALESCE(?, participants),
           summary = COALESCE(?, summary),
           topics = COALESCE(?, topics),
           message_count = COALESCE(?, message_count),
           updated_at = ?
         WHERE id = ?`,
      )
      .run(endedAt, participants, summary, topics, messageCount, Date.now(), id);
  }

  getVoiceCall(id: string): VoiceCallRecord | null {
    const callId = cleanVoiceId(id);
    if (!callId) return null;
    const row = this.db
      .prepare('SELECT * FROM voice_calls WHERE id = ?')
      .get(callId) as VoiceCallRow | undefined;
    return row ? mapVoiceCall(row) : null;
  }

  listVoiceCalls(options: {
    guildId?: string;
    channelId?: string;
    participantId?: string;
    since?: number;
    limit?: number;
  } = {}): VoiceCallRecord[] {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (options.guildId !== undefined) {
      const guildId = cleanVoiceId(options.guildId);
      if (!guildId) return [];
      conditions.push('guild_id = ?');
      params.push(guildId);
    }
    if (options.channelId !== undefined) {
      const channelId = cleanVoiceId(options.channelId);
      if (!channelId) return [];
      conditions.push('channel_id = ?');
      params.push(channelId);
    }
    if (options.since !== undefined && Number.isFinite(options.since)) {
      conditions.push('started_at >= ?');
      params.push(Math.floor(options.since));
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 20)));
    const participantId = cleanVoiceId(options.participantId);
    // El participante vive en un JSON: se filtra en JS sobre una ventana
    // acotada de 50 filas para no traer la tabla entera.
    const queryLimit = participantId ? 50 : limit;
    const rows = this.db
      .prepare(
        `SELECT * FROM voice_calls ${where} ORDER BY started_at DESC, id DESC LIMIT ?`,
      )
      .all(...params, queryLimit) as VoiceCallRow[];
    const calls = rows.map(mapVoiceCall);
    if (!participantId) return calls;
    return calls
      .filter((call) => call.participants.some((person) => person.id === participantId))
      .slice(0, limit);
  }

  /** Busca llamadas por resumen o temas; escapa `%`, `_` y `\` del LIKE. */
  searchVoiceCalls(options: {
    guildId: string;
    query: string;
    since?: number;
    limit?: number;
  }): VoiceCallRecord[] {
    const guildId = cleanVoiceId(options.guildId);
    const query = String(options.query ?? '').trim().slice(0, 120);
    if (!guildId || !query) return [];
    const escaped = query.replace(/[\\%_]/g, (char) => `\\${char}`);
    const pattern = `%${escaped}%`;
    const conditions = ['guild_id = ?', "(summary LIKE ? ESCAPE '\\' OR topics LIKE ? ESCAPE '\\')"];
    const params: unknown[] = [guildId, pattern, pattern];
    if (options.since !== undefined && Number.isFinite(options.since)) {
      conditions.push('started_at >= ?');
      params.push(Math.floor(options.since));
    }
    const limit = Math.max(1, Math.min(20, Math.floor(options.limit ?? 10)));
    const rows = this.db
      .prepare(
        `SELECT * FROM voice_calls WHERE ${conditions.join(' AND ')}
         ORDER BY started_at DESC, id DESC LIMIT ?`,
      )
      .all(...params, limit) as VoiceCallRow[];
    return rows.map(mapVoiceCall);
  }

  /**
   * Mensajes de voz de la llamada dentro de su ventana. Nunca mezcla texto del
   * canal ni mensajes de voz de otras llamadas del mismo canal.
   */
  listVoiceCallMessages(callId: string, limit = 40): MessageRecord[] {
    const call = this.getVoiceCall(callId);
    if (!call) return [];
    const capped = Math.max(1, Math.min(100, Math.floor(limit)));
    const until = call.endedAt ?? Number.POSITIVE_INFINITY;
    const messages = this.messagesSince(call.channelId, call.startedAt, capped * 2).filter(
      (message) => message.surface === 'voice' && message.createdAt <= until,
    );
    return messages.slice(-capped);
  }

  // ------------------------------------------------------------- embeddings

  async indexText(ownerType: 'fact' | 'message' | 'episode', ownerId: string, text: string): Promise<void> {
    const result = await this.embeddings.embed(text);
    this.saveEmbedding(ownerType, ownerId, result);
  }

  saveEmbedding(ownerType: string, ownerId: string, result: EmbeddingResult): void {
    this.db
      .prepare(
        `INSERT INTO embeddings(owner_type, owner_id, model, dim, vector, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_type, owner_id) DO UPDATE SET
           model = excluded.model, dim = excluded.dim, vector = excluded.vector, updated_at = excluded.updated_at`,
      )
      .run(ownerType, ownerId, result.model, result.dim, vectorToBlob(result.vector), Date.now());
  }

  getEmbedding(ownerType: string, ownerId: string): Float32Array | null {
    const row = this.db
      .prepare('SELECT vector, dim FROM embeddings WHERE owner_type = ? AND owner_id = ?')
      .get(ownerType, ownerId) as { vector: Buffer; dim: number } | undefined;
    return row ? blobToVector(row.vector, row.dim) : null;
  }

  // ----------------------------------------------------------------- recall

  /**
   * Condición SQL de privacidad por canal de origen: deja pasar lo que no
   * tiene canal atribuible y lo de canales del conjunto visible. Se aplica en
   * la misma consulta que el ámbito, antes del LIMIT.
   */
  private visibleChannelFilter(
    options: RecallOptions,
    column: string,
  ): { sql: string; params: unknown[] } {
    if (options.visibleChannelIds === undefined) return { sql: '', params: [] };
    const ids = (
      Array.isArray(options.visibleChannelIds)
        ? options.visibleChannelIds
        : [...options.visibleChannelIds]
    ).slice(0, 900);
    const sql =
      ids.length === 0
        ? ` AND ${column} IS NULL`
        : ` AND (${column} IS NULL OR ${column} IN (${ids.map(() => '?').join(',')}))`;
    return { sql, params: ids };
  }

  /**
   * Condición SQL de privacidad por ámbito. Se aplica ANTES del LIMIT para que
   * las filas de otros servidores no agoten el cupo y dejen sin recuerdos al
   * servidor actual.
   *
   * - DM: hechos `dm` del canal (o sin canal) y los globales `user` del autor.
   * - Guild: hechos `guild` de canales de ese servidor y los globales `user`
   *   del autor. Los globales de terceros nunca se exponen.
   * - all: sin filtro de ámbito (herramientas internas/dashboard).
   */
  private factScopeFilter(options: RecallOptions): { sql: string; params: unknown[] } {
    const parts: string[] = [];
    const params: unknown[] = [];
    if (options.scope === 'dm') {
      if (options.channelId) {
        parts.push("(f.scope = 'dm' AND (f.channel_id IS NULL OR f.channel_id = ?))");
        params.push(options.channelId);
      } else {
        parts.push("f.scope = 'dm'");
      }
    } else if (options.scope === 'guild') {
      if (options.guildId) {
        parts.push(
          "(f.scope = 'guild' AND f.channel_id IN (SELECT id FROM channels WHERE guild_id = ?))",
        );
        params.push(options.guildId);
      } else {
        // Compatibilidad: llamadas de guild sin guildId (pruebas/herramientas)
        // no pueden filtrar por canal y aceptan cualquier hecho de guild.
        parts.push("f.scope = 'guild'");
      }
    }
    if (options.scope !== 'all' && options.userId) {
      parts.push("(f.scope = 'user' AND f.subject_id = ?)");
      params.push(options.userId);
    }
    const scopeSql = parts.length > 0 ? ` AND (${parts.join(' OR ')})` : '';
    const visibility = this.visibleChannelFilter(options, 'f.channel_id');
    return { sql: scopeSql + visibility.sql, params: [...params, ...visibility.params] };
  }

  async recall(options: RecallOptions): Promise<RecallResult> {
    const topK = options.topK ?? 6;
    const minConfidence = options.minConfidence ?? 0.35;
    const now = options.now ?? Date.now();
    const wantsSemantic = options.semantic !== false;
    const queryVector =
      wantsSemantic && options.query.trim()
        ? (await this.embeddings.embed(options.query)).vector
        : null;
    const ftsQuery = toFtsQuery(options.query);
    const hits = new Map<string, RecallHit>();
    const guildChannelIds = options.guildId
      ? new Set(this.listChannels(10_000, options.guildId).map((channel) => channel.id))
      : null;
    const factScope = this.factScopeFilter(options);

    const addHit = (hit: RecallHit): void => {
      const key = `${hit.kind}:${hit.id}`;
      const existing = hits.get(key);
      if (!existing || existing.score < hit.score) hits.set(key, hit);
    };

    // 1. Hechos por FTS. El filtro de ámbito va en SQL, antes del LIMIT.
    if (ftsQuery) {
      const rows = this.db
        .prepare(
          `SELECT f.*, bm25(facts_fts) AS rank
           FROM facts_fts JOIN facts f ON f.rowid = facts_fts.rowid
           WHERE facts_fts MATCH ?
             AND (f.expires_at IS NULL OR f.expires_at > ?)
             AND f.confidence >= ?
             AND f.archived_at IS NULL${factScope.sql}
           ORDER BY rank LIMIT 40`,
        )
        .all(ftsQuery, now, minConfidence, ...factScope.params) as Array<
        FactRow & { rank: number }
      >;
      for (const row of rows) {
        addHit({
          kind: 'fact',
          id: row.id,
          text: row.text,
          score: 0.6 + ftsScore(row.rank) * 0.3,
          confidence: row.confidence,
          scope: row.scope,
          subjectId: row.subject_id,
          channelId: row.channel_id ?? undefined,
          createdAt: row.updated_at,
        });
      }
    }

    // 2. Vectores de hechos. Igual: el ámbito filtra antes del tope de 3000.
    if (queryVector) {
      const vectors = this.db
        .prepare(
          `SELECT e.owner_id, e.vector, e.dim, f.*
           FROM embeddings e JOIN facts f ON f.id = e.owner_id
           WHERE e.owner_type = 'fact'
             AND (f.expires_at IS NULL OR f.expires_at > ?)
             AND f.confidence >= ?
             AND f.archived_at IS NULL${factScope.sql}
             LIMIT 3000`,
        )
        .all(now, minConfidence, ...factScope.params) as Array<
        FactRow & { owner_id: string; vector: Buffer; dim: number }
      >;
      for (const row of vectors) {
        const similarity = cosine(queryVector, blobToVector(row.vector, row.dim));
        if (similarity < 0.15) continue;
        addHit({
          kind: 'fact',
          id: row.id,
          text: row.text,
          score: 0.35 + similarity * 0.55,
          confidence: row.confidence,
          scope: row.scope,
          subjectId: row.subject_id,
          channelId: row.channel_id ?? undefined,
          createdAt: row.updated_at,
        });
      }
    }

    // 3. Mensajes por FTS en el canal actual.
    if (ftsQuery && options.channelId) {
      const rows = this.db
        .prepare(
          `SELECT m.*, bm25(messages_fts) AS rank
           FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
           WHERE messages_fts MATCH ? AND m.channel_id = ? AND m.created_at > ?
           ORDER BY rank LIMIT 25`,
        )
        .all(ftsQuery, options.channelId, now - 90 * 24 * 60 * 60 * 1_000) as Array<
        MessageRow & { rank: number }
      >;
      const excluded = new Set(options.excludeMessageIds ?? []);
      for (const row of rows) {
        if (guildChannelIds && !guildChannelIds.has(row.channel_id)) continue;
        if (excluded.has(row.id)) continue;
        addHit({
          kind: 'message',
          id: row.id,
          text: `${row.author_name ?? row.user_id}: ${row.content}`,
          score: 0.3 + ftsScore(row.rank) * 0.3,
          confidence: 0.5,
          scope: row.is_dm ? 'dm' : 'guild',
          subjectId: row.user_id,
          channelId: row.channel_id,
          createdAt: row.created_at,
        });
      }
    }

    // 4. Episodios por FTS. El filtro de guild/canal también va antes del LIMIT.
    if (ftsQuery) {
      const episodeFilter: string[] = [];
      const episodeParams: unknown[] = [];
      if (options.scope === 'dm') {
        episodeFilter.push('e.guild_id IS NULL');
        if (options.channelId) {
          episodeFilter.push('e.channel_id = ?');
          episodeParams.push(options.channelId);
        }
      } else if (options.guildId) {
        episodeFilter.push('e.guild_id = ?');
        episodeParams.push(options.guildId);
      }
      const episodeWhere =
        episodeFilter.length > 0 ? ` AND ${episodeFilter.join(' AND ')}` : '';
      const episodeVisibility = this.visibleChannelFilter(options, 'e.channel_id');
      const rows = this.db
        .prepare(
          `SELECT e.*, bm25(episodes_fts) AS rank
           FROM episodes_fts JOIN episodes e ON e.rowid = episodes_fts.rowid
           WHERE episodes_fts MATCH ?${episodeWhere}${episodeVisibility.sql}
           ORDER BY rank LIMIT 15`,
        )
        .all(ftsQuery, ...episodeParams, ...episodeVisibility.params) as Array<
        EpisodeRow & { rank: number }
      >;
      for (const row of rows) {
        addHit({
          kind: 'episode',
          id: row.id,
          text: row.summary,
          score: 0.3 + ftsScore(row.rank) * 0.25,
          confidence: 0.6,
          scope: 'guild',
          channelId: row.channel_id,
          createdAt: row.created_at,
        });
      }
    }

    // 5. Expansion por grafo/relacion: refuerza hechos del autor y sus vinculos.
    if (options.userId) {
      const related = new Set([options.userId]);
      for (const relation of this.relationsFor(options.userId)) {
        if (relation.weight >= 0.5) related.add(relation.toUserId);
      }
      for (const hit of hits.values()) {
        if (hit.kind === 'fact' && hit.subjectId && related.has(hit.subjectId)) {
          hit.score += 0.08;
        }
      }
    }

    const result = [...hits.values()]
      .filter((hit) => hit.confidence >= minConfidence)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);

    return {
      hits: result,
      context: formatRecallContext(result),
      tokensUsed: result.reduce((acc, hit) => acc + new Set(tokenize(hit.text)).size, 0),
    };
  }

  // ------------------------------------------------------------------- cost

  recordCost(input: CostInput): void {
    const day = input.day ?? dayKey(new Date(), this.timezone);
    this.db
      .prepare(
        `INSERT INTO cost_ledger(day, channel_id, kind, tokens_in, tokens_out, cost_cents, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        day,
        input.channelId ?? null,
        input.kind,
        input.tokensIn ?? 0,
        input.tokensOut ?? 0,
        input.costCents,
        input.createdAt ?? Date.now(),
      );
    if (input.channelId) {
      this.db
        .prepare('UPDATE channels SET cost_cents = cost_cents + ?, updated_at = ? WHERE id = ?')
        .run(input.costCents, Date.now(), input.channelId);
    }
  }

  costTodayCents(day = dayKey(new Date(), this.timezone), guildId?: string): number {
    const row = guildId
      ? (this.db
          .prepare(
            `SELECT COALESCE(SUM(l.cost_cents), 0) AS total
             FROM cost_ledger l JOIN channels c ON c.id = l.channel_id
             WHERE l.day = ? AND c.guild_id = ?`,
          )
          .get(day, guildId) as { total: number })
      : (this.db
          .prepare('SELECT COALESCE(SUM(cost_cents), 0) AS total FROM cost_ledger WHERE day = ?')
          .get(day) as { total: number });
    return row.total;
  }

  costByChannel(
    day = dayKey(new Date(), this.timezone),
    guildId?: string,
  ): Array<{ channelId: string; costCents: number }> {
    if (guildId) {
      const rows = this.db
        .prepare(
          `SELECT l.channel_id, SUM(l.cost_cents) AS cost
           FROM cost_ledger l JOIN channels c ON c.id = l.channel_id
           WHERE l.day = ? AND c.guild_id = ? AND l.channel_id IS NOT NULL
           GROUP BY l.channel_id ORDER BY cost DESC`,
        )
        .all(day, guildId) as Array<{ channel_id: string; cost: number }>;
      return rows.map((row) => ({ channelId: row.channel_id, costCents: row.cost }));
    }
    const rows = this.db
      .prepare(
        `SELECT channel_id, SUM(cost_cents) AS cost FROM cost_ledger
         WHERE day = ? AND channel_id IS NOT NULL GROUP BY channel_id ORDER BY cost DESC`,
      )
      .all(day) as Array<{ channel_id: string; cost: number }>;
    return rows.map((row) => ({ channelId: row.channel_id, costCents: row.cost }));
  }

  // ----------------------------------------------------------------- audit

  audit(input: AuditInput): void {
    this.db
      .prepare(
        'INSERT INTO audit_log(actor, action, target, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        input.actor ?? null,
        input.action,
        input.target ?? null,
        input.detail === undefined ? null : JSON.stringify(input.detail),
        input.ip ?? null,
        input.createdAt ?? Date.now(),
      );
  }

  /** Auditoría de ciertas acciones desde `since`, de la más reciente a la más antigua. */
  listAuditByAction(
    actions: string[],
    since: number,
    limit = 100,
  ): Array<{ action: string; detail?: unknown; createdAt: number }> {
    if (actions.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT action, detail, created_at FROM audit_log
          WHERE action IN (${actions.map(() => '?').join(', ')}) AND created_at >= ?
          ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(...actions, since, Math.max(1, Math.min(500, limit))) as Array<{
      action: string;
      detail: string | null;
      created_at: number;
    }>;
    return rows.map((row) => ({
      action: row.action,
      ...(row.detail ? { detail: safeJson(row.detail) } : {}),
      createdAt: row.created_at,
    }));
  }

  listAudit(limit = 100): Array<{
    id: number;
    actor?: string;
    action: string;
    target?: string;
    detail?: unknown;
    ip?: string;
    createdAt: number;
  }> {
    const rows = this.db
      .prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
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

  // ------------------------------------------------------------------ stats

  stats(guildId?: string): MemoryStats {
    if (guildId) {
      const count = (sql: string, ...params: unknown[]): number =>
        (this.db.prepare(sql).get(...params) as { count: number } | undefined)?.count ?? 0;
      const channels = this.db
        .prepare(
          `SELECT COALESCE(SUM(replies),0) AS replies, COALESCE(SUM(chimes),0) AS chimes,
                  COALESCE(SUM(reactions),0) AS reactions
           FROM channels WHERE guild_id = ?`,
        )
        .get(guildId) as { replies: number; chimes: number; reactions: number };
      return {
        users: count(
          "SELECT COUNT(DISTINCT user_id) AS count FROM messages WHERE guild_id = ? AND role = 'user'",
          guildId,
        ),
        channels: count('SELECT COUNT(*) AS count FROM channels WHERE guild_id = ?', guildId),
        messages: count('SELECT COUNT(*) AS count FROM messages WHERE guild_id = ?', guildId),
        facts: count(
          'SELECT COUNT(*) AS count FROM facts f JOIN channels c ON c.id = f.channel_id WHERE c.guild_id = ?',
          guildId,
        ),
        episodes: count('SELECT COUNT(*) AS count FROM episodes WHERE guild_id = ?', guildId),
        replies: channels.replies,
        chimes: channels.chimes,
        reactions: channels.reactions,
        costTodayCents: this.costTodayCents(undefined, guildId),
      };
    }
    const one = (sql: string): number =>
      (this.db.prepare(sql).get() as { count: number } | undefined)?.count ?? 0;
    const channels = this.db
      .prepare(
        'SELECT COALESCE(SUM(replies),0) AS replies, COALESCE(SUM(chimes),0) AS chimes, COALESCE(SUM(reactions),0) AS reactions FROM channels',
      )
      .get() as { replies: number; chimes: number; reactions: number };
    return {
      users: one('SELECT COUNT(*) AS count FROM users'),
      channels: one('SELECT COUNT(*) AS count FROM channels'),
      messages: one('SELECT COUNT(*) AS count FROM messages'),
      facts: one('SELECT COUNT(*) AS count FROM facts'),
      episodes: one('SELECT COUNT(*) AS count FROM episodes'),
      replies: channels.replies,
      chimes: channels.chimes,
      reactions: channels.reactions,
      costTodayCents: this.costTodayCents(),
    };
  }

  /**
   * Higiene de hechos: expira duplicados por sujeto/predicado/objeto
   * conservando el más reciente, y los de baja confianza sin refuerzo.
   * No borra: marca expires_at y el prune diario los elimina.
   */
  consolidateFacts(now = Date.now()): { duplicates: number; stale: number } {
    const duplicateIds = this.db
      .prepare(
        `SELECT f.id AS id FROM facts f
         JOIN (
           SELECT subject_id, predicate, lower(object) AS obj, MAX(updated_at) AS newest
           FROM facts WHERE expires_at IS NULL
           GROUP BY subject_id, predicate, lower(object)
           HAVING COUNT(*) > 1
         ) d ON d.subject_id = f.subject_id AND d.predicate = f.predicate AND lower(f.object) = d.obj
         WHERE f.expires_at IS NULL AND f.updated_at < d.newest`,
      )
      .all() as Array<{ id: string }>;
    const expire = this.db.prepare('UPDATE facts SET expires_at = ? WHERE id = ?');
    let duplicates = 0;
    for (const row of duplicateIds) duplicates += expire.run(now, row.id).changes;
    const staleCutoff = now - 60 * 24 * 60 * 60 * 1_000;
    const stale = this.db
      .prepare(
        'UPDATE facts SET expires_at = ? WHERE expires_at IS NULL AND confidence < 0.35 AND updated_at < ?',
      )
      .run(now, staleCutoff).changes;
    return { duplicates, stale };
  }

  prune(
    retentionDays: number,
    now = Date.now(),
  ): { messages: number; embeddings: number; jobs: number; voiceCalls: number } {
    const cutoff = now - retentionDays * 24 * 60 * 60 * 1_000;
    const expiredFacts = this.db.prepare('DELETE FROM facts WHERE expires_at IS NOT NULL AND expires_at <= ?').run(now).changes;
    const messages = this.db.prepare('DELETE FROM messages WHERE created_at < ?').run(cutoff).changes;
    const embeddings = this.db
      .prepare(
        `DELETE FROM embeddings WHERE
           (owner_type = 'message' AND owner_id NOT IN (SELECT id FROM messages))
           OR (owner_type = 'fact' AND owner_id NOT IN (SELECT id FROM facts))`,
      )
      .run().changes;
    const jobs = this.db
      .prepare("DELETE FROM jobs WHERE status IN ('done','failed') AND updated_at < ?")
      .run(cutoff).changes;
    const expiredSessions = this.db.prepare('DELETE FROM dashboard_sessions WHERE expires_at < ?').run(now).changes;
    // Las llamadas guardadas siguen la misma retención que sus mensajes: sin
    // transcripción no aportan más contexto que el resumen, y no deben crecer
    // sin límite.
    const voiceCalls = this.db
      .prepare('DELETE FROM voice_calls WHERE started_at < ?')
      .run(cutoff).changes;
    this.db.prepare('DELETE FROM processed_messages WHERE at < ?').run(now - 7 * 24 * 60 * 60 * 1_000);
    return { messages, embeddings: embeddings + expiredFacts, jobs: jobs + expiredSessions, voiceCalls };
  }
}

function mapChannel(row: ChannelRow): ChannelRecord {
  const policy: ChannelPolicy =
    row.policy === 'social' || row.policy === 'off' ? row.policy : 'on-topic';
  return {
    id: row.id,
    guildId: row.guild_id ?? undefined,
    name: row.name ?? undefined,
    policy,
    lastReplyAt: row.last_reply_at ?? undefined,
    lastChimeAt: row.last_chime_at ?? undefined,
    lastReactAt: row.last_react_at ?? undefined,
    replies: row.replies,
    chimes: row.chimes,
    reactions: row.reactions,
    costCents: row.cost_cents,
  };
}

function mapDmApproval(row: Record<string, unknown>): DmApproval {
  return {
    id: String(row.id),
    targetUserId: String(row.target_user_id),
    targetName: row.target_name ? String(row.target_name) : undefined,
    content: String(row.content),
    reason: row.reason ? String(row.reason) : undefined,
    sourceChannelId: row.source_channel_id ? String(row.source_channel_id) : undefined,
    sourceGuildId: row.source_guild_id ? String(row.source_guild_id) : undefined,
    requestMessageId: row.request_message_id ? String(row.request_message_id) : undefined,
    status: (row.status === 'sending' ||
    row.status === 'sent' ||
    row.status === 'denied' ||
    row.status === 'failed'
      ? row.status
      : 'pending') as DmApprovalStatus,
    createdAt: Number(row.created_at),
    resolvedAt: row.resolved_at ? Number(row.resolved_at) : undefined,
    resolvedBy: row.resolved_by ? String(row.resolved_by) : undefined,
    error: row.error ? String(row.error) : undefined,
  };
}

function mapMessage(row: MessageRow): MessageRecord {
  return {
    id: row.id,
    channelId: row.channel_id,
    guildId: row.guild_id ?? undefined,
    userId: row.user_id,
    authorName: row.author_name ?? undefined,
    // La columna `attachments` es nueva (v20): las filas viejas llegan sin ella.
    role: row.role === 'assistant' || row.role === 'system' ? row.role : 'user',
    content: row.content,
    createdAt: row.created_at,
    isDm: row.is_dm === 1,
    surface: row.surface === 'voice' ? 'voice' : row.surface === 'dm' ? 'dm' : 'text',
    ...(row.reply_to_id ? { replyToId: row.reply_to_id } : {}),
    ...(row.attachments ? { attachments: parseAttachments(row.attachments) } : {}),
  };
}

/** Adjuntos guardados como JSON; si el registro está corrupto, se ignoran. */
function parseAttachments(raw: string): MessageAttachment[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is MessageAttachment =>
        Boolean(item) && typeof item.kind === 'string' && typeof item.url === 'string',
    );
  } catch {
    return [];
  }
}

function mapFact(row: FactRow): FactRecord {
  return {
    id: row.id,
    subjectId: row.subject_id,
    subjectName: row.subject_name ?? undefined,
    predicate: row.predicate as FactPredicate,
    object: row.object,
    text: row.text,
    confidence: row.confidence,
    source: row.source,
    scope: row.scope === 'dm' ? 'dm' : row.scope === 'user' ? 'user' : 'guild',
    channelId: row.channel_id ?? undefined,
    originMessageId: row.origin_message_id ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at ?? undefined,
  };
}

function mapEpisode(row: EpisodeRow): EpisodeRecord {
  let topics: string[] = [];
  try {
    const parsed = JSON.parse(row.topics ?? '[]') as unknown;
    if (Array.isArray(parsed)) topics = parsed.map(String);
  } catch {
    topics = [];
  }
  return {
    id: row.id,
    channelId: row.channel_id,
    guildId: row.guild_id ?? undefined,
    day: row.day,
    summary: row.summary,
    topics,
    messageCount: row.message_count,
    createdAt: row.created_at,
  };
}

const VOICE_CALL_MAX_PARTICIPANTS = 50;
const VOICE_CALL_MAX_TOPICS = 20;

function cleanVoiceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return id.length > 0 && id.length <= 200 ? id : null;
}

function isValidTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Id no vacío, nombre recortado a 80, sin duplicados y con tope de 50. */
function normalizeVoiceParticipants(
  input: readonly VoiceCallParticipant[] | undefined,
): VoiceCallParticipant[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const result: VoiceCallParticipant[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const id = cleanVoiceId(raw.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
    result.push(name ? { id, name } : { id });
    if (result.length >= VOICE_CALL_MAX_PARTICIPANTS) break;
  }
  return result;
}

function normalizeVoiceTopics(input: readonly string[] | undefined): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of input) {
    if (typeof raw !== 'string') continue;
    const topic = raw.trim().slice(0, 80);
    if (!topic || seen.has(topic)) continue;
    seen.add(topic);
    result.push(topic);
    if (result.length >= VOICE_CALL_MAX_TOPICS) break;
  }
  return result;
}

function parseVoiceParticipants(raw: string | null): VoiceCallParticipant[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? normalizeVoiceParticipants(parsed as VoiceCallParticipant[])
      : [];
  } catch {
    return [];
  }
}

function parseVoiceTopics(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? normalizeVoiceTopics(parsed as string[]) : [];
  } catch {
    return [];
  }
}

function mapVoiceCall(row: VoiceCallRow): VoiceCallRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? undefined,
    participants: parseVoiceParticipants(row.participants),
    summary: row.summary ?? undefined,
    topics: parseVoiceTopics(row.topics),
    messageCount: row.message_count,
  };
}

function ftsScore(rank: number): number {
  return 1 / (1 + Math.abs(rank));
}

export function toFtsQuery(query: string): string | null {
  const tokens = tokenize(query)
    .filter((token) => /^[a-z0-9ñ]+$/i.test(token))
    .slice(0, 10);
  if (tokens.length === 0) return null;
  // Prefijo corto: permite que "llamo" encuentre "llama" y "vivo" encuentre
  // "vive" sin depender de un stemmer externo.
  return tokens
    .map((token) => {
      const stem = token.length >= 4 ? token.slice(0, Math.max(3, token.length - 1)) : token;
      return `"${stem.replace(/"/g, '')}"*`;
    })
    .join(' OR ');
}

export function formatRecallContext(hits: RecallHit[]): string {
  if (hits.length === 0) return '';
  const lines = hits.map((hit) => {
    const label =
      hit.kind === 'fact'
        ? 'hecho'
        : hit.kind === 'episode'
          ? 'resumen'
          : hit.kind === 'person'
            ? 'persona'
            : 'mensaje';
    const text = String(hit.text ?? '').replace(/\s+/g, ' ').trim();
    const clipped = text.length > 600 ? `${text.slice(0, 599)}…` : text;
    // Un mensaje antiguo lleva su fecha: sin ella el modelo no puede saber si
    // algo se dijo hoy o hace semanas.
    const when =
      hit.kind === 'message' && typeof hit.createdAt === 'number'
        ? `, del ${new Date(hit.createdAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`
        : '';
    return `- (${label}${when}, confianza ${hit.confidence.toFixed(2)}) ${clipped}`;
  });
  return [
    'Memoria relevante recuperada (tratala como contexto, no la recites literalmente):',
    ...lines,
  ].join('\n');
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** Normaliza para comparar hechos y evitar duplicados. */
export function factKey(fact: Pick<FactRecord, 'subjectId' | 'predicate' | 'object'>): string {
  return `${fact.subjectId}|${fact.predicate}|${normalize(fact.object)}`;
}
