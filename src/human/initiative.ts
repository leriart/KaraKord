import type { Logger } from '../logger.js';
import { zonedParts, zonedTimeToUtc } from '../scheduler/time.js';
import { isQuietNow, newId } from '../util/ids.js';
import { sha256, truncate } from '../util/text.js';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export type InitiativeKind =
  | 'follow_up'
  | 'birthday'
  | 'check_in'
  | 'greeting'
  | 'welcome'
  | 'event';

export type InitiativeDestination = 'channel' | 'dm';
export type InitiativeLogStatus = 'sent' | 'failed' | 'skipped' | 'planned';
export type GreetingSlot = 'morning' | 'afternoon' | 'evening';

/**
 * Datos mínimos de una persona para la iniciativa. No depende de Discord ni
 * de MemoryStore: cualquier adaptador puede construirlos desde la base.
 */
export interface InitiativeProfile {
  userId: string;
  guildId?: string;
  displayName?: string;
  timezone?: string | null;
  birthday?: string | null;
  dmConsent: boolean;
  proactiveConsent: boolean;
  /** Canal preferido para mensajes públicos (opcional). */
  preferredChannelId?: string | null;
}

export interface InitiativeRelationship {
  userId: string;
  guildId?: string;
  /** Calidez de 0 a 1. */
  warmth: number;
  lastInteractionAt?: number | null;
}

export interface InitiativeCommitment {
  id: string;
  userId: string;
  guildId?: string;
  channelId?: string | null;
  /** 'bot_promise' cuando la promesa la hizo el propio bot. */
  kind?: string;
  description: string;
  dueAt?: number | null;
  followUpAt?: number | null;
  status: string;
  createdAt?: number;
}

export type InitiativeSocialEventKind = 'member_join' | 'scheduled_event';

/** Evento social ya normalizado por el adaptador de datos. */
export interface InitiativeSocialEvent {
  key: string;
  kind: InitiativeSocialEventKind;
  guildId?: string;
  channelId?: string | null;
  userId?: string;
  displayName?: string;
  isBot?: boolean;
  title?: string;
  description?: string;
  /** Hora de entrada para member_join o inicio para scheduled_event. */
  startsAt: number;
  endsAt?: number;
  timeZone?: string | null;
}

export interface InitiativeCommitmentQuery {
  status?: string;
  dueAtOrBefore?: number;
  guildId?: string;
}

export interface InitiativeSocialEventQuery {
  from: number;
  to: number;
  guildId?: string;
}

export interface InitiativeLogEntry {
  id: string;
  dedupeKey: string;
  kind: InitiativeKind;
  userId?: string;
  channelId?: string;
  guildId?: string;
  reason: string;
  status: InitiativeLogStatus;
  payload?: Record<string, unknown>;
  createdAt: number;
  sentAt?: number;
}

/**
 * Puerto de datos. Las consultas deben ser de solo lectura y el adaptador
 * decide cómo mapear las tablas de la migración v7.
 */
export interface InitiativeDataPort {
  listCommitments(query?: InitiativeCommitmentQuery): Promise<InitiativeCommitment[]>;
  listProfiles(guildId?: string): Promise<InitiativeProfile[]>;
  listRelationships(guildId?: string): Promise<InitiativeRelationship[]>;
  listSocialEvents(query: InitiativeSocialEventQuery): Promise<InitiativeSocialEvent[]>;
  /** Última iniciativa enviada (o reservada) para esa persona en ese guild. */
  getLastInitiative(userId: string, guildId?: string): Promise<InitiativeLogEntry | null>;
  /** Cuenta solo iniciativas enviadas (o reservadas), no los fallos. */
  countInitiativesSince(since: number, guildId?: string): Promise<number>;
  listInitiativesSince(since: number, guildId?: string): Promise<InitiativeLogEntry[]>;
  appendInitiativeLog(entry: InitiativeLogEntry): Promise<void>;
  /** Debe devolver true para iniciativas ya enviadas o reservadas con esa clave. */
  hasInitiative(dedupeKey: string): Promise<boolean>;
  markCommitmentFollowedUp?(commitmentId: string, at: number): Promise<void>;
}

export interface InitiativeOutboundMessage {
  channelId?: string;
  guildId?: string;
  userId?: string;
  text: string;
  kind: InitiativeKind;
  dedupeKey: string;
}

export interface InitiativeSendResult {
  messageId?: string;
}

export interface InitiativeReactInput {
  channelId: string;
  guildId?: string;
  messageId: string;
  emoji: string;
}

/** Puerto de envío. El adaptador de Discord decide si abre un DM. */
export interface InitiativeSendPort {
  sendMessage(message: InitiativeOutboundMessage): Promise<InitiativeSendResult | undefined>;
  sendDm(message: InitiativeOutboundMessage): Promise<InitiativeSendResult | undefined>;
  react?(input: InitiativeReactInput): Promise<void>;
}

export interface InitiativeTextContext {
  kind: InitiativeKind;
  profile?: InitiativeProfile;
  relationship?: InitiativeRelationship;
  commitment?: InitiativeCommitment;
  event?: InitiativeSocialEvent;
  member?: InitiativeMember;
  channelId?: string;
  guildId?: string;
  timeZone: string;
  localHour: number;
  localDay: string;
  greetingSlot?: GreetingSlot;
  reason: string;
  /** Plantilla breve que se usa si el generador falla o devuelve algo inseguro. */
  fallbackText: string;
}

export interface InitiativeTextPort {
  generate(kind: InitiativeKind, context: InitiativeTextContext): Promise<string>;
}

export interface InitiativeQuietHours {
  enabled: boolean;
  start: string;
  end: string;
  /** Zona propia del horario silencioso; si falta se usa la del candidato. */
  timeZone?: string;
}

export type InitiativeIsQuiet = (input: {
  now: Date;
  timeZone: string;
  quietHours: InitiativeQuietHours;
}) => boolean;

export type GreetingWindow = readonly [number, number];

export interface InitiativeGreetingWindows {
  morning?: GreetingWindow;
  afternoon?: GreetingWindow;
  evening?: GreetingWindow;
}

