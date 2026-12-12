import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { Db } from '../memory/db.js';
import type { MemoryStore } from '../memory/store.js';

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora HH:MM');

/** Conexión de IA reutilizada por el cerebro que responde y el que decide. */
export const aiConnectionSettingsSchema = z.object({
  provider: z.enum(['openclaw', 'openai-compatible', 'anthropic']),
  baseUrl: z.string().min(1).max(500),
  model: z.string().min(1).max(200),
  agentId: z.string().min(1).max(100),
  temperature: z.number().min(0).max(2),
  topP: z.number().min(0).max(1),
  frequencyPenalty: z.number().min(-2).max(2),
  presencePenalty: z.number().min(-2).max(2),
  stop: z.array(z.string().max(64)).max(4),
  seed: z.number().int().min(0).max(2_147_483_647).optional(),
  maxTokens: z.number().int().min(1).max(32_000),
  timeoutMs: z.number().int().min(1_000).max(120_000),
  maxRetries: z.number().int().min(0).max(5),
  streaming: z.boolean(),
});

/**
 * Tareas a las que se puede asignar un modelo propio. `provider` vacío
 * significa «heredar»: se usa la conexión principal (`connections.ai`, o
 * `judgeAi` para el juez si `useSeparateJudge` está activo).
 */
export const MODEL_ROLES = [
  'reply',
  'judge',
  'agent',
  'vision',
  'voice',
  'summary',
  'extraction',
  'image',
] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

export const roleModelSchema = z.object({
  /** Id de proveedor del catálogo (`src/brain/catalog.ts`); '' = heredar. */
  provider: z.string().max(40).regex(/^[a-z0-9-]*$/),
  model: z.string().max(200),
});
export type RoleModel = z.infer<typeof roleModelSchema>;

export const providerConnectionSchema = z.object({
  /** Vacío = URL por defecto del catálogo. */
  baseUrl: z.string().max(500),
});

