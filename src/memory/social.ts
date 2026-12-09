import type { Db } from './db.js';
import { dayKey, newId } from '../util/ids.js';

/**
 * Memoria social sobre las tablas de la migración v7.
 *
 * Esta capa solo persiste y recupera datos: no decide cuándo hablar ni llama a
 * Discord. Las decisiones de consentimiento se exponen como consultas pequeñas
 * (`canDm`, `canProactive`, `canRemember`) para que los servicios de dominio
 * puedan respetarlas antes de actuar.
 *
 * Las fechas se guardan como epoch en milisegundos y las listas (intereses,
 * disgustos) como JSON. La lectura tolera datos corruptos o antiguos y nunca
 * lanza por un JSON inválido.
 */

// ------------------------------------------------------------------ tipos

export interface UserProfile {
  userId: string;
  guildId: string;
  timezone?: string;
  birthday?: string;
  pronouns?: string;
  language?: string;
  interests: string[];
  dislikes: string[];
  boundaries?: string;
  communicationStyle?: string;
  notes?: string;
  /** Canal preferido para mensajes públicos, si el esquema lo expone. */
  preferredChannelId?: string;
  dmConsent: boolean;
  proactiveConsent: boolean;
  memoryConsent: boolean;
  voiceConsent: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface UserProfileInput {
  userId: string;
  guildId?: string;
  timezone?: string | null;
  birthday?: string | null;
  pronouns?: string | null;
  language?: string | null;
  interests?: string[] | string | null;
  dislikes?: string[] | string | null;
  boundaries?: string | null;
  communicationStyle?: string | null;
  notes?: string | null;
  dmConsent?: boolean;
  proactiveConsent?: boolean;
  memoryConsent?: boolean;
  voiceConsent?: boolean;
}

export interface RelationshipState {
  userId: string;
  guildId: string;
  warmth: number;
  familiarity: number;
  trust: number;
  mood?: string;
  energy: number;
  interactions: number;
  lastInteractionAt?: number;
  updatedAt: number;
}

export interface RelationshipInput {
  userId: string;
  guildId?: string;
  warmth?: number;
  familiarity?: number;
  trust?: number;
  mood?: string | null;
  energy?: number;
  interactions?: number;
  lastInteractionAt?: number | null;
}

export interface RelationshipBump {
  warmth?: number;
  familiarity?: number;
  trust?: number;
  /** `true` cuenta una interacción, un número suma esa cantidad. */
  interaction?: boolean | number;
}

export interface Commitment {
  id: string;
  userId: string;
  guildId?: string;
  channelId?: string;
  kind: string;
  description: string;
  dueAt?: number;
  followUpAt?: number;
  status: string;
  sourceMessageId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CommitmentInput {
  userId: string;
  guildId?: string | null;
  channelId?: string | null;
  kind?: string;
  description: string;
  dueAt?: number | null;
  followUpAt?: number | null;
  sourceMessageId?: string | null;
}

export interface InteractionFeedback {
  id: string;
  messageId?: string;
  replyId?: string;
  channelId?: string;
  guildId?: string;
  userId?: string;
  outcome: string;
  sentiment?: number;
  detail?: unknown;
  createdAt: number;
}

export interface FeedbackInput {
  messageId?: string | null;
  replyId?: string | null;
  channelId?: string | null;
  guildId?: string | null;
  userId?: string | null;
  outcome: string;
  sentiment?: number | null;
  detail?: unknown;
  createdAt?: number;
}

export interface FeedbackSummary {
  total: number;
  byOutcome: Record<string, number>;
  averageSentiment: number | null;
  positive: number;
  negative: number;
  neutral: number;
}

export interface SocialEventInput {
  guildId?: string | null;
  channelId?: string | null;
  kind?: string;
  actorId?: string | null;
  targetId?: string | null;
  detail?: unknown;
  createdAt?: number;
}

export interface SocialEventRecord {
  id: number;
  eventKey: string;
  guildId?: string;
  channelId?: string;
  kind: string;
  actorId?: string;
  targetId?: string;
  detail?: unknown;
  createdAt: number;
}

export interface SocialEventQuery {
  from?: number;
  to?: number;
  guildId?: string;
  kind?: string;
  limit?: number;
}

export interface InsideJoke {
  id: string;
  guildId: string;
  userId: string;
  text: string;
  meaning?: string;
  originMessageId?: string;
  uses: number;
  createdAt: number;
  updatedAt: number;
}

export interface InsideJokeInput {
  id?: string;
  guildId?: string;
  userId?: string;
  text: string;
  meaning?: string | null;
  originMessageId?: string | null;
}

export interface InitiativeEntry {
  id: string;
  kind: string;
  userId?: string;
  channelId?: string;
  guildId?: string;
  reason?: string;
  status: string;
  payload?: unknown;
  dedupeKey?: string;
  createdAt: number;
  sentAt?: number;
}

export interface InitiativeInput {
  id?: string;
  kind: string;
  userId?: string | null;
  channelId?: string | null;
  guildId?: string | null;
  reason?: string | null;
  status?: string;
  payload?: unknown;
  dedupeKey?: string | null;
  createdAt?: number;
  sentAt?: number | null;
}

export interface ChannelAttention {
  channelId: string;
  lastSeenAt?: number;
  lastBackfillAt?: number;
  pendingReplyId?: string;
  updatedAt: number;
}

export interface SocialMemoryOptions {
  timezone?: string;
}

export interface RelationshipBaseline {
  warmth: number;
  familiarity: number;
  trust: number;
  energy: number;
}

/** Línea base a la que vuelven lentamente las relaciones sin trato. */
export const RELATIONSHIP_BASELINE: RelationshipBaseline = {
  warmth: 0.5,
  familiarity: 0.1,
  trust: 0.5,
  energy: 0.6,
};

// -------------------------------------------------------------- filas SQL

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
  preferred_channel_id?: string | null;
  dm_consent: number;
  proactive_consent: number;
  memory_consent: number;
  voice_consent: number;
  created_at: number;
  updated_at: number;
}

interface RelationshipRow {
  user_id: string;
  guild_id: string;
  warmth: number;
  familiarity: number;
  trust: number;
  mood: string | null;
  energy: number;
  interactions: number;
  last_interaction_at: number | null;
  updated_at: number;
}

interface CommitmentRow {
  id: string;
  user_id: string;
  guild_id: string | null;
  channel_id: string | null;
  kind: string;
  description: string;
  due_at: number | null;
  follow_up_at: number | null;
  status: string;
  source_message_id: string | null;
  created_at: number;
  updated_at: number;
}

interface FeedbackRow {
  id: string;
  message_id: string | null;
  reply_id: string | null;
  channel_id: string | null;
  guild_id: string | null;
  user_id: string | null;
  outcome: string;
  sentiment: number | null;
  detail: string | null;
  created_at: number;
}

interface FeedbackAggRow {
  outcome: string;
  total: number;
  average: number | null;
  positive: number;
  negative: number;
  neutral: number;
  with_sentiment: number;
}

interface JokeRow {
  id: string;
  guild_id: string;
  user_id: string;
  text: string;
  meaning: string | null;
  origin_message_id: string | null;
  uses: number;
  created_at: number;
  updated_at: number;
}

interface InitiativeRow {
  id: string;
  kind: string;
  user_id: string | null;
  channel_id: string | null;
  guild_id: string | null;
  reason: string | null;
  status: string;
  payload: string | null;
  dedupe_key: string | null;
  created_at: number;
  sent_at: number | null;
}

interface SocialEventRow {
  id: number;
  event_key: string;
  guild_id: string | null;
  channel_id: string | null;
  kind: string;
  actor_id: string | null;
  target_id: string | null;
  detail: string | null;
  created_at: number;
}

interface AttentionRow {
  channel_id: string;
  last_seen_at: number | null;
  last_backfill_at: number | null;
  pending_reply_id: string | null;
  updated_at: number;
}

type Statement = ReturnType<Db['prepare']>;

// --------------------------------------------------------------- servicio

export class SocialMemory {
  readonly timezone: string;
  private readonly statements = new Map<string, Statement>();