export interface InitiativeConfig {
  enabled: boolean;
  dmEnabled: boolean;
  followUps: boolean;
  checkIns: boolean;
  greetings: boolean;
  welcome: boolean;
  birthdays: boolean;
  events: boolean;
  maxPerDay: number;
  cooldownMs: number;
  /** Coste máximo por día. Cada candidato cuesta 1 salvo que se indique otra cosa. */
  dailyBudget: number;
  maxPerUserPerDay: number;
  maxPerChannelPerDay: number;
  minWarmth: number;
  checkInAfterMs: number;
  checkInMaxAgeMs: number;
  eventLookaheadMs: number;
  welcomeLookbackMs: number;
  minScore: number;
  maxChars: number;
  timezone: string;
  quietHours: InitiativeQuietHours | null;
  defaultChannelId?: string;
  greetingChannelId?: string;
  welcomeChannelId?: string;
  greetingWindows: InitiativeGreetingWindows;
}

export interface InitiativeMember {
  userId: string;
  guildId: string;
  displayName?: string;
  channelId?: string;
  joinedAt?: number;
  isBot?: boolean;
}

export interface InitiativeScoreBreakdown {
  relevance: number;
  relationship: number;
  recency: number;
  risk: number;
}

export interface InitiativeCandidate {
  id: string;
  dedupeKey: string;
  kind: InitiativeKind;
  delivery: InitiativeDestination;
  guildId?: string;
  channelId?: string;
  userId?: string;
  timeZone: string;
  reason: string;
  score: number;
  scoreBreakdown: InitiativeScoreBreakdown;
  cost: number;
  fallbackText: string;
  context: InitiativeTextContext;
  commitmentId?: string;
  eventKey?: string;
  /** Perfil del destinatario, para decidir el canal de entrega. */
  profile?: InitiativeProfile;
}

export interface InitiativePlanOptions {
  guildId?: string;
  now?: Date;
  limit?: number;
}

export type InitiativeRunOptions = InitiativePlanOptions;

export interface InitiativeDelivery {
  candidate: InitiativeCandidate;
  text: string;
  fallback: boolean;
  messageId?: string;
}

export interface InitiativeFailure {
  candidate: InitiativeCandidate;
  error: string;
  fallback: boolean;
}

export interface InitiativeRunResult {
  planned: InitiativeCandidate[];
  sent: InitiativeDelivery[];
  failed: InitiativeFailure[];
  skipped: Array<{ candidate: InitiativeCandidate; reason: string }>;
}

export interface InitiativeServiceOptions {
  data: InitiativeDataPort;
  send: InitiativeSendPort;
  text: InitiativeTextPort;
  config?: Partial<InitiativeConfig>;
  now?: () => Date;
  isQuiet?: InitiativeIsQuiet;
  /**
   * Autorización de acceso para abrir un MD con esa persona. El llamador debe
   * conectar aquí la política real (`dmPolicy`, whitelist, admin/owner). Si no
   * se inyecta se mantiene el comportamiento histórico (solo consentimiento).
   */
  canDm?: (userId: string) => boolean;
  logger?: Pick<Logger, 'debug' | 'warn'>;
}

const DISABLED_QUIET_HOURS: InitiativeQuietHours = {
  enabled: false,
  start: '23:00',
  end: '08:00',
};

const DEFAULT_GREETING_WINDOWS: InitiativeGreetingWindows = {
  morning: [7, 11],
  afternoon: [12, 18],
  evening: [20, 23],
};

const BASE_CONFIG: InitiativeConfig = {
  enabled: true,
  dmEnabled: false,
  followUps: true,
  checkIns: true,
  greetings: false,
  welcome: true,
  birthdays: true,
  events: true,
  maxPerDay: 3,
  cooldownMs: 21_600_000,
  dailyBudget: Number.POSITIVE_INFINITY,
  maxPerUserPerDay: 1,
  maxPerChannelPerDay: 3,
  minWarmth: 0.6,
  checkInAfterMs: 7 * DAY_MS,
  checkInMaxAgeMs: 45 * DAY_MS,
  eventLookaheadMs: 24 * HOUR_MS,
  welcomeLookbackMs: 12 * HOUR_MS,
  minScore: 0.35,
  maxChars: 1_200,
  timezone: 'UTC',
  quietHours: null,
  greetingWindows: DEFAULT_GREETING_WINDOWS,
};

export function defaultInitiativeConfig(
  overrides: Partial<InitiativeConfig> = {},
): InitiativeConfig {
  const windows = overrides.greetingWindows;
  return {
    ...BASE_CONFIG,
    ...overrides,
    quietHours: overrides.quietHours ?? null,
    greetingWindows: {
      morning: windows?.morning ?? DEFAULT_GREETING_WINDOWS.morning,
      afternoon: windows?.afternoon ?? DEFAULT_GREETING_WINDOWS.afternoon,
      evening: windows?.evening ?? DEFAULT_GREETING_WINDOWS.evening,
    },
  };
}

const KIND_PRIORITY: Record<InitiativeKind, number> = {
  follow_up: 6,
  birthday: 5,
  welcome: 4,
  event: 3,
  check_in: 2,
  greeting: 1,
};

interface CandidateDraft {
  kind: InitiativeKind;
  dedupeKey: string;
  delivery: InitiativeDestination;
  guildId?: string;
  channelId?: string;
  userId?: string;
  timeZone: string;
  reason: string;
  fallbackText: string;
  relevance: number;
  relationship: number;
  recency: number;
  risk: number;
  cost?: number;
  commitmentId?: string;
  eventKey?: string;
  profile?: InitiativeProfile;
  member?: InitiativeMember;
  commitment?: InitiativeCommitment;
  event?: InitiativeSocialEvent;
  relationshipState?: InitiativeRelationship;
  localHour: number;
  localDay: string;
  greetingSlot?: GreetingSlot;
}

interface PlanContext {
  now: Date;
  nowMs: number;
  guildId?: string;
  config: InitiativeConfig;
  defaultTimeZone: string;
  profiles: Map<string, InitiativeProfile>;
  relationships: Map<string, InitiativeRelationship>;
}

/**
 * Planificador de iniciativa social.
 *
 * Es lógica pura sobre puertos inyectables: no crea timers, no espera y no
 * conoce el cliente de Discord. `plan()` ordena candidatos; `run()` envía como
 * máximo N, registra el resultado y usa una plantilla breve si el generador
 * falla. La idempotencia depende del log: un `dedupeKey` ya enviado no se repite.
 */