export const runtimeSettingsSchema = z.object({
  settingsVersion: z.number().int().min(1).max(1_000).default(2),
  participation: z.object({
    replyCooldownMs: z.number().int().min(0).max(86_400_000),
    chimeCooldownMs: z.number().int().min(0).max(86_400_000),
    reactCooldownMs: z.number().int().min(0).max(86_400_000),
    maxRepliesPerHour: z.number().int().min(1).max(120),
    antiRepetition: z.boolean(),
    contextualReplies: z.boolean(),
    quietHours: z.object({
      enabled: z.boolean(),
      start: timeSchema,
      end: timeSchema,
      timezone: z.string().min(1),
    }),
  }),
  behavior: z.object({
    streamReplies: z.boolean(),
    longReplyThreads: z.boolean(),
    mentionAuthor: z.boolean(),
    reactionsEnabled: z.boolean(),
    stickersEnabled: z.boolean(),
    gifsEnabled: z.boolean(),
    memesEnabled: z.boolean(),
    maxResponseChars: z.number().int().min(100).max(1_900),
    historyWindow: z.number().int().min(0).max(100),
    moderationEnabled: z.boolean(),
    moderationDeleteSpam: z.boolean(),
    /** Pausa global: el bot escucha y recuerda, pero no responde ni toma iniciativa. */
    paused: z.boolean().default(false),
  }),
  memory: z.object({
    recallTopK: z.number().int().min(1).max(20),
    minConfidence: z.number().min(0).max(1),
    retentionDays: z.number().int().min(1).max(3_650),
    semanticRecall: z.boolean(),
  }),
  voice: z.object({
    enabled: z.boolean(),
    ttsEnabled: z.boolean(),
    sttEnabled: z.boolean(),
    maxChars: z.number().int().min(1).max(2_000),
    bargeIn: z.boolean(),
    respondToAll: z.boolean(),
    streaming: z.boolean(),
    turnQuietMs: z.number().int().min(200).max(3_000),
    dmAnnounce: z.boolean(),
    minRms: z.number().min(0.001).max(0.2),
    minSpeechRatio: z.number().min(0).max(1),
    idleTimeoutSeconds: z.number().int().min(10).max(3_600),
    maxSessionMinutes: z.number().int().min(1).max(240),
  }),
  budget: z.object({
    dailyCents: z.number().min(0),
    costInputPerMTok: z.number().min(0),
    costOutputPerMTok: z.number().min(0),
  }),
  presence: z.object({
    activities: z.array(z.string().max(120)).max(10),
    intervalMs: z.number().int().min(30_000).max(86_400_000),
    status: z.enum(['online', 'idle', 'dnd', 'invisible']),
    customStatus: z.string().max(128),
    customEmoji: z.string().max(16),
    /** Ella elige su estatus, foto y banner dentro de estos límites. */
    selfExpression: z.object({
      enabled: z.boolean(),
      status: z.boolean(),
      avatar: z.boolean(),
      banner: z.boolean(),
      /** Revisa por su cuenta cómo se siente y si quiere cambiar algo. */
      autonomous: z.boolean(),
      minHoursBetweenImageChanges: z.number().min(0).max(168),
      dailyImageChanges: z.number().int().min(0).max(10),
    }),
  }),
  summary: z.object({
    hour: z.number().int().min(0).max(23),
    minMessages: z.number().int().min(1).max(10_000),
  }),
  identity: z.object({
    name: z.string().min(1).max(32),
    nickname: z.string().max(32),
    language: z.enum(['es', 'en', 'auto']),
    tone: z.string().max(500),
    emoji: z.string().max(16),
    systemPrompt: z.string().max(20_000),
  }),
  humanity: z.object({
    enabled: z.boolean(),
    timing: z.object({
      enabled: z.boolean(),
      readDelayMinMs: z.number().int().min(0).max(60_000),
      readDelayMaxMs: z.number().int().min(0).max(120_000),
      perCharMs: z.number().min(0).max(200),
      typingCharsPerSecond: z.number().min(1).max(100),
      maxTypingMs: z.number().int().min(500).max(60_000),
      segmentPauseMs: z.number().int().min(0).max(10_000),
      burstChance: z.number().min(0).max(1),
      maxBurstMessages: z.number().int().min(1).max(5),
      doubleTextChance: z.number().min(0).max(1),
      selfCorrectChance: z.number().min(0).max(1),
      lateReplyChance: z.number().min(0).max(1),
      lateReplyMinMs: z.number().int().min(0).max(86_400_000),
      lateReplyMaxMs: z.number().int().min(0).max(86_400_000),
    }),
    attention: z.object({
      enabled: z.boolean(),
      catchUp: z.boolean(),
      catchUpWindowHours: z.number().int().min(1).max(168),
      catchUpMaxMessages: z.number().int().min(1).max(500),
      catchUpMaxActions: z.number().int().min(0).max(5),
      quietRespect: z.boolean(),
    }),
    initiative: z.object({
      enabled: z.boolean(),
      dmEnabled: z.boolean(),
      followUps: z.boolean(),
      greetings: z.boolean(),
      welcome: z.boolean(),
      birthdays: z.boolean(),
      events: z.boolean(),
      maxPerDay: z.number().int().min(0).max(20),
      cooldownMs: z.number().int().min(0).max(604_800_000),
    }),
    relationship: z.object({
      enabled: z.boolean(),
      extraction: z.boolean(),
      decayDays: z.number().int().min(1).max(3_650),
      insideJokes: z.boolean(),
    }),
    actions: z.object({
      threads: z.boolean(),
      polls: z.boolean(),
      pins: z.boolean(),
      forwards: z.boolean(),
      invites: z.boolean(),
      mediaOnly: z.boolean(),
      customEmojis: z.boolean(),
      linkReading: z.boolean(),
      attachments: z.boolean(),
      imageGeneration: z.boolean(),
      imageLocalWorker: z.boolean(),
    }),
    voice: z.object({
      autoJoin: z.boolean(),
      followUsers: z.boolean(),
      music: z.boolean(),
      soundboard: z.boolean(),
      prosody: z.boolean(),
    }),
    life: z.object({
      enabled: z.boolean(),
      routine: z.boolean(),
      emotions: z.boolean(),
      opinions: z.boolean(),
      bonds: z.boolean(),
      activities: z.boolean(),
      /** Lectura del humor y permiso para bromear cuando el momento lo pide. */
      humor: z.boolean(),
      /** Preguntar de vuelta con curiosidad, sin interrogar. */
      curiosity: z.boolean(),
      /** Los avisos del sistema los redacta el modelo con la voz de la persona. */
      ownVoice: z.boolean(),
    }),
    disclosure: z.object({
      honestWhenAsked: z.boolean(),
      discloseProactively: z.boolean(),
      message: z.string().max(500),
    }),
  }),
  agent: z.object({
    enabled: z.boolean(),
    autonomy: z.boolean(),
    followUps: z.boolean(),
    maxSteps: z.number().int().min(1).max(5),
    maxActionsPerHour: z.number().int().min(0).max(60),
    maxMessagesPerRun: z.number().int().min(1).max(3),
    allowDm: z.boolean(),
    allowMedia: z.boolean(),
    allowVoice: z.boolean(),
    allowWeb: z.boolean(),
  }),
  search: z.object({
    enabled: z.boolean(),
    provider: z.enum(['searxng', 'duckduckgo', 'auto']),
    url: z
      .string()
      .max(1_000)
      .refine(
        (value) => value.trim() === '' || /^https?:\/\//i.test(value.trim()),
        'La URL de búsqueda debe empezar por http:// o https://',
      ),
    duckduckgoUrl: z
      .string()
      .max(1_000)
      .refine(
        (value) => value.trim() === '' || /^https?:\/\//i.test(value.trim()),
        'La URL de DuckDuckGo debe empezar por http:// o https://',
      ),
    maxResults: z.number().int().min(1).max(10),
    language: z.string().max(20),
    safeSearch: z.number().int().min(0).max(2),
    timeRange: z.enum(['', 'day', 'month', 'year']),
    category: z.enum(['general', 'news']),
    timeoutMs: z.number().int().min(1_000).max(30_000),
  }),
  access: z.object({
    guildPolicy: z.enum(['whitelist', 'all']),
    guildWhitelist: z.array(z.string().max(32)).max(500),
    dmPolicy: z.enum(['whitelist', 'all', 'off']),
    dmWhitelist: z.array(z.string().max(32)).max(5_000),
    adminUsers: z.array(z.string().max(32)).max(500),
    ownerUsers: z.array(z.string().max(32)).max(50),
    /** Servidores donde solo se permiten memes: nada de archivos ni imágenes. */
    mediaBlockedGuilds: z.array(z.string().max(32)).max(200).default([]),
    /**
     * Canales donde sí se puede entregar un dibujo adulto. Deben estar además
     * marcados como 18+ en Discord: la lista autoriza, el flag de Discord pone
     * la barrera de edad.
     */
    nsfwChannels: z.array(z.string().max(32)).max(200).default([]),
  }),
  connections: z.object({
    ai: aiConnectionSettingsSchema,
    useSeparateJudge: z.boolean(),
    judgeAi: aiConnectionSettingsSchema,
    /** Proveedores conectados por id de catálogo. Las claves van en `SecretStore`. */
    providers: z.record(z.string().regex(/^[a-z0-9-]{1,40}$/), providerConnectionSchema),
    roles: z.object({
      reply: roleModelSchema,
      judge: roleModelSchema,
      agent: roleModelSchema,
      vision: roleModelSchema,
      voice: roleModelSchema,
      summary: roleModelSchema,
      extraction: roleModelSchema,
      image: roleModelSchema,
    }),
    discord: z.object({
      clientId: z.string().max(32),
      guildId: z.string().max(32),
    }),
  }),
});