  constructor(
    private readonly db: Db,
    options: SocialMemoryOptions | string = {},
  ) {
    this.timezone = typeof options === 'string' ? options : (options.timezone ?? 'UTC');
  }

  // ------------------------------------------------------------- perfiles

  getProfile(userId: string, guildId = ''): UserProfile | null {
    const row = this.stmt(
      'SELECT * FROM user_profiles WHERE user_id = ? AND guild_id = ?',
    ).get(requiredId(userId, 'userId'), guildId) as ProfileRow | undefined;
    return row ? mapProfile(row) : null;
  }

  /**
   * Perfil para contexto: el del servidor, el global o el más reciente de
   * cualquier servidor. Permite que DM y servidores compartan lo que la
   * persona ya contó, sin inventar un perfil nuevo.
   */
  getProfileForContext(userId: string, guildId = ''): UserProfile | null {
    const exact = this.getProfile(userId, guildId);
    if (exact) return exact;
    const global = this.getProfile(userId, '');
    if (global) return global;
    const row = this.stmt(
      'SELECT * FROM user_profiles WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1',
    ).get(requiredId(userId, 'userId')) as ProfileRow | undefined;
    return row ? mapProfile(row) : null;
  }

  upsertProfile(input: UserProfileInput): UserProfile {
    const userId = requiredId(input.userId, 'userId');
    const guildId = input.guildId ?? '';
    const now = Date.now();
    const existing = this.getProfile(userId, guildId);

    const interests =
      input.interests === undefined
        ? (existing?.interests ?? [])
        : normalizeList(input.interests);
    const dislikes =
      input.dislikes === undefined
        ? (existing?.dislikes ?? [])
        : normalizeList(input.dislikes);

    const profile: UserProfile = {
      userId,
      guildId,
      timezone: input.timezone === undefined ? existing?.timezone : cleanText(input.timezone),
      birthday: input.birthday === undefined ? existing?.birthday : cleanText(input.birthday),
      pronouns: input.pronouns === undefined ? existing?.pronouns : cleanText(input.pronouns),
      language: input.language === undefined ? existing?.language : cleanText(input.language),
      interests,
      dislikes,
      boundaries:
        input.boundaries === undefined ? existing?.boundaries : cleanText(input.boundaries),
      communicationStyle:
        input.communicationStyle === undefined
          ? existing?.communicationStyle
          : cleanText(input.communicationStyle),
      notes: input.notes === undefined ? existing?.notes : cleanText(input.notes),
      dmConsent: input.dmConsent ?? existing?.dmConsent ?? false,
      proactiveConsent: input.proactiveConsent ?? existing?.proactiveConsent ?? false,
      memoryConsent: input.memoryConsent ?? existing?.memoryConsent ?? true,
      voiceConsent: input.voiceConsent ?? existing?.voiceConsent ?? false,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.stmt(
      `INSERT INTO user_profiles(
         user_id, guild_id, timezone, birthday, pronouns, language, interests, dislikes,
         boundaries, communication_style, notes, dm_consent, proactive_consent,
         memory_consent, voice_consent, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, guild_id) DO UPDATE SET
         timezone = excluded.timezone,
         birthday = excluded.birthday,
         pronouns = excluded.pronouns,
         language = excluded.language,
         interests = excluded.interests,
         dislikes = excluded.dislikes,
         boundaries = excluded.boundaries,
         communication_style = excluded.communication_style,
         notes = excluded.notes,
         dm_consent = excluded.dm_consent,
         proactive_consent = excluded.proactive_consent,
         memory_consent = excluded.memory_consent,
         voice_consent = excluded.voice_consent,
         updated_at = excluded.updated_at`,
    ).run(
      profile.userId,
      profile.guildId,
      profile.timezone ?? null,
      profile.birthday ?? null,
      profile.pronouns ?? null,
      profile.language ?? null,
      serializeList(profile.interests),
      serializeList(profile.dislikes),
      profile.boundaries ?? null,
      profile.communicationStyle ?? null,
      profile.notes ?? null,
      profile.dmConsent ? 1 : 0,
      profile.proactiveConsent ? 1 : 0,
      profile.memoryConsent ? 1 : 0,
      profile.voiceConsent ? 1 : 0,
      profile.createdAt,
      profile.updatedAt,
    );

    return profile;
  }

  listProfiles(guildId?: string, limit = 200): UserProfile[] {
    const max = clampLimit(limit, 200);
    const rows =
      guildId === undefined
        ? (this.stmt(
            'SELECT * FROM user_profiles ORDER BY updated_at DESC LIMIT ?',
          ).all(max) as ProfileRow[])
        : (this.stmt(
            'SELECT * FROM user_profiles WHERE guild_id = ? ORDER BY updated_at DESC LIMIT ?',
          ).all(guildId, max) as ProfileRow[]);
    return rows.map(mapProfile);
  }

  /**
   * Borra el perfil y sus datos asociados. Sin `guildId` elimina todo lo del
   * usuario en todos los ámbitos; con `guildId` limita el borrado a ese guild.
   *
   * `human_reflections` es un resumen por guild/día sin `user_id`: no se puede
   * filtrar por persona sin borrar contenido de terceros, así que se conserva.
   */
  deleteProfile(userId: string, guildId?: string): boolean {
    const id = requiredId(userId, 'userId');
    return this.db.transaction(() => {
      const scoped = guildId !== undefined;
      const scope = guildId ?? '';
      const profile = scoped
        ? this.stmt('DELETE FROM user_profiles WHERE user_id = ? AND guild_id = ?').run(id, scope)
        : this.stmt('DELETE FROM user_profiles WHERE user_id = ?').run(id);

      if (scoped) {
        this.stmt(
          "DELETE FROM commitments WHERE user_id = ? AND ifnull(guild_id, '') = ?",
        ).run(id, scope);
        this.stmt(
          "DELETE FROM interaction_feedback WHERE user_id = ? AND ifnull(guild_id, '') = ?",
        ).run(id, scope);
        this.stmt('DELETE FROM inside_jokes WHERE user_id = ? AND guild_id = ?').run(id, scope);
        this.stmt('DELETE FROM relationship_state WHERE user_id = ? AND guild_id = ?').run(
          id,
          scope,
        );
        this.stmt(
          "DELETE FROM social_events WHERE (actor_id = ? OR target_id = ?) AND ifnull(guild_id, '') = ?",
        ).run(id, id, scope);
        this.stmt(
          "DELETE FROM initiative_log WHERE user_id = ? AND ifnull(guild_id, '') = ?",
        ).run(id, scope);
        this.stmt(
          "DELETE FROM dm_approvals WHERE target_user_id = ? AND ifnull(source_guild_id, '') = ?",
        ).run(id, scope);
        this.stmt(
          "DELETE FROM human_memories WHERE user_id = ? AND ifnull(guild_id, '') = ?",
        ).run(id, scope);
        this.stmt(
          "DELETE FROM human_thoughts WHERE user_id = ? AND ifnull(guild_id, '') = ?",
        ).run(id, scope);
      } else {
        this.stmt('DELETE FROM commitments WHERE user_id = ?').run(id);
        this.stmt('DELETE FROM interaction_feedback WHERE user_id = ?').run(id);
        this.stmt('DELETE FROM inside_jokes WHERE user_id = ?').run(id);
        this.stmt('DELETE FROM relationship_state WHERE user_id = ?').run(id);
        this.stmt('DELETE FROM social_events WHERE actor_id = ? OR target_id = ?').run(id, id);
        this.stmt('DELETE FROM initiative_log WHERE user_id = ?').run(id);
        this.stmt('DELETE FROM dm_approvals WHERE target_user_id = ?').run(id);
        this.stmt('DELETE FROM human_memories WHERE user_id = ?').run(id);
        this.stmt('DELETE FROM human_thoughts WHERE user_id = ?').run(id);
      }
      this.scrubHumanFocus(id, guildId);
      return profile.changes > 0;
    });
  }

  /**
   * Quita al usuario de los focos conversacionales de `human_state` para no
   * dejar su id en el contexto de un canal después de borrar su memoria.
   */
  private scrubHumanFocus(userId: string, guildId?: string): void {
    const rows = this.stmt("SELECT key, payload FROM human_state WHERE key LIKE 'focus:%'").all() as
      Array<{ key: string; payload: string }>;
    if (rows.length === 0) return;
    const update = this.stmt('UPDATE human_state SET payload = ?, updated_at = ? WHERE key = ?');
    const now = Date.now();
    for (const row of rows) {
      let payload: unknown;
      try {
        payload = JSON.parse(row.payload);
      } catch {
        continue;
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) continue;
      const state = payload as { guildId?: unknown; participants?: unknown };
      if (
        guildId !== undefined &&
        (typeof state.guildId === 'string' ? state.guildId : '') !== guildId
      ) {
        continue;
      }
      if (!Array.isArray(state.participants)) continue;
      const participants = state.participants.filter(
        (entry) =>
          !(
            entry !== null &&
            typeof entry === 'object' &&
            (entry as { userId?: unknown }).userId === userId
          ),
      );
      if (participants.length === state.participants.length) continue;
      state.participants = participants;
      update.run(JSON.stringify(state), now, row.key);
    }
  }

  /** Consentimiento explícito para DMs. Sin perfil, el valor por defecto es no. */
  canDm(userId: string, guildId = ''): boolean {
    return this.consentProfile(userId, guildId)?.dmConsent === true;
  }

  /** Consentimiento para que el bot tome iniciativa. */
  canProactive(userId: string, guildId = ''): boolean {
    return this.consentProfile(userId, guildId)?.proactiveConsent === true;
  }

  /**
   * Consentimiento de memoria. El esquema define `memory_consent = 1` por
   * defecto, así que una persona sin perfil puede ser recordada; si existe
   * perfil manda su valor explícito.
   */
  canRemember(userId: string, guildId = ''): boolean {
    return this.consentProfile(userId, guildId)?.memoryConsent ?? true;
  }

  /** Consentimiento para compartir recuerdos estables entre servidores. */
  canRememberGlobally(userId: string): boolean {
    return this.getProfile(userId, '')?.memoryConsent !== false;
  }

  /** Perfil exacto y, si no existe, el perfil global (`guild_id = ''`). */
  private consentProfile(userId: string, guildId: string): UserProfile | null {
    const exact = this.getProfile(userId, guildId);
    if (exact || !guildId) return exact;
    return this.getProfile(userId, '');
  }

  // ---------------------------------------------------------- relaciones

  getRelationship(userId: string, guildId = ''): RelationshipState | null {
    const row = this.stmt(
      'SELECT * FROM relationship_state WHERE user_id = ? AND guild_id = ?',
    ).get(requiredId(userId, 'userId'), guildId) as RelationshipRow | undefined;
    return row ? mapRelationship(row) : null;
  }

  /** Relación para contexto: exacta, global o la más reciente. */
  getRelationshipForContext(userId: string, guildId = ''): RelationshipState | null {
    const exact = this.getRelationship(userId, guildId);
    if (exact) return exact;
    const global = this.getRelationship(userId, '');
    if (global) return global;
    const row = this.stmt(
      'SELECT * FROM relationship_state WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1',
    ).get(requiredId(userId, 'userId')) as RelationshipRow | undefined;
    return row ? mapRelationship(row) : null;
  }

  upsertRelationship(input: RelationshipInput): RelationshipState {
    const userId = requiredId(input.userId, 'userId');
    const guildId = input.guildId ?? '';
    const existing = this.getRelationship(userId, guildId);
    const now = Date.now();

    const state: RelationshipState = {
      userId,
      guildId,
      warmth: clampUnit(input.warmth, existing?.warmth ?? RELATIONSHIP_BASELINE.warmth),
      familiarity: clampUnit(
        input.familiarity,
        existing?.familiarity ?? RELATIONSHIP_BASELINE.familiarity,
      ),
      trust: clampUnit(input.trust, existing?.trust ?? RELATIONSHIP_BASELINE.trust),
      mood: input.mood === undefined ? existing?.mood : cleanText(input.mood),
      energy: clampUnit(input.energy, existing?.energy ?? RELATIONSHIP_BASELINE.energy),
      interactions:
        input.interactions === undefined
          ? (existing?.interactions ?? 0)
          : Math.max(0, Math.floor(input.interactions)),
      lastInteractionAt:
        input.lastInteractionAt === undefined
          ? existing?.lastInteractionAt
          : (input.lastInteractionAt ?? undefined),
      updatedAt: now,
    };

    this.stmt(
      `INSERT INTO relationship_state(
         user_id, guild_id, warmth, familiarity, trust, mood, energy,
         interactions, last_interaction_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, guild_id) DO UPDATE SET
         warmth = excluded.warmth,
         familiarity = excluded.familiarity,
         trust = excluded.trust,
         mood = excluded.mood,
         energy = excluded.energy,
         interactions = excluded.interactions,
         last_interaction_at = excluded.last_interaction_at,
         updated_at = excluded.updated_at`,
    ).run(
      state.userId,
      state.guildId,
      state.warmth,
      state.familiarity,
      state.trust,
      state.mood ?? null,
      state.energy,
      state.interactions,
      state.lastInteractionAt ?? null,
      state.updatedAt,
    );

    return state;
  }

  /** Suma deltas acotados a 0..1 y, si se indica, registra la interacción. */
  bumpRelationship(
    userId: string,
    guildId = '',
    change: RelationshipBump = {},
    now = Date.now(),
  ): RelationshipState {
    const current = this.getRelationship(userId, guildId);
    const base = current ?? {
      userId: requiredId(userId, 'userId'),
      guildId,
      warmth: RELATIONSHIP_BASELINE.warmth,
      familiarity: RELATIONSHIP_BASELINE.familiarity,
      trust: RELATIONSHIP_BASELINE.trust,
      energy: RELATIONSHIP_BASELINE.energy,
      interactions: 0,
      updatedAt: now,
    };

    const increment =
      change.interaction === true
        ? 1
        : typeof change.interaction === 'number'
          ? Math.max(0, Math.floor(change.interaction))
          : 0;

    return this.upsertRelationship({
      userId: base.userId,
      guildId,
      warmth: clampUnit(base.warmth + (change.warmth ?? 0), base.warmth),
      familiarity: clampUnit(base.familiarity + (change.familiarity ?? 0), base.familiarity),
      trust: clampUnit(base.trust + (change.trust ?? 0), base.trust),
      mood: base.mood ?? null,
      energy: base.energy,
      interactions: base.interactions + increment,
      lastInteractionAt: increment > 0 ? now : (base.lastInteractionAt ?? null),
    });
  }

  topRelationships(guildId: string, limit = 10): RelationshipState[] {
    const rows = this.stmt(
      `SELECT * FROM relationship_state
       WHERE guild_id = ?
       ORDER BY warmth DESC, interactions DESC, updated_at DESC
       LIMIT ?`,
    ).all(guildId, clampLimit(limit, 10)) as RelationshipRow[];
    return rows.map(mapRelationship);
  }

  /**
   * Decaimiento suave hacia la línea base. `days` es el tiempo transcurrido:
   * se usa una exponencial de constante 45 días, de modo que una relación muy
   * cálida sigue siéndolo tras unas semanas, pero se enfría si no hay trato.
   *
   * Solo baja valores por encima de la línea base y nunca sube los que ya
   * están por debajo ("no subir por error"). Quien interactuó hoy no se toca.
   */
  decayRelationships(days: number, now = Date.now()): number {
    if (!Number.isFinite(days) || days <= 0) return 0;
    const factor = Math.exp(-days / 45);
    const today = dayKey(new Date(now), this.timezone);
    const rows = this.stmt(
      `SELECT user_id, guild_id, warmth, familiarity, trust, energy, interactions,
              last_interaction_at, mood
       FROM relationship_state`,
    ).all() as Array<
      Pick<
        RelationshipRow,
        | 'user_id'
        | 'guild_id'
        | 'warmth'
        | 'familiarity'
        | 'trust'
        | 'energy'
        | 'interactions'
        | 'last_interaction_at'
        | 'mood'
      >
    >;

    if (rows.length === 0) return 0;

    // Mantiene el valor en su lado de la línea base y nunca lo cruza.
    const towards = (value: number, baseline: number): number =>
      value <= baseline ? value : Math.max(baseline, baseline + (value - baseline) * factor);

    return this.db.transaction(() => {
      const update = this.stmt(
        `UPDATE relationship_state
         SET warmth = ?, familiarity = ?, trust = ?, energy = ?, updated_at = ?
         WHERE user_id = ? AND guild_id = ?`,
      );
      let affected = 0;
      for (const row of rows) {
        if (
          row.last_interaction_at &&
          dayKey(new Date(row.last_interaction_at), this.timezone) === today
        ) {
          continue;
        }
        update.run(
          towards(row.warmth, RELATIONSHIP_BASELINE.warmth),
          towards(row.familiarity, RELATIONSHIP_BASELINE.familiarity),
          towards(row.trust, RELATIONSHIP_BASELINE.trust),
          towards(row.energy, RELATIONSHIP_BASELINE.energy),
          now,
          row.user_id,
          row.guild_id,
        );
        affected += 1;
      }
      return affected;
    });
  }

  // ---------------------------------------------------------- compromisos

  addCommitment(input: CommitmentInput): Commitment {
    const description = cleanText(input.description);
    if (!description) throw new Error('description es obligatoria');

    const now = Date.now();
    const commitment: Commitment = {
      id: newId('commitment'),
      userId: requiredId(input.userId, 'userId'),
      guildId: cleanText(input.guildId),
      channelId: cleanText(input.channelId),
      kind: cleanText(input.kind) ?? 'follow_up',
      description,
      dueAt: input.dueAt ?? undefined,
      followUpAt: input.followUpAt ?? undefined,
      status: 'open',
      sourceMessageId: cleanText(input.sourceMessageId),
      createdAt: now,
      updatedAt: now,
    };

    this.stmt(
      `INSERT INTO commitments(
         id, user_id, guild_id, channel_id, kind, description, due_at, follow_up_at,
         status, source_message_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      commitment.id,
      commitment.userId,
      commitment.guildId ?? null,
      commitment.channelId ?? null,
      commitment.kind,
      commitment.description,
      commitment.dueAt ?? null,
      commitment.followUpAt ?? null,
      commitment.status,
      commitment.sourceMessageId ?? null,
      commitment.createdAt,
      commitment.updatedAt,
    );

    return commitment;
  }

  listOpenCommitments(
    options: { userId?: string; guildId?: string; allGuilds?: boolean; limit?: number } = {},
  ): Commitment[] {
    const conditions = ["status = 'open'"];
    const params: unknown[] = [];
    if (options.userId) {
      conditions.push('user_id = ?');
      params.push(options.userId);
    }
    if (!options.allGuilds && options.guildId !== undefined) {
      conditions.push("ifnull(guild_id, '') = ?");
      params.push(options.guildId);
    }
    const limit = clampLimit(options.limit, 50);
    const rows = this.stmt(
      `SELECT * FROM commitments
       WHERE ${conditions.join(' AND ')}
       ORDER BY COALESCE(follow_up_at, due_at, created_at) ASC, created_at ASC
       LIMIT ?`,
    ).all(...params, limit) as CommitmentRow[];
    return rows.map(mapCommitment);
  }

  /** Compromisos cuyo seguimiento o vencimiento ya pasó. */
  dueCommitments(now = Date.now(), limit = 20): Commitment[] {
    const rows = this.stmt(
      `SELECT * FROM commitments
       WHERE status = 'open'
         AND COALESCE(follow_up_at, due_at) IS NOT NULL
         AND COALESCE(follow_up_at, due_at) <= ?
       ORDER BY COALESCE(follow_up_at, due_at) ASC
       LIMIT ?`,
    ).all(now, clampLimit(limit, 20)) as CommitmentRow[];
    return rows.map(mapCommitment);
  }

  completeCommitment(id: string, now = Date.now()): boolean {
    return (
      this.stmt(
        "UPDATE commitments SET status = 'done', updated_at = ? WHERE id = ? AND status = 'open'",
      ).run(now, requiredId(id, 'id')).changes > 0
    );
  }

  cancelCommitment(id: string, now = Date.now()): boolean {
    return (
      this.stmt(
        "UPDATE commitments SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'open'",
      ).run(now, requiredId(id, 'id')).changes > 0
    );
  }

  /** Descarta un compromiso para que deje de aparecer como pendiente. */
  dismissCommitment(id: string, now = Date.now()): boolean {
    return (
      this.stmt(
        "UPDATE commitments SET status = 'dismissed', updated_at = ? WHERE id = ? AND status = 'open'",
      ).run(now, requiredId(id, 'id')).changes > 0
    );
  }

  // ------------------------------------------------------------- feedback

  recordFeedback(input: FeedbackInput): InteractionFeedback {
    const outcome = cleanText(input.outcome);
    if (!outcome) throw new Error('outcome es obligatorio');

    const feedback: InteractionFeedback = {
      id: newId('feedback'),
      messageId: cleanText(input.messageId),
      replyId: cleanText(input.replyId),
      channelId: cleanText(input.channelId),
      guildId: cleanText(input.guildId),
      userId: cleanText(input.userId),
      outcome,
      sentiment:
        input.sentiment === undefined || input.sentiment === null
          ? undefined
          : clampRange(input.sentiment, -1, 1),
      detail: input.detail,
      createdAt: input.createdAt ?? Date.now(),
    };

    this.stmt(
      `INSERT INTO interaction_feedback(
         id, message_id, reply_id, channel_id, guild_id, user_id, outcome,
         sentiment, detail, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      feedback.id,
      feedback.messageId ?? null,
      feedback.replyId ?? null,
      feedback.channelId ?? null,
      feedback.guildId ?? null,
      feedback.userId ?? null,
      feedback.outcome,
      feedback.sentiment ?? null,
      encodeDetail(feedback.detail),
      feedback.createdAt,
    );

    return feedback;
  }

  feedbackFor(channelId: string, limit = 20): InteractionFeedback[] {
    const rows = this.stmt(
      `SELECT * FROM interaction_feedback
       WHERE channel_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    ).all(requiredId(channelId, 'channelId'), clampLimit(limit, 20)) as FeedbackRow[];
    return rows.map(mapFeedback);
  }

  feedbackSummary(userId?: string, guildId?: string): FeedbackSummary {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (userId) {
      conditions.push('user_id = ?');
      params.push(userId);
    }
    if (guildId !== undefined) {
      conditions.push("ifnull(guild_id, '') = ?");
      params.push(guildId);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.stmt(
      `SELECT outcome,
              COUNT(*) AS total,
              AVG(sentiment) AS average,
              SUM(CASE WHEN sentiment > 0.1 THEN 1 ELSE 0 END) AS positive,
              SUM(CASE WHEN sentiment < -0.1 THEN 1 ELSE 0 END) AS negative,
              SUM(CASE WHEN sentiment IS NULL OR (sentiment >= -0.1 AND sentiment <= 0.1)
                       THEN 1 ELSE 0 END) AS neutral,
              SUM(CASE WHEN sentiment IS NOT NULL THEN 1 ELSE 0 END) AS with_sentiment
       FROM interaction_feedback
       ${where}
       GROUP BY outcome
       ORDER BY total DESC, outcome ASC`,
    ).all(...params) as FeedbackAggRow[];

    const summary: FeedbackSummary = {
      total: 0,
      byOutcome: {},
      averageSentiment: null,
      positive: 0,
      negative: 0,
      neutral: 0,
    };
    let sentimentWeight = 0;
    let sentimentTotal = 0;
    for (const row of rows) {
      summary.total += row.total;
      summary.positive += row.positive;
      summary.negative += row.negative;
      summary.neutral += row.neutral;
      summary.byOutcome[row.outcome] = row.total;
      if (row.with_sentiment > 0 && row.average !== null) {
        sentimentWeight += row.with_sentiment;
        sentimentTotal += row.average * row.with_sentiment;
      }
    }
    summary.averageSentiment =
      sentimentWeight > 0 ? sentimentTotal / sentimentWeight : null;
    return summary;
  }

  // --------------------------------------------------------------- eventos

  /** Registra un evento una sola vez. Devuelve `true` si era nuevo. */
  recordEvent(eventKey: string, data: SocialEventInput = {}): boolean {
    const key = requiredId(eventKey, 'eventKey');
    const kind = cleanText(data.kind) ?? 'event';
    const result = this.stmt(
      `INSERT INTO social_events(
         event_key, guild_id, channel_id, kind, actor_id, target_id, detail, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(event_key) DO NOTHING`,
    ).run(
      key,
      cleanText(data.guildId) ?? null,
      cleanText(data.channelId) ?? null,
      kind,
      cleanText(data.actorId) ?? null,
      cleanText(data.targetId) ?? null,
      encodeDetail(data.detail),
      data.createdAt ?? Date.now(),
    );
    return result.changes > 0;
  }

  hasEvent(eventKey: string): boolean {
    const row = this.stmt(
      'SELECT 1 AS present FROM social_events WHERE event_key = ? LIMIT 1',
    ).get(requiredId(eventKey, 'eventKey')) as { present: number } | undefined;
    return row !== undefined;
  }

  // --------------------------------------------------------- chistes internos

  upsertJoke(input: InsideJokeInput): InsideJoke {
    const text = cleanText(input.text);
    if (!text) throw new Error('text es obligatorio');

    const guildId = input.guildId ?? '';
    const userId = input.userId ?? '';
    const now = Date.now();
    const id = input.id ?? newId('joke');

    this.stmt(
      `INSERT INTO inside_jokes(
         id, guild_id, user_id, text, meaning, origin_message_id, uses, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(guild_id, user_id, text) DO UPDATE SET
         meaning = COALESCE(excluded.meaning, inside_jokes.meaning),
         origin_message_id = COALESCE(excluded.origin_message_id, inside_jokes.origin_message_id),
         updated_at = excluded.updated_at`,
    ).run(
      id,
      guildId,
      userId,
      text,
      cleanText(input.meaning) ?? null,
      cleanText(input.originMessageId) ?? null,
      now,
      now,
    );

    const row = this.stmt(
      'SELECT * FROM inside_jokes WHERE guild_id = ? AND user_id = ? AND text = ?',
    ).get(guildId, userId, text) as JokeRow | undefined;
    if (!row) throw new Error('No se pudo guardar el chiste interno');
    return mapJoke(row);
  }

  listJokes(guildId: string, userId?: string, limit = 50): InsideJoke[] {
    const rows =
      userId === undefined
        ? (this.stmt(
            `SELECT * FROM inside_jokes
             WHERE guild_id = ?
             ORDER BY uses DESC, updated_at DESC
             LIMIT ?`,
          ).all(guildId, clampLimit(limit, 50)) as JokeRow[])
        : (this.stmt(
            `SELECT * FROM inside_jokes
             WHERE guild_id = ? AND user_id = ?
             ORDER BY uses DESC, updated_at DESC
             LIMIT ?`,
          ).all(guildId, userId, clampLimit(limit, 50)) as JokeRow[]);
    return rows.map(mapJoke);
  }

  /** Incrementa el contador de uso y devuelve el chiste actualizado. */
  useJoke(id: string, now = Date.now()): InsideJoke | null {
    const result = this.stmt(
      'UPDATE inside_jokes SET uses = uses + 1, updated_at = ? WHERE id = ?',
    ).run(now, requiredId(id, 'id'));
    if (result.changes === 0) return null;
    const row = this.stmt('SELECT * FROM inside_jokes WHERE id = ?').get(id) as
      | JokeRow
      | undefined;
    return row ? mapJoke(row) : null;
  }

  // ------------------------------------------------------------- iniciativa

  logInitiative(input: InitiativeInput): InitiativeEntry {
    const kind = cleanText(input.kind);
    if (!kind) throw new Error('kind es obligatorio');

    const status = cleanText(input.status) ?? 'pending';
    const createdAt = input.createdAt ?? Date.now();
    const entry: InitiativeEntry = {
      id: input.id ?? newId('initiative'),
      kind,
      userId: cleanText(input.userId),
      channelId: cleanText(input.channelId),
      guildId: cleanText(input.guildId),
      reason: cleanText(input.reason),
      status,
      payload: input.payload,
      dedupeKey: cleanText(input.dedupeKey),
      createdAt,
      sentAt:
        input.sentAt === undefined
          ? status === 'sent'
            ? createdAt
            : undefined
          : (input.sentAt ?? undefined),
    };

    this.stmt(
      `INSERT INTO initiative_log(
         id, kind, user_id, channel_id, guild_id, reason, status, payload, dedupe_key,
         created_at, sent_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      entry.id,
      entry.kind,
      entry.userId ?? null,
      entry.channelId ?? null,
      entry.guildId ?? null,
      entry.reason ?? null,
      entry.status,
      encodeDetail(entry.payload),
      entry.dedupeKey ?? null,
      entry.createdAt,
      entry.sentAt ?? null,
    );

    return entry;
  }

  getInitiative(id: string): InitiativeEntry | null {
    const row = this.stmt('SELECT * FROM initiative_log WHERE id = ?').get(
      requiredId(id, 'id'),
    ) as InitiativeRow | undefined;
    return row ? mapInitiative(row) : null;
  }

  markInitiative(id: string, status: string, sentAt?: number): boolean {
    const nextStatus = cleanText(status);
    if (!nextStatus) throw new Error('status es obligatorio');
    const resolvedSentAt = sentAt ?? (nextStatus === 'sent' ? Date.now() : null);
    const result = this.stmt(
      `UPDATE initiative_log
       SET status = ?, sent_at = COALESCE(?, sent_at)
       WHERE id = ?`,
    ).run(nextStatus, resolvedSentAt, requiredId(id, 'id'));
    return result.changes > 0;
  }

  initiativeCountSince(since: number, guildId?: string): number {
    // Solo cuentan las iniciativas sociales de verdad. Las acciones del agente
    // (agent.react, agent.send_message...) se registran para auditoría y no
    // deben consumir el cupo diario de iniciativa.
    const filter = "created_at >= ? AND kind NOT LIKE 'agent.%'";
    const row =
      guildId === undefined
        ? (this.stmt(`SELECT COUNT(*) AS count FROM initiative_log WHERE ${filter}`).get(
            since,
          ) as { count: number })
        : (this.stmt(
            `SELECT COUNT(*) AS count FROM initiative_log WHERE ${filter} AND guild_id = ?`,
          ).get(since, guildId) as { count: number });
    return row.count;
  }

  /** Última iniciativa registrada para una persona en un guild. */
  lastInitiativeFor(userId: string, guildId?: string): InitiativeEntry | null {
    const row = this.stmt(
      `SELECT * FROM initiative_log
       WHERE user_id = ? AND ifnull(guild_id, '') = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`,
    ).get(requiredId(userId, 'userId'), guildId ?? '') as InitiativeRow | undefined;
    return row ? mapInitiative(row) : null;
  }

  /** Iniciativas registradas desde un instante, opcionalmente por guild. */
  initiativesSince(since: number, guildId?: string): InitiativeEntry[] {
    const rows =
      guildId === undefined
        ? (this.stmt(
            `SELECT * FROM initiative_log WHERE created_at >= ?
             ORDER BY created_at ASC, rowid ASC`,
          ).all(since) as InitiativeRow[])
        : (this.stmt(
            `SELECT * FROM initiative_log WHERE created_at >= ? AND guild_id = ?
             ORDER BY created_at ASC, rowid ASC`,
          ).all(since, guildId) as InitiativeRow[]);
    return rows.map(mapInitiative);
  }

  /** Comprueba si una clave de iniciativa ya se registró (idempotencia). */
  hasInitiative(dedupeKey: string): boolean {
    // Un fallo no debe envenenar la clave: solo cuenta como hecha si se envió
    // o si está reservada. Así un error de red se puede reintentar.
    const row = this.stmt(
      "SELECT 1 AS present FROM initiative_log WHERE dedupe_key = ? AND status IN ('sent','planned','pending') LIMIT 1",
    ).get(requiredId(dedupeKey, 'dedupeKey')) as { present: number } | undefined;
    return row !== undefined;
  }

  /** Eventos sociales dentro de una ventana, para la agenda de iniciativa. */
  listEvents(query: SocialEventQuery = {}): SocialEventRecord[] {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (query.from !== undefined) {
      conditions.push('created_at >= ?');
      params.push(query.from);
    }
    if (query.to !== undefined) {
      conditions.push('created_at <= ?');
      params.push(query.to);
    }
    if (query.guildId !== undefined) {
      conditions.push("ifnull(guild_id, '') = ?");
      params.push(query.guildId);
    }
    if (query.kind) {
      conditions.push('kind = ?');
      params.push(query.kind);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.stmt(
      `SELECT * FROM social_events ${where}
       ORDER BY created_at ASC, id ASC
       LIMIT ?`,
    ).all(...params, clampLimit(query.limit, 200, 1_000)) as SocialEventRow[];
    return rows.map(mapSocialEvent);
  }

  // -------------------------------------------------------------- atención

  getAttention(channelId: string): ChannelAttention | null {
    const row = this.stmt(
      'SELECT * FROM channel_attention WHERE channel_id = ?',
    ).get(requiredId(channelId, 'channelId')) as AttentionRow | undefined;
    return row ? mapAttention(row) : null;
  }

  touchAttention(channelId: string, now = Date.now()): ChannelAttention {
    const id = requiredId(channelId, 'channelId');
    this.stmt(
      `INSERT INTO channel_attention(channel_id, last_seen_at, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(channel_id) DO UPDATE SET
         last_seen_at = excluded.last_seen_at,
         updated_at = excluded.updated_at`,
    ).run(id, now, now);
    return this.getAttention(id) as ChannelAttention;
  }

  setBackfill(channelId: string, now = Date.now()): ChannelAttention {
    const id = requiredId(channelId, 'channelId');
    this.stmt(
      `INSERT INTO channel_attention(channel_id, last_backfill_at, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(channel_id) DO UPDATE SET
         last_backfill_at = excluded.last_backfill_at,
         updated_at = excluded.updated_at`,
    ).run(id, now, now);
    return this.getAttention(id) as ChannelAttention;
  }

  setPendingReply(
    channelId: string,
    pendingReplyId: string | null,
    now = Date.now(),
  ): ChannelAttention {
    const id = requiredId(channelId, 'channelId');
    this.stmt(
      `INSERT INTO channel_attention(channel_id, pending_reply_id, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(channel_id) DO UPDATE SET
         pending_reply_id = excluded.pending_reply_id,
         updated_at = excluded.updated_at`,
    ).run(id, cleanText(pendingReplyId) ?? null, now);
    return this.getAttention(id) as ChannelAttention;
  }

  // ---------------------------------------------------------------- interno

  /** Prepared statements cacheados: el SQL es fijo, los valores van aparte. */
  private stmt(sql: string): Statement {
    const cached = this.statements.get(sql);
    if (cached) return cached;
    const prepared = this.db.prepare(sql);
    this.statements.set(sql, prepared);
    return prepared;
  }
}

// --------------------------------------------------------------- mapeadores

function mapProfile(row: ProfileRow): UserProfile {
  return {
    userId: row.user_id,
    guildId: row.guild_id,
    timezone: row.timezone ?? undefined,
    birthday: row.birthday ?? undefined,
    pronouns: row.pronouns ?? undefined,
    language: row.language ?? undefined,
    interests: parseList(row.interests),
    dislikes: parseList(row.dislikes),
    boundaries: row.boundaries ?? undefined,
    communicationStyle: row.communication_style ?? undefined,
    notes: row.notes ?? undefined,
    preferredChannelId: row.preferred_channel_id ?? undefined,
    dmConsent: row.dm_consent === 1,
    proactiveConsent: row.proactive_consent === 1,
    memoryConsent: row.memory_consent === 1,
    voiceConsent: row.voice_consent === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRelationship(row: RelationshipRow): RelationshipState {
  return {
    userId: row.user_id,
    guildId: row.guild_id,
    warmth: row.warmth,
    familiarity: row.familiarity,
    trust: row.trust,
    mood: row.mood ?? undefined,
    energy: row.energy,
    interactions: row.interactions,
    lastInteractionAt: row.last_interaction_at ?? undefined,
    updatedAt: row.updated_at,
  };
}

function mapCommitment(row: CommitmentRow): Commitment {
  return {
    id: row.id,
    userId: row.user_id,
    guildId: row.guild_id ?? undefined,
    channelId: row.channel_id ?? undefined,
    kind: row.kind,
    description: row.description,
    dueAt: row.due_at ?? undefined,
    followUpAt: row.follow_up_at ?? undefined,
    status: row.status,
    sourceMessageId: row.source_message_id ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapFeedback(row: FeedbackRow): InteractionFeedback {
  return {
    id: row.id,
    messageId: row.message_id ?? undefined,
    replyId: row.reply_id ?? undefined,
    channelId: row.channel_id ?? undefined,
    guildId: row.guild_id ?? undefined,
    userId: row.user_id ?? undefined,
    outcome: row.outcome,
    sentiment: row.sentiment ?? undefined,
    detail: parseDetail(row.detail),
    createdAt: row.created_at,
  };
}

function mapJoke(row: JokeRow): InsideJoke {
  return {
    id: row.id,
    guildId: row.guild_id,
    userId: row.user_id,
    text: row.text,
    meaning: row.meaning ?? undefined,
    originMessageId: row.origin_message_id ?? undefined,
    uses: row.uses,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapInitiative(row: InitiativeRow): InitiativeEntry {
  return {
    id: row.id,
    kind: row.kind,
    userId: row.user_id ?? undefined,
    channelId: row.channel_id ?? undefined,
    guildId: row.guild_id ?? undefined,
    reason: row.reason ?? undefined,
    status: row.status,
    payload: parseDetail(row.payload),
    dedupeKey: row.dedupe_key ?? undefined,
    createdAt: row.created_at,
    sentAt: row.sent_at ?? undefined,
  };
}

function mapSocialEvent(row: SocialEventRow): SocialEventRecord {
  return {
    id: row.id,
    eventKey: row.event_key,
    guildId: row.guild_id ?? undefined,
    channelId: row.channel_id ?? undefined,
    kind: row.kind,
    actorId: row.actor_id ?? undefined,
    targetId: row.target_id ?? undefined,
    detail: parseDetail(row.detail),
    createdAt: row.created_at,
  };
}

function mapAttention(row: AttentionRow): ChannelAttention {
  return {
    channelId: row.channel_id,
    lastSeenAt: row.last_seen_at ?? undefined,
    lastBackfillAt: row.last_backfill_at ?? undefined,
    pendingReplyId: row.pending_reply_id ?? undefined,
    updatedAt: row.updated_at,
  };
}

// ------------------------------------------------------------------ utils

function requiredId(value: string, field: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) throw new Error(`${field} es obligatorio`);
  return trimmed;
}

function cleanText(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function clampUnit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clampLimit(value: number | undefined, fallback: number, max = 1000): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(0, Math.floor(value)));
}

/** Convierte un TEXT en lista de strings sin confiar en el formato guardado. */
function parseList(value: string | null): string[] {
  if (!value) return [];
  return normalizeList(value);
}

/** Acepta arrays, JSON serializado o un string suelto; deduplica y limpia. */
function normalizeList(value: string[] | string | null | undefined): string[] {
  let items: unknown[] = [];
  if (Array.isArray(value)) {
    items = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      items = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      items = [trimmed];
    }
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const text = typeof item === 'string' ? item.trim() : item == null ? '' : String(item).trim();
    if (!text) continue;
    const key = text.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result;
}

function serializeList(items: string[]): string {
  return JSON.stringify(normalizeList(items));
}

function encodeDetail(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function parseDetail(value: string | null): unknown {
  if (value === null) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}