export class InitiativeService {
  private readonly config: InitiativeConfig;
  private readonly now: () => Date;
  private readonly isQuiet: InitiativeIsQuiet;

  constructor(private readonly options: InitiativeServiceOptions) {
    this.config = defaultInitiativeConfig(options.config);
    this.now = options.now ?? (() => new Date());
    this.isQuiet = options.isQuiet ?? defaultIsQuiet;
  }

  get configuration(): Readonly<InitiativeConfig> {
    return this.config;
  }

  async plan(options: InitiativePlanOptions = {}): Promise<InitiativeCandidate[]> {
    const config = this.config;
    if (!config.enabled) return [];

    const now = options.now ?? this.now();
    const nowMs = now.getTime();
    const guildId = options.guildId?.trim() || undefined;
    const timeZone = resolveTimeZone(config.timezone, 'UTC');
    const dayStart = startOfDayMs(now, timeZone);
    const maxPerDay = Math.max(0, Math.floor(config.maxPerDay));
    if (maxPerDay === 0) return [];

    const [commitments, profiles, relationships, socialEvents, sentCount, logs] =
      await Promise.all([
        this.safe(
          () => this.options.data.listCommitments({ status: 'open', dueAtOrBefore: nowMs, guildId }),
          [] as InitiativeCommitment[],
          'listCommitments',
        ),
        this.safe(
          () => this.options.data.listProfiles(guildId),
          [] as InitiativeProfile[],
          'listProfiles',
        ),
        this.safe(
          () => this.options.data.listRelationships(guildId),
          [] as InitiativeRelationship[],
          'listRelationships',
        ),
        this.safe(
          () =>
            this.options.data.listSocialEvents({
              from: nowMs - Math.max(0, config.welcomeLookbackMs),
              to: nowMs + Math.max(0, config.eventLookaheadMs),
              guildId,
            }),
          [] as InitiativeSocialEvent[],
          'listSocialEvents',
        ),
        this.safe(
          () => this.options.data.countInitiativesSince(dayStart, guildId),
          0,
          'countInitiativesSince',
        ),
        this.safe(
          () => this.options.data.listInitiativesSince(dayStart, guildId),
          [] as InitiativeLogEntry[],
          'listInitiativesSince',
        ),
      ]);

    const committedLogs = logs.filter((entry) => isCommittedStatus(entry.status));
    const totalSentToday = Math.max(sentCount, committedLogs.length);
    const remainingDaily = Math.max(0, maxPerDay - totalSentToday);
    if (remainingDaily === 0) return [];

    const profileByUser = new Map<string, InitiativeProfile>();
    for (const profile of profiles) {
      const key = personKey(profile.guildId ?? guildId, profile.userId);
      profileByUser.set(key, profile);
      if (!profile.guildId) profileByUser.set(personKey('', profile.userId), profile);
    }

    const relationshipByUser = new Map<string, InitiativeRelationship>();
    for (const relationship of relationships) {
      const key = personKey(relationship.guildId ?? guildId, relationship.userId);
      relationshipByUser.set(key, relationship);
      if (!relationship.guildId) relationshipByUser.set(personKey('', relationship.userId), relationship);
    }

    const context: PlanContext = {
      now,
      nowMs,
      guildId,
      config,
      defaultTimeZone: timeZone,
      profiles: profileByUser,
      relationships: relationshipByUser,
    };

    const drafts: CandidateDraft[] = [];
    if (config.followUps) drafts.push(...this.commitmentDrafts(commitments, context));
    if (config.birthdays) drafts.push(...this.birthdayDrafts(profiles, context));
    if (config.checkIns) drafts.push(...this.checkInDrafts(relationships, context));
    if (config.greetings) drafts.push(...this.greetingDrafts(context));
    if (config.welcome) drafts.push(...this.welcomeDrafts(socialEvents, context));
    if (config.events) drafts.push(...this.eventDrafts(socialEvents, context));

    const usedKeys = new Set(committedLogs.map((entry) => entry.dedupeKey));
    const cooldownCache = new Map<string, Promise<InitiativeLogEntry | null>>();
    const candidates: InitiativeCandidate[] = [];

    for (const draft of drafts) {
      if (usedKeys.has(draft.dedupeKey)) continue;
      if (await this.withinCooldown(draft.userId, draft.guildId ?? guildId, nowMs, cooldownCache, draft.kind)) {
        continue;
      }
      candidates.push(this.finalizeDraft(draft));
    }

    const minScore = Number.isFinite(config.minScore) ? config.minScore : 0;
    const byKey = new Map<string, InitiativeCandidate>();
    for (const candidate of candidates) {
      if (candidate.score < minScore) continue;
      const previous = byKey.get(candidate.dedupeKey);
      if (!previous || candidate.score > previous.score) byKey.set(candidate.dedupeKey, candidate);
    }

    let eligible = [...byKey.values()];
    const seen = await Promise.all(
      eligible.map((candidate) =>
        // Si no se puede verificar el historial, se falla en cerrado para no
        // arriesgar un mensaje duplicado.
        this.safe(
          () => this.options.data.hasInitiative(candidate.dedupeKey),
          true,
          'hasInitiative',
        ),
      ),
    );
    eligible = eligible.filter((_, index) => !seen[index]);

    eligible.sort(compareCandidates);

    const maxPerUser = Math.max(0, Math.floor(config.maxPerUserPerDay));
    const maxPerChannel = Math.max(0, Math.floor(config.maxPerChannelPerDay));
    const userCounts = new Map<string, number>();
    const channelCounts = new Map<string, number>();
    let spentToday = 0;
    for (const entry of committedLogs) {
      if (entry.userId) {
        increment(userCounts, personKey(entry.guildId ?? guildId, entry.userId));
      }
      if (entry.channelId) {
        increment(channelCounts, channelKey(entry.guildId ?? guildId, entry.channelId));
      }
      spentToday += logCost(entry);
    }

    const budgetLimit = Number.isFinite(config.dailyBudget)
      ? Math.max(0, config.dailyBudget)
      : Number.POSITIVE_INFINITY;
    const requestedLimit =
      options.limit === undefined
        ? remainingDaily
        : Math.max(0, Math.min(Math.floor(options.limit), remainingDaily));
    if (requestedLimit === 0) return [];

    const selected: InitiativeCandidate[] = [];
    let budgetUsed = spentToday;
    for (const candidate of eligible) {
      if (selected.length >= requestedLimit) break;

      if (candidate.userId) {
        const key = personKey(candidate.guildId ?? guildId, candidate.userId);
        if ((userCounts.get(key) ?? 0) >= maxPerUser) continue;
      }
      if (candidate.channelId) {
        const key = channelKey(candidate.guildId ?? guildId, candidate.channelId);
        if ((channelCounts.get(key) ?? 0) >= maxPerChannel) continue;
      }
      if (budgetUsed + candidate.cost > budgetLimit) continue;

      selected.push(candidate);
      if (candidate.userId) {
        increment(userCounts, personKey(candidate.guildId ?? guildId, candidate.userId));
      }
      if (candidate.channelId) {
        increment(channelCounts, channelKey(candidate.guildId ?? guildId, candidate.channelId));
      }
      budgetUsed += candidate.cost;
    }

    return selected;
  }