export type RuntimeSettings = z.infer<typeof runtimeSettingsSchema>;

/**
 * Campos de `access` que cambian quién manda en el bot. Solo un owner puede
 * tocarlos: un admin con dashboard no debe poder nombrar owners/admins ni
 * ascender a su propia cuenta de Discord.
 */
const PRIVILEGED_ACCESS_KEYS = ['ownerUsers', 'adminUsers'] as const;
export type PrivilegedAccessKey = (typeof PRIVILEGED_ACCESS_KEYS)[number];

export function privilegedAccessKeys(patch: unknown): PrivilegedAccessKey[] {
  if (!isRecord(patch)) return [];
  const access = patch.access;
  if (!isRecord(access)) return [];
  return PRIVILEGED_ACCESS_KEYS.filter(
    (key) =>
      Object.prototype.hasOwnProperty.call(access, key) && access[key] !== undefined,
  );
}

export function defaultSettings(config: AppConfig): RuntimeSettings {
  const quiet = parseQuiet(config.karakord.quietHours);
  const testing = config.env.NODE_ENV === 'test';
  const ai = {
    provider: config.ai.provider,
    baseUrl: config.ai.baseUrl,
    model: config.ai.model,
    agentId: config.ai.agentId,
    temperature: config.ai.temperature,
    topP: config.ai.topP,
    frequencyPenalty: config.ai.frequencyPenalty,
    presencePenalty: config.ai.presencePenalty,
    stop: [...config.ai.stop],
    seed: config.ai.seed,
    maxTokens: config.ai.maxTokens,
    timeoutMs: config.ai.timeoutMs,
    maxRetries: config.ai.maxRetries,
    streaming: config.ai.streaming,
  };
  return {
    settingsVersion: 2,
    participation: {
      replyCooldownMs: config.karakord.replyCooldownMs,
      chimeCooldownMs: config.karakord.chimeCooldownMs,
      reactCooldownMs: config.karakord.reactCooldownMs,
      maxRepliesPerHour: 120,
      antiRepetition: true,
      contextualReplies: true,
      quietHours: {
        enabled: quiet !== null,
        start: quiet?.start ?? '23:00',
        end: quiet?.end ?? '08:00',
        timezone: config.karakord.timezone,
      },
    },
    behavior: {
      streamReplies: config.karakord.streamReplies,
      longReplyThreads: true,
      mentionAuthor: true,
      reactionsEnabled: true,
      stickersEnabled: true,
      gifsEnabled: true,
      memesEnabled: true,
      maxResponseChars: config.karakord.maxResponseChars,
      historyWindow: config.karakord.historyWindow,
      moderationEnabled: config.moderation.enabled,
      moderationDeleteSpam: config.moderation.deleteSpam,
      paused: false,
    },
    memory: {
      recallTopK: config.recallTopK,
      minConfidence: config.recallMinConfidence,
      retentionDays: config.retentionDays,
      semanticRecall: true,
    },
    voice: {
      enabled: config.voice.enabled,
      ttsEnabled: config.tts.provider !== 'none',
      sttEnabled: config.stt.provider !== 'none',
      maxChars: config.tts.maxChars,
      bargeIn: config.voice.bargeIn,
      respondToAll: config.voice.respondToAll,
      streaming: config.voice.streaming,
      turnQuietMs: config.voice.turnQuietMs,
      dmAnnounce: config.voice.dmAnnounce,
      minRms: config.voice.minRms,
      minSpeechRatio: config.voice.minSpeechRatio,
      idleTimeoutSeconds: config.voice.idleTimeoutSeconds,
      maxSessionMinutes: config.voice.maxSessionMinutes,
    },
    budget: {
      dailyCents: config.karakord.dailyBudgetCents,
      costInputPerMTok: config.karakord.costInputPerMTok,
      costOutputPerMTok: config.karakord.costOutputPerMTok,
    },
    presence: {
      activities: [...config.presence.activities],
      intervalMs: config.presence.intervalMs,
      status: 'online',
      customStatus: '',
      customEmoji: '',
      selfExpression: {
        enabled: !testing,
        status: true,
        avatar: true,
        banner: true,
        autonomous: !testing,
        minHoursBetweenImageChanges: 6,
        dailyImageChanges: 3,
      },
    },
    summary: { hour: config.summaryHour, minMessages: config.summaryMinMessages },
    identity: {
      name: config.identity.name,
      nickname: config.identity.nickname,
      language: 'auto',
      tone: 'directo, cálido, con humor; cero corporate',
      emoji: '🎮',
      systemPrompt:
        config.identity.systemPrompt ||
        'Eres una persona digital en Discord. Hablas con criterio, frases cortas y humor ligero. No eres una asistente corporativa. Si no sabes algo, lo dices. No inventas recuerdos ni acciones.',
    },
    humanity: {
      enabled: true,
      timing: {
        enabled: !testing,
        readDelayMinMs: 500,
        readDelayMaxMs: 2_500,
        perCharMs: 12,
        typingCharsPerSecond: 18,
        maxTypingMs: 8_000,
        segmentPauseMs: 650,
        burstChance: 0.18,
        maxBurstMessages: 3,
        doubleTextChance: 0.05,
        selfCorrectChance: 0.03,
        lateReplyChance: 0.08,
        lateReplyMinMs: 60_000,
        lateReplyMaxMs: 600_000,
      },
      attention: {
        enabled: true,
        catchUp: !testing,
        catchUpWindowHours: 12,
        catchUpMaxMessages: 80,
        catchUpMaxActions: 2,
        quietRespect: true,
      },
      initiative: {
        enabled: !testing,
        dmEnabled: false,
        followUps: true,
        greetings: false,
        welcome: false,
        birthdays: true,
        events: true,
        // Varios seguimientos al día, pero con margen entre ellos.
        maxPerDay: 20,
        cooldownMs: 120_000,
      },
      relationship: {
        enabled: true,
        extraction: !testing,
        decayDays: 30,
        insideJokes: true,
      },
      actions: {
        threads: true,
        polls: true,
        pins: false,
        forwards: true,
        invites: false,
        mediaOnly: true,
        customEmojis: true,
        linkReading: !testing,
        attachments: true,
        imageGeneration: false,
        imageLocalWorker: false,
      },
      voice: {
        autoJoin: false,
        followUsers: false,
        music: false,
        soundboard: false,
        prosody: true,
      },
      life: {
        enabled: !testing,
        routine: true,
        emotions: true,
        opinions: true,
        bonds: true,
        activities: true,
        humor: !testing,
        curiosity: !testing,
        ownVoice: !testing,
      },
      disclosure: {
        honestWhenAsked: true,
        discloseProactively: false,
        message: 'Soy un bot de este servidor. Me gusta conversar, pero no soy una persona.',
      },
    },
    agent: {
      enabled: !testing,
      autonomy: !testing,
      followUps: true,
      maxSteps: 3,
      maxActionsPerHour: 6,
      maxMessagesPerRun: 3,
      allowDm: false,
      allowMedia: true,
      allowVoice: false,
      allowWeb: true,
    },
    search: {
      enabled: config.search.enabled,
      provider: config.search.provider,
      url: config.search.url,
      duckduckgoUrl: config.search.duckduckgoUrl,
      maxResults: config.search.maxResults,
      language: config.search.language,
      safeSearch: config.search.safeSearch,
      timeRange: config.search.timeRange,
      category: config.search.category,
      timeoutMs: config.search.timeoutMs,
    },
    access: {
      guildPolicy: config.access.guildPolicy,
      guildWhitelist: [...config.access.guildWhitelist],
      dmPolicy: config.access.dmPolicy,
      dmWhitelist: [...config.access.dmWhitelist],
      adminUsers: [...config.access.adminIds],
      ownerUsers: [...config.access.ownerIds],
      mediaBlockedGuilds: [],
      nsfwChannels: [],
    },
    connections: {
      ai,
      useSeparateJudge: false,
      judgeAi: { ...ai, stop: [...ai.stop] },
      providers: {},
      roles: {
        reply: { provider: '', model: '' },
        judge: { provider: '', model: '' },
        agent: { provider: '', model: '' },
        vision: { provider: '', model: '' },
        voice: { provider: '', model: '' },
        summary: { provider: '', model: '' },
        extraction: { provider: '', model: '' },
        image: { provider: '', model: '' },
      },
      discord: {
        clientId: config.discord.clientId ?? '',
        guildId: config.discord.guildId ?? '',
      },
    },
  };
}