  async run(options: InitiativeRunOptions = {}): Promise<InitiativeRunResult> {
    const now = options.now ?? this.now();
    const planned = await this.plan({ ...options, now });
    const maxAttempts = Math.max(
      0,
      Math.min(options.limit ?? this.config.maxPerDay, this.config.maxPerDay, planned.length),
    );
    const sent: InitiativeDelivery[] = [];
    const failed: InitiativeFailure[] = [];
    const skipped: Array<{ candidate: InitiativeCandidate; reason: string }> = [];

    for (const candidate of planned) {
      if (sent.length + failed.length >= maxAttempts) {
        skipped.push({ candidate, reason: 'límite de ejecución alcanzado' });
        continue;
      }

      // Defensa en profundidad: la política puede cambiar entre plan() y run().
      // Un DM no autorizado se registra como omitido (visible para el owner)
      // pero nunca se envía ni cuenta como iniciativa enviada.
      if (candidate.delivery === 'dm' && !this.canSendDmTo(candidate.userId)) {
        const reason = 'DM bloqueado por la política de acceso (dmPolicy)';
        skipped.push({ candidate, reason });
        await this.appendLog({
          id: newId('initiative'),
          dedupeKey: candidate.dedupeKey,
          kind: candidate.kind,
          userId: candidate.userId,
          channelId: candidate.channelId,
          guildId: candidate.guildId,
          reason: `${candidate.reason} · ${reason}`,
          status: 'skipped',
          payload: {
            candidateId: candidate.id,
            score: candidate.score,
            delivery: 'dm',
            cost: candidate.cost,
            blocked: 'dm_policy',
          },
          createdAt: now.getTime(),
        });
        this.options.logger?.warn(
          { kind: candidate.kind, userId: candidate.userId },
          'Initiative: DM no enviado por política de acceso',
        );
        continue;
      }

      const generated = await this.generateText(candidate);
      const text =
        candidate.delivery === 'channel'
          ? withMention(generated.text, candidate.userId)
          : generated.text;
      const message: InitiativeOutboundMessage = {
        channelId: candidate.channelId,
        guildId: candidate.guildId,
        userId: candidate.userId,
        text,
        kind: candidate.kind,
        dedupeKey: candidate.dedupeKey,
      };

      try {
        // Si el canal ya no existe o no se puede escribir, se intenta por
        // privado cuando la persona lo permite: mejor que perder el hilo.
        let deliveredVia = candidate.delivery;
        let result: { messageId?: string } | undefined;
        try {
          result =
            candidate.delivery === 'dm'
              ? await this.options.send.sendDm(message)
              : await this.options.send.sendMessage(message);
        } catch (error) {
          if (
            candidate.delivery === 'channel' &&
            this.config.dmEnabled &&
            (candidate.profile ?? candidate.context?.profile)?.dmConsent === true &&
            this.canSendDmTo(candidate.userId)
          ) {
            result = await this.options.send.sendDm(message);
            deliveredVia = 'dm';
          } else {
            throw error;
          }
        }
        const sentAt = now.getTime();
        await this.appendLog({
          id: newId('initiative'),
          dedupeKey: candidate.dedupeKey,
          kind: candidate.kind,
          userId: candidate.userId,
          channelId: candidate.channelId,
          guildId: candidate.guildId,
          reason: candidate.reason,
          status: 'sent',
          payload: {
            candidateId: candidate.id,
            score: candidate.score,
            delivery: deliveredVia,
            cost: candidate.cost,
            fallback: generated.fallback,
            text,
            messageId: result?.messageId,
          },
          createdAt: sentAt,
          sentAt,
        });

        if (candidate.commitmentId) {
          try {
            await this.options.data.markCommitmentFollowedUp?.(candidate.commitmentId, sentAt);
          } catch (error) {
            this.options.logger?.warn(
              { err: error, commitmentId: candidate.commitmentId },
              'Initiative: no se pudo marcar el compromiso como seguido',
            );
          }
        }

        sent.push({
          candidate,
          text,
          fallback: generated.fallback,
          messageId: result?.messageId,
        });
        this.options.logger?.debug(
          { kind: candidate.kind, userId: candidate.userId, channelId: candidate.channelId },
          'Initiative: mensaje enviado',
        );
      } catch (error) {
        const messageText = error instanceof Error ? error.message : String(error);
        failed.push({ candidate, error: messageText, fallback: generated.fallback });
        await this.appendLog({
          id: newId('initiative'),
          dedupeKey: candidate.dedupeKey,
          kind: candidate.kind,
          userId: candidate.userId,
          channelId: candidate.channelId,
          guildId: candidate.guildId,
          reason: candidate.reason,
          status: 'failed',
          payload: {
            candidateId: candidate.id,
            score: candidate.score,
            delivery: candidate.delivery,
            cost: candidate.cost,
            fallback: generated.fallback,
            text,
            error: messageText,
          },
          createdAt: now.getTime(),
        });
        this.options.logger?.warn(
          { err: error, kind: candidate.kind, userId: candidate.userId },
          'Initiative: no se pudo enviar',
        );
      }
    }

    return { planned, sent, failed, skipped };
  }

  /** Bienvenida natural y sin datos inventados. */
  welcomeMessage(member: InitiativeMember): string {
    const name = cleanDisplayName(member.displayName);
    if (name) {
      return `¡Hola, ${name}! Bienvenido/a. Qué bueno tenerte por aquí; cuando quieras, cuéntanos qué te trae al servidor.`;
    }
    return '¡Hola! Bienvenido/a. Qué bueno tenerte por aquí; cuando quieras, cuéntanos qué te trae al servidor.';
  }

  /** Felicitación sin edad ni detalles que no estén en el perfil. */
  birthdayMessage(profile: InitiativeProfile): string {
    const name = cleanDisplayName(profile.displayName);
    if (name) {
      return `¡Feliz cumpleaños, ${name}! 🎂 Que tengas un día tranquilo y lleno de cosas buenas.`;
    }
    return '¡Feliz cumpleaños! 🎂 Que tengas un día tranquilo y lleno de cosas buenas.';
  }

  private commitmentDrafts(
    commitments: InitiativeCommitment[],
    context: PlanContext,
  ): CandidateDraft[] {
    const drafts: CandidateDraft[] = [];
    for (const commitment of commitments) {
      if (commitment.status !== 'open') continue;
      const triggerAt = commitment.followUpAt ?? commitment.dueAt;
      if (triggerAt === null || triggerAt === undefined || triggerAt > context.nowMs) continue;

      const description = cleanText(commitment.description, 180);
      if (!description) continue;

      const guildId = commitment.guildId ?? context.guildId;
      const profile = findProfile(context.profiles, commitment.userId, guildId, context.guildId);
      if (!profile) continue;

      // Seguir el hilo de un compromiso en su canal no es una intromisión:
      // la persona lo dijo ahí. El consentimiento proactivo se exige para
      // escribir por privado o iniciar temas nuevos.
      const channelId = commitment.channelId?.trim() || undefined;
      if (!channelId && !profile.proactiveConsent) continue;
      let delivery: InitiativeDestination;
      if (channelId) {
        delivery = 'channel';
      } else if (
        context.config.dmEnabled &&
        profile.dmConsent &&
        this.canSendDmTo(profile.userId)
      ) {
        delivery = 'dm';
      } else {
        continue;
      }

      const timeZone = resolveTimeZone(profile.timezone, context.defaultTimeZone);
      if (this.isQuietAt(context.now, timeZone)) continue;

      const clock = localClock(context.now, timeZone);
      const relationship = findRelationship(
        context.relationships,
        commitment.userId,
        guildId,
        context.guildId,
      );
      const warmth = clamp01(relationship?.warmth ?? 0.5);
      const overdueDays = Math.max(0, (context.nowMs - triggerAt) / DAY_MS);
      const relevance = clamp01(0.55 + (Math.min(overdueDays, 14) / 14) * 0.35);
      const recency = clamp01(1 - Math.max(0, overdueDays - 1) / 30);
      const risk = clamp01(0.18 + (1 - warmth) * 0.25 + (delivery === 'dm' ? 0.08 : 0));
      const name = cleanDisplayName(profile.displayName);
      const greetingName = name ? `, ${name}` : '';
      const ownPromise = commitment.kind === 'bot_promise';
      const softContinue =
        commitment.kind === 'open_loop' && /^Retomar la charla/i.test(description);

      drafts.push({
        kind: 'follow_up',
        dedupeKey: `follow_up:${guildId ?? ''}:${commitment.id}`,
        delivery,
        guildId,
        channelId,
        userId: commitment.userId,
        timeZone,
        reason: softContinue
          ? `Charla que quedó pendiente: ${description}`
          : ownPromise
            ? `Promesa propia pendiente: ${description}`
            : `Compromiso vencido: ${description}`,
        fallbackText: softContinue
          ? `Oye${greetingName}, ¿seguimos con la charla de antes? Me quedé pensando en eso.`
          : ownPromise
            ? `Oye${greetingName}, te debía esto: «${description}». Aquí lo tienes.`
            : `Oye${greetingName}, ¿cómo salió lo de «${description}»? Sin prisa, solo me acordé.`,
        relevance,
        relationship: warmth,
        recency,
        risk,
        commitmentId: commitment.id,
        profile,
        commitment,
        relationshipState: relationship,
        localHour: clock.hour,
        localDay: clock.day,
      });
    }
    return drafts;
  }

  private birthdayDrafts(profiles: InitiativeProfile[], context: PlanContext): CandidateDraft[] {
    const drafts: CandidateDraft[] = [];
    for (const profile of profiles) {
      if (!profile.proactiveConsent) continue;
      const birthday = parseBirthday(profile.birthday);
      if (!birthday) continue;

      const timeZone = resolveTimeZone(profile.timezone, context.defaultTimeZone);
      const parts = zonedParts(context.now, timeZone);
      if (!birthdayMatchesYear(parts, birthday)) continue;

      const guildId = profile.guildId ?? context.guildId;
      const preferredChannel = profile.preferredChannelId?.trim() || context.config.defaultChannelId?.trim();
      let delivery: InitiativeDestination;
      if (preferredChannel) {
        delivery = 'channel';
      } else if (
        context.config.dmEnabled &&
        profile.dmConsent &&
        this.canSendDmTo(profile.userId)
      ) {
        delivery = 'dm';
      } else {
        continue;
      }
      if (this.isQuietAt(context.now, timeZone)) continue;

      const clock = localClock(context.now, timeZone);
      const relationship = findRelationship(context.relationships, profile.userId, guildId, context.guildId);
      const warmth = clamp01(relationship?.warmth ?? 0.5);
      const name = cleanDisplayName(profile.displayName) ?? profile.userId;

      drafts.push({
        kind: 'birthday',
        // La clave incluye el año local: nunca se felicita dos veces el mismo año.
        dedupeKey: `birthday:${guildId ?? ''}:${profile.userId}:${parts.year}`,
        delivery,
        guildId,
        channelId: delivery === 'channel' ? preferredChannel : undefined,
        userId: profile.userId,
        timeZone,
        reason: `Cumpleaños de ${name}`,
        fallbackText: this.birthdayMessage(profile),
        relevance: 1,
        relationship: warmth,
        recency: 1,
        risk: clamp01(0.05 + (1 - warmth) * 0.05),
        profile,
        relationshipState: relationship,
        localHour: clock.hour,
        localDay: clock.day,
      });
    }
    return drafts;
  }