export class SettingsService {
  private cache: { value: RuntimeSettings; at: number } | null = null;
  private readonly cacheTtlMs: number;

  constructor(
    private readonly db: Db,
    private readonly config: AppConfig,
    private readonly memory?: MemoryStore,
    options: { cacheTtlMs?: number } = {},
  ) {
    this.cacheTtlMs = options.cacheTtlMs ?? 2_000;
  }

  get(): RuntimeSettings {
    if (this.cache && Date.now() - this.cache.at < this.cacheTtlMs) return this.cache.value;
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('runtime') as
      | { value: string }
      | undefined;
    let value = defaultSettings(this.config);
    if (row) {
      try {
        const stored = JSON.parse(row.value) as unknown;
        value = migrateLegacyConnections(mergeSettings(value, stored), stored);
        value = migrateMediaDefaults(value, stored);
      } catch {
        // Si la configuracion guardada esta corrupta, se usan los defaults.
      }
    }
    this.cache = { value, at: Date.now() };
    return value;
  }

  update(
    patch: unknown,
    actor = 'system',
    ip?: string,
  ): RuntimeSettings {
    const current = this.get();
    const merged = mergeSettings(current, patch);
    const parsed = runtimeSettingsSchema.parse(merged);
    this.db
      .prepare(
        `INSERT INTO settings(key, value, updated_at) VALUES ('runtime', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(parsed), Date.now());
    this.cache = { value: parsed, at: Date.now() };
    this.memory?.audit({
      actor,
      action: 'settings.update',
      target: 'runtime',
      detail: redactSecrets(patch),
      ip,
    });
    return parsed;
  }

  /**
   * Sustituye el estado completo. Solo para operaciones que deben quitar
   * claves de un registro (p. ej. desconectar un proveedor), algo que `update`
   * no puede hacer porque mezcla en vez de reemplazar.
   */
  replace(next: RuntimeSettings, actor = 'system', ip?: string, detail?: unknown): RuntimeSettings {
    const parsed = runtimeSettingsSchema.parse(next);
    this.db
      .prepare(
        `INSERT INTO settings(key, value, updated_at) VALUES ('runtime', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(parsed), Date.now());
    this.cache = { value: parsed, at: Date.now() };
    this.memory?.audit({
      actor,
      action: 'settings.replace',
      target: 'runtime',
      detail: redactSecrets(detail ?? {}),
      ip,
    });
    return parsed;
  }

  reset(actor = 'system', ip?: string): RuntimeSettings {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run('runtime');
    this.cache = null;
    const value = this.get();
    this.memory?.audit({ actor, action: 'settings.reset', target: 'runtime', ip });
    return value;
  }

  invalidate(): void {
    this.cache = null;
  }
}

function parseQuiet(value: string): { start: string; end: string } | null {
  const match = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(value.trim());
  if (!match) return null;
  return { start: padTime(match[1] ?? '23:00'), end: padTime(match[2] ?? '08:00') };
}

function padTime(value: string): string {
  const [hour = '0', minute = '00'] = value.split(':');
  return `${hour.padStart(2, '0')}:${minute}`;
}

/** Rellena el juez en settings antiguos que aun no tenian conexion separada. */
function migrateLegacyConnections(value: RuntimeSettings, stored: unknown): RuntimeSettings {
  if (!isRecord(stored)) return value;
  const connections = stored.connections;
  if (!isRecord(connections) || isRecord(connections.judgeAi)) return value;
  return {
    ...value,
    connections: {
      ...value.connections,
      judgeAi: { ...value.connections.ai, stop: [...value.connections.ai.stop] },
    },
  };
}

/**
 * Las instalaciones anteriores guardaron `gifsEnabled=false` cuando los GIFs
 * dependían de una API key de Tenor. Ahora hay biblioteca local + Openverse, así
 * que se activa una sola vez para no dejar la función muerta tras actualizar.
 */
function migrateMediaDefaults(value: RuntimeSettings, stored: unknown): RuntimeSettings {
  if (!isRecord(stored)) return value;
  if (typeof stored.settingsVersion === 'number') return value;
  return {
    ...value,
    settingsVersion: 2,
    behavior: { ...value.behavior, gifsEnabled: true },
  };
}

export function mergeSettings(
  current: RuntimeSettings,
  patch: unknown,
  depth = 0,
): RuntimeSettings {
  if (!isRecord(patch)) return current;
  const result: Record<string, unknown> = { ...(current as unknown as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch)) {
    const previous = result[key];
    if (isRecord(previous) && isRecord(value) && depth < 2) {
      result[key] = mergeSettings(
        previous as unknown as RuntimeSettings,
        value,
        depth + 1,
      );
    } else if (value !== undefined) {
      result[key] = value;
    }
  }
  return result as unknown as RuntimeSettings;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Evita que una API key enviada por error acabe en audit_log. */
export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, depth + 1));
  if (!isRecord(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (/token|secret|password|api[_-]?key/i.test(key)) {
      result[key] = '[redacted]';
    } else {
      result[key] = redactSecrets(entry, depth + 1);
    }
  }
  return result;
}