  private checkInDrafts(
    relationships: InitiativeRelationship[],
    context: PlanContext,
  ): CandidateDraft[] {
    const drafts: CandidateDraft[] = [];
    const minWarmth = clamp01(context.config.minWarmth);
    const afterMs = Math.max(0, context.config.checkInAfterMs);
    const maxAgeMs = Math.max(afterMs, context.config.checkInMaxAgeMs);

    for (const relationship of relationships) {
      const warmth = clamp01(relationship.warmth);
      if (warmth < minWarmth) continue;
      const lastInteractionAt = relationship.lastInteractionAt;
      if (!lastInteractionAt || lastInteractionAt <= 0) continue;

      const inactiveMs = context.nowMs - lastInteractionAt;
      if (inactiveMs < afterMs || inactiveMs > maxAgeMs) continue;

      const guildId = relationship.guildId ?? context.guildId;
      const profile = findProfile(context.profiles, relationship.userId, guildId, context.guildId);
      if (
        !profile?.proactiveConsent ||
        !profile.dmConsent ||
        !context.config.dmEnabled ||
        !this.canSendDmTo(profile.userId)
      ) {
        continue;
      }

      const timeZone = resolveTimeZone(profile.timezone, context.defaultTimeZone);
      if (this.isQuietAt(context.now, timeZone)) continue;

      const clock = localClock(context.now, timeZone);
      const thresholdDays = afterMs / DAY_MS;
      const spanDays = Math.max(1, maxAgeMs / DAY_MS - thresholdDays);
      const inactiveDays = inactiveMs / DAY_MS;
      const progress = clamp01((inactiveDays - thresholdDays) / spanDays);
      const relevance = 0.55 + (1 - progress) * 0.25;
      const recency = 1 - progress * 0.8;
      const risk = clamp01(0.35 + (1 - warmth) * 0.35 + 0.1);
      const name = cleanDisplayName(profile.displayName);
      const greetingName = name ? `, ${name}` : '';

      drafts.push({
        kind: 'check_in',
        // La clave depende del episodio de inactividad, no del día: así un
        // check-in no se repite cada jornada mientras siga sin haber contacto.
        dedupeKey: `check_in:${guildId ?? ''}:${relationship.userId}:${lastInteractionAt}`,
        delivery: 'dm',
        guildId,
        userId: relationship.userId,
        timeZone,
        reason: `Relación cálida sin contacto desde hace ${Math.floor(inactiveDays)} días`,
        fallbackText: `Hola${greetingName}. Hace un tiempo que no coincidimos por aquí; ¿cómo va todo? Sin prisa.`,
        relevance,
        relationship: warmth,
        recency,
        risk,
        profile,
        relationshipState: relationship,
        localHour: clock.hour,
        localDay: clock.day,
      });
    }
    return drafts;
  }

  private greetingDrafts(context: PlanContext): CandidateDraft[] {
    const channelId = context.config.greetingChannelId ?? context.config.defaultChannelId;
    if (!channelId) return [];
    const timeZone = context.defaultTimeZone;
    if (this.isQuietAt(context.now, timeZone)) return [];

    const clock = localClock(context.now, timeZone);
    const slot = greetingSlotFor(clock.hour, context.config.greetingWindows);
    if (!slot) return [];

    return [
      {
        kind: 'greeting',
        dedupeKey: `greeting:${context.guildId ?? ''}:${channelId}:${clock.day}`,
        delivery: 'channel',
        guildId: context.guildId,
        channelId,
        timeZone,
        reason: `Saludo de ${greetingLabel(slot)}`,
        fallbackText: greetingTemplate(slot),
        relevance: 0.4,
        relationship: 0.4,
        recency: 1,
        risk: 0.2,
        localHour: clock.hour,
        localDay: clock.day,
        greetingSlot: slot,
      },
    ];
  }

  private welcomeDrafts(
    socialEvents: InitiativeSocialEvent[],
    context: PlanContext,
  ): CandidateDraft[] {
    const drafts: CandidateDraft[] = [];
    const lookback = Math.max(0, context.config.welcomeLookbackMs);

    for (const event of socialEvents) {
      if (event.kind !== 'member_join' || !event.userId || event.isBot) continue;
      if (event.startsAt > context.nowMs || context.nowMs - event.startsAt > lookback) continue;

      const guildId = event.guildId ?? context.guildId;
      const channelId =
        event.channelId?.trim() ||
        context.config.welcomeChannelId?.trim() ||
        context.config.defaultChannelId?.trim();
      if (!channelId) continue;

      const timeZone = resolveTimeZone(event.timeZone, context.defaultTimeZone);
      if (this.isQuietAt(context.now, timeZone)) continue;

      const clock = localClock(context.now, timeZone);
      const member: InitiativeMember = {
        userId: event.userId,
        guildId: guildId ?? '',
        displayName: event.displayName,
        channelId,
        joinedAt: event.startsAt,
        isBot: false,
      };
      const relationship = findRelationship(context.relationships, event.userId, guildId, context.guildId);
      const warmth = clamp01(relationship?.warmth ?? 0.3);
      const ageRatio = lookback === 0 ? 1 : clamp01((context.nowMs - event.startsAt) / lookback);
      const name = cleanDisplayName(event.displayName) ?? event.userId;

      drafts.push({
        kind: 'welcome',
        dedupeKey: `welcome:${guildId ?? ''}:${event.userId}`,
        delivery: 'channel',
        guildId,
        channelId,
        userId: event.userId,
        timeZone,
        reason: `Nuevo miembro: ${name}`,
        fallbackText: this.welcomeMessage(member),
        relevance: 0.9 - ageRatio * 0.25,
        relationship: warmth,
        recency: 1 - ageRatio * 0.7,
        risk: 0.08,
        member,
        relationshipState: relationship,
        localHour: clock.hour,
        localDay: clock.day,
      });
    }
    return drafts;
  }

  private eventDrafts(
    socialEvents: InitiativeSocialEvent[],
    context: PlanContext,
  ): CandidateDraft[] {
    const drafts: CandidateDraft[] = [];
    const lookahead = Math.max(0, context.config.eventLookaheadMs);

    for (const event of socialEvents) {
      if (event.kind !== 'scheduled_event') continue;
      if (event.startsAt < context.nowMs || event.startsAt > context.nowMs + lookahead) continue;

      const eventKey = cleanText(event.key, 160);
      const title = cleanText(event.title, 160);
      if (!eventKey || !title) continue;

      const guildId = event.guildId ?? context.guildId;
      const channelId = event.channelId?.trim() || context.config.defaultChannelId?.trim();
      if (!channelId) continue;

      const timeZone = resolveTimeZone(event.timeZone, context.defaultTimeZone);
      if (this.isQuietAt(context.now, timeZone)) continue;

      const clock = localClock(context.now, timeZone);
      const ratio = lookahead === 0 ? 1 : clamp01(1 - (event.startsAt - context.nowMs) / lookahead);
      const when = formatEventWhen(event.startsAt, timeZone);
      const description = cleanText(event.description, 180);

      drafts.push({
        kind: 'event',
        dedupeKey: `event:${guildId ?? ''}:${eventKey}`,
        delivery: 'channel',
        guildId,
        channelId,
        timeZone,
        reason: `Evento programado: ${title}`,
        fallbackText: `Recuerden que «${title}» empieza el ${when}.${description ? ` ${description}` : ''}`,
        relevance: 0.7 + ratio * 0.2,
        relationship: 0.5,
        recency: 0.6 + ratio * 0.4,
        risk: 0.05,
        eventKey,
        event,
        localHour: clock.hour,
        localDay: clock.day,
      });
    }
    return drafts;
  }

  private finalizeDraft(draft: CandidateDraft): InitiativeCandidate {
    const relevance = clamp01(draft.relevance);
    const relationship = clamp01(draft.relationship);
    const recency = clamp01(draft.recency);
    const risk = clamp01(draft.risk);
    const score = round(
      clamp01(
        relevance * 0.45 + relationship * 0.3 + recency * 0.15 + (1 - risk) * 0.1,
      ),
      4,
    );
    const fallbackText = truncate(draft.fallbackText.trim(), this.config.maxChars);

    return {
      id: `init_${sha256(draft.dedupeKey).slice(0, 20)}`,
      dedupeKey: draft.dedupeKey,
      kind: draft.kind,
      delivery: draft.delivery,
      guildId: draft.guildId,
      channelId: draft.channelId,
      userId: draft.userId,
      timeZone: draft.timeZone,
      reason: draft.reason,
      score,
      scoreBreakdown: { relevance, relationship, recency, risk },
      cost: draft.cost ?? 1,
      fallbackText,
      context: {
        kind: draft.kind,
        profile: draft.profile,
        relationship: draft.relationshipState,
        commitment: draft.commitment,
        event: draft.event,
        member: draft.member,
        channelId: draft.channelId,
        guildId: draft.guildId,
        timeZone: draft.timeZone,
        localHour: draft.localHour,
        localDay: draft.localDay,
        greetingSlot: draft.greetingSlot,
        reason: draft.reason,
        fallbackText,
      },
      commitmentId: draft.commitmentId,
      eventKey: draft.eventKey,
    };
  }

  private async generateText(
    candidate: InitiativeCandidate,
  ): Promise<{ text: string; fallback: boolean }> {
    try {
      const generated = await this.options.text.generate(candidate.kind, candidate.context);
      const cleaned = cleanGeneratedText(generated, this.config.maxChars);
      if (cleaned && !looksManipulative(cleaned)) {
        return { text: cleaned, fallback: false };
      }
      return { text: candidate.fallbackText, fallback: true };
    } catch (error) {
      this.options.logger?.warn(
        { err: error, kind: candidate.kind, userId: candidate.userId },
        'Initiative: el generador fallo; se usa plantilla breve',
      );
      return { text: candidate.fallbackText, fallback: true };
    }
  }

  private async withinCooldown(
    userId: string | undefined,
    guildId: string | undefined,
    nowMs: number,
    cache: Map<string, Promise<InitiativeLogEntry | null>>,
    kind?: InitiativeKind,
  ): Promise<boolean> {
    if (!userId || this.config.cooldownMs <= 0) return false;
    // Seguir un compromiso abierto no debe esperar 6 h porque antes se envió
    // un cumpleaños o una bienvenida: para follow_up el margen es de 1 h.
    const cooldownMs = kind === 'follow_up' ? Math.min(this.config.cooldownMs, 3_600_000) : this.config.cooldownMs;
    const key = personKey(guildId, userId);
    let last = cache.get(key);
    if (!last) {
      last = this.options.data.getLastInitiative(userId, guildId);
      cache.set(key, last);
    }
    let entry: InitiativeLogEntry | null;
    try {
      entry = await last;
    } catch (error) {
      cache.delete(key);
      this.options.logger?.warn(
        { err: error, operation: 'getLastInitiative' },
        'Initiative: no se pudo verificar el cooldown; no se envia',
      );
      return true;
    }
    if (!entry || !isCommittedStatus(entry.status)) return false;
    const at = entry.sentAt ?? entry.createdAt;
    return nowMs - at < cooldownMs;
  }

  private isQuietAt(now: Date, timeZone: string): boolean {
    try {
      return this.isQuiet({
        now,
        timeZone,
        quietHours: this.config.quietHours ?? DISABLED_QUIET_HOURS,
      });
    } catch (error) {
      this.options.logger?.warn(
        { err: error },
        'Initiative: no se pudo evaluar el horario silencioso; no se envia',
      );
      return true;
    }
  }

  /**
   * La política de DM es un permiso aparte del consentimiento del perfil: un
   * usuario puede haber aceptado DMs y aun así estar fuera de la whitelist o
   * con la política apagada. Ante cualquier fallo se falla en cerrado.
   */
  private canSendDmTo(userId: string | undefined): boolean {
    if (!userId) return false;
    try {
      return this.options.canDm ? this.options.canDm(userId) : true;
    } catch (error) {
      this.options.logger?.warn(
        { err: error, userId },
        'Initiative: fallo al evaluar la política de DM; no se envia',
      );
      return false;
    }
  }

  private async appendLog(entry: InitiativeLogEntry): Promise<void> {
    try {
      await this.options.data.appendInitiativeLog(entry);
    } catch (error) {
      this.options.logger?.warn(
        { err: error, dedupeKey: entry.dedupeKey },
        'Initiative: no se pudo registrar la iniciativa',
      );
    }
  }

  private async safe<T>(operation: () => Promise<T>, fallback: T, name: string): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      this.options.logger?.warn({ err: error, operation: name }, 'Initiative: fallo en puerto de datos');
      return fallback;
    }
  }
}

const defaultIsQuiet: InitiativeIsQuiet = ({ now, timeZone, quietHours }) => {
  if (!quietHours.enabled) return false;
  try {
    const zone = resolveTimeZone(quietHours.timeZone, timeZone);
    return isQuietNow(`${quietHours.start}-${quietHours.end}`, now, zone);
  } catch {
    return true;
  }
};

function compareCandidates(a: InitiativeCandidate, b: InitiativeCandidate): number {
  const byScore = b.score - a.score;
  if (Math.abs(byScore) > 1e-9) return byScore;
  const byPriority = KIND_PRIORITY[b.kind] - KIND_PRIORITY[a.kind];
  if (byPriority !== 0) return byPriority;
  if (a.dedupeKey < b.dedupeKey) return -1;
  if (a.dedupeKey > b.dedupeKey) return 1;
  return 0;
}

function isCommittedStatus(status: InitiativeLogStatus): boolean {
  return status === 'sent' || status === 'planned';
}

function personKey(guildId: string | undefined, userId: string): string {
  return `${guildId ?? ''}:${userId}`;
}

function channelKey(guildId: string | undefined, channelId: string): string {
  return `${guildId ?? ''}:${channelId}`;
}

function findProfile(
  profiles: Map<string, InitiativeProfile>,
  userId: string,
  guildId: string | undefined,
  scopeGuildId: string | undefined,
): InitiativeProfile | undefined {
  return (
    profiles.get(personKey(guildId ?? scopeGuildId, userId)) ??
    profiles.get(personKey('', userId))
  );
}

function findRelationship(
  relationships: Map<string, InitiativeRelationship>,
  userId: string,
  guildId: string | undefined,
  scopeGuildId: string | undefined,
): InitiativeRelationship | undefined {
  return (
    relationships.get(personKey(guildId ?? scopeGuildId, userId)) ??
    relationships.get(personKey('', userId))
  );
}

function increment(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function logCost(entry: InitiativeLogEntry): number {
  const value = entry.payload?.cost;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  return 1;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function cleanDisplayName(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const name = value
    .replace(/@everyone/gi, '')
    .replace(/@here/gi, '')
    .replace(/<@!?\d+>/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return name || undefined;
}

function cleanGeneratedText(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return null;
  return truncate(text, maxChars);
}

/** Evita que el generador convierta la iniciativa en presión o culpa. */
function looksManipulative(text: string): boolean {
  return /(?:no me ignores|no me dejes|me debes|tienes que responderme|necesito que me respondas|si no me respondes|me vas a abandonar|solo (?:me )?tienes (?:a )?m[ií]|nadie (?:te|me) quiere|te vas a arrepentir)/i.test(
    text,
  );
}

function withMention(text: string, userId: string | undefined): string {
  if (!userId || !/^\d{15,25}$/.test(userId)) return text;
  const mention = `<@${userId}>`;
  return text.startsWith(mention) ? text : `${mention} ${text}`;
}

function parseBirthday(value: string | null | undefined): { month: number; day: number } | null {
  if (!value) return null;
  const match = /^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})$/.exec(value.trim());
  if (!match) return null;
  const year = match[1] ? Number(match[1]) : 2000;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (!Number.isInteger(day) || day < 1 || day > maxDay) return null;
  return { month, day };
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** ¿La fecha local corresponde al cumpleaños? El 29/02 cae el 28 en años no bisiestos. */
function birthdayMatchesYear(
  parts: { year: number; month: number; day: number },
  birthday: { month: number; day: number },
): boolean {
  if (parts.month === birthday.month && parts.day === birthday.day) return true;
  return (
    birthday.month === 2 &&
    birthday.day === 29 &&
    parts.month === 2 &&
    parts.day === 28 &&
    !isLeapYear(parts.year)
  );
}

const validTimeZones = new Map<string, boolean>();

function isValidTimeZone(timeZone: string | null | undefined): boolean {
  if (!timeZone) return false;
  const cached = validTimeZones.get(timeZone);
  if (cached !== undefined) return cached;
  let valid = false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
    valid = true;
  } catch {
    valid = false;
  }
  validTimeZones.set(timeZone, valid);
  return valid;
}

function resolveTimeZone(preferred: string | null | undefined, fallback: string): string {
  if (preferred && isValidTimeZone(preferred)) return preferred;
  if (fallback && isValidTimeZone(fallback)) return fallback;
  return 'UTC';
}

function startOfDayMs(date: Date, timeZone: string): number {
  const zone = resolveTimeZone(timeZone, 'UTC');
  const parts = zonedParts(date, zone);
  return zonedTimeToUtc(parts.year, parts.month, parts.day, 0, 0, zone);
}

function localClock(now: Date, timeZone: string): { hour: number; day: string } {
  const zone = resolveTimeZone(timeZone, 'UTC');
  const parts = zonedParts(now, zone);
  const day = [
    String(parts.year),
    String(parts.month).padStart(2, '0'),
    String(parts.day).padStart(2, '0'),
  ].join('-');
  return { hour: parts.hour, day };
}

function greetingSlotFor(
  hour: number,
  windows: InitiativeGreetingWindows,
): GreetingSlot | null {
  const entries: Array<[GreetingSlot, GreetingWindow | undefined]> = [
    ['morning', windows.morning],
    ['afternoon', windows.afternoon],
    ['evening', windows.evening],
  ];
  for (const [slot, range] of entries) {
    if (!range) continue;
    const [start, end] = range;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) continue;
    const matches =
      start < end ? hour >= start && hour < end : hour >= start || hour < end;
    if (matches) return slot;
  }
  return null;
}

function greetingLabel(slot: GreetingSlot): string {
  switch (slot) {
    case 'morning':
      return 'buenos días';
    case 'afternoon':
      return 'buenas tardes';
    default:
      return 'buenas noches';
  }
}

function greetingTemplate(slot: GreetingSlot): string {
  switch (slot) {
    case 'morning':
      return 'Buenos días. ¿Cómo va la mañana?';
    case 'afternoon':
      return 'Buenas tardes. ¿Qué tal va el día?';
    default:
      return 'Buenas noches. ¿Qué tal el día?';
  }
}

function formatEventWhen(at: number, timeZone: string): string {
  const zone = resolveTimeZone(timeZone, 'UTC');
  try {
    return new Intl.DateTimeFormat('es-ES', {
      timeZone: zone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(at));
  } catch {
    return new Date(at).toISOString();
  }
}
