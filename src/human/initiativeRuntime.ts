import type { Client } from 'discord.js';
import type { Brain } from '../brain/types.js';
import type { Logger } from '../logger.js';
import type { CostService } from '../observability/cost.js';
import type { Metrics } from '../observability/metrics.js';
import type { MemoryStore } from '../memory/store.js';
import type { SocialMemory, RelationshipState, UserProfile } from '../memory/social.js';
import type { SettingsService } from '../settings/service.js';
import { isDmAllowed, isGuildAllowed } from '../security/access.js';
import { isQuietNow } from '../util/ids.js';
import {
  InitiativeService,
  type InitiativeCandidate,
  type InitiativeCommitment,
  type InitiativeConfig,
  type InitiativeDataPort,
  type InitiativeKind,
  type InitiativeLogEntry,
  type InitiativeOutboundMessage,
  type InitiativeProfile,
  type InitiativeRelationship,
  type InitiativeSendPort,
  type InitiativeSocialEvent,
  type InitiativeTextContext,
  type InitiativeTextPort,
} from './initiative.js';
import type { MemberJoinEvent } from '../handlers/social.js';

export interface InitiativeRuntimeDeps {
  client: Client;
  social: SocialMemory;
  memory: MemoryStore;
  settings: SettingsService;
  brain: Brain;
  cost: CostService;
  logger: Logger;
  metrics: Metrics;
}

export interface InitiativeRuntime {
  runAll(): Promise<void>;
  runGuild(guildId: string): Promise<void>;
  welcome(event: MemberJoinEvent): Promise<boolean>;
}

/**
 * Adapta la iniciativa social a Discord, SQLite y al cerebro del bot.
 *
 * El planificador (`InitiativeService`) queda aislado; este módulo solo conecta
 * sus puertos y decide canales por defecto, DMs y generación de texto.
 */
export function createInitiativeRuntime(deps: InitiativeRuntimeDeps): InitiativeRuntime {
  const data = createDataPort(deps);
  const send = createSendPort(deps);
  const text = createTextPort(deps);
  let running = false;
  const welcomeInFlight = new Set<string>();

  const buildService = (guildId: string): InitiativeService => {
    const settings = deps.settings.get();
    const guild = deps.client.guilds.cache.get(guildId);
    const defaultChannelId = findDefaultChannel(guild);
    const respectQuiet =
      settings.humanity.attention.quietRespect && settings.participation.quietHours.enabled;
    const config: Partial<InitiativeConfig> = {
      enabled: settings.humanity.initiative.enabled,
      dmEnabled: settings.humanity.initiative.dmEnabled,
      followUps: settings.humanity.initiative.followUps,
      checkIns: settings.humanity.initiative.followUps,
      greetings: settings.humanity.initiative.greetings,
      welcome: settings.humanity.initiative.welcome,
      birthdays: settings.humanity.initiative.birthdays,
      events: settings.humanity.initiative.events,
      maxPerDay: settings.humanity.initiative.maxPerDay,
      cooldownMs: settings.humanity.initiative.cooldownMs,
      dailyBudget: Math.max(1, settings.humanity.initiative.maxPerDay),
      maxPerUserPerDay: 1,
      maxPerChannelPerDay: 3,
      minWarmth: 0.55,
      timezone: settings.participation.quietHours.timezone,
      quietHours: respectQuiet
        ? {
            enabled: true,
            start: settings.participation.quietHours.start,
            end: settings.participation.quietHours.end,
            timeZone: settings.participation.quietHours.timezone,
          }
        : null,
      defaultChannelId: defaultChannelId ?? undefined,
      greetingChannelId: defaultChannelId ?? undefined,
      welcomeChannelId: defaultChannelId ?? undefined,
    };
    return new InitiativeService({
      data,
      send,
      text,
      config,
      // La política de acceso manda incluso por encima del consentimiento del
      // perfil: dmPolicy off/whitelist y admin/owner se resuelven aquí.
      canDm: (userId) => isDmAllowed(deps.settings.get().access, userId),
      isQuiet: ({ now, timeZone, quietHours }) =>
        quietHours.enabled
          ? isQuietNow(`${quietHours.start}-${quietHours.end}`, now, timeZone)
          : false,
      logger: deps.logger,
    });
  };

  return {
    async runAll() {
      if (running) return;
      running = true;
      try {
        const access = deps.settings.get().access;
        for (const guild of deps.client.guilds.cache.values()) {
          if (!isGuildAllowed(access, guild.id)) continue;
          await runOne(guild.id);
        }
      } finally {
        running = false;
      }
    },

    async runGuild(guildId: string) {
      if (running) return;
      running = true;
      try {
        const access = deps.settings.get().access;
        if (!isGuildAllowed(access, guildId)) return;
        await runOne(guildId);
      } finally {
        running = false;
      }
    },

    async welcome(event: MemberJoinEvent) {
      const settings = deps.settings.get();
      if (!settings.humanity.enabled) return false;
      if (!settings.humanity.initiative.enabled || !settings.humanity.initiative.welcome) {
        return false;
      }
      if (!isGuildAllowed(settings.access, event.guildId)) return false;
      if (
        settings.humanity.attention.quietRespect &&
        settings.participation.quietHours.enabled &&
        isQuietNow(
          `${settings.participation.quietHours.start}-${settings.participation.quietHours.end}`,
          new Date(),
          settings.participation.quietHours.timezone,
        )
      ) {
        return false;
      }
      if (event.userIsBot) return false;
      const key = `welcome:${event.guildId}:${event.userId}`;
      if (deps.social.hasInitiative(key) || welcomeInFlight.has(key)) return false;
      welcomeInFlight.add(key);
      try {
        const guild = deps.client.guilds.cache.get(event.guildId);
        const channelId = findDefaultChannel(guild);
        if (!channelId) return false;
        if (deps.memory.getChannel(channelId)?.policy === 'off') {
          deps.logger.debug(
            { guildId: event.guildId, channelId },
            'Bienvenida omitida: el canal está desactivado',
          );
          return false;
        }
        const profile = deps.social.getProfile(event.userId, event.guildId);
        if (profile && !profile.memoryConsent) {
          // Sin consentimiento no se personaliza, pero una bienvenida pública sigue
          // siendo parte de la vida normal del servidor.
        }
        const service = buildService(event.guildId);
        const text = service.welcomeMessage({
          userId: event.userId,
          guildId: event.guildId,
          displayName: event.displayName,
          channelId,
          joinedAt: event.joinedAt,
          isBot: event.userIsBot,
        });
        const sent = await send.sendMessage({
          channelId,
          guildId: event.guildId,
          userId: event.userId,
          text,
          kind: 'welcome',
          dedupeKey: key,
        });
        deps.social.logInitiative({
          kind: 'welcome',
          userId: event.userId,
          channelId,
          guildId: event.guildId,
          reason: 'nuevo miembro',
          status: 'sent',
          payload: { messageId: sent?.messageId, text },
          dedupeKey: key,
        });
        deps.metrics.counter('karakord_welcome_total');
        return true;
      } catch (error) {
        deps.logger.debug({ err: error, guildId: event.guildId }, 'No se pudo enviar la bienvenida');
        return false;
      } finally {
        welcomeInFlight.delete(key);
      }
    },
  };

  async function runOne(guildId: string): Promise<void> {
    const settings = deps.settings.get();
    if (!settings.humanity.enabled || !settings.humanity.initiative.enabled) return;
    if (!isGuildAllowed(settings.access, guildId)) return;
    const service = buildService(guildId);
    const result = await service.run({ guildId });
    if (result.sent.length > 0) {
      deps.metrics.counter('karakord_initiative_sent_total', {}, result.sent.length);
      deps.logger.info(
        { guildId, sent: result.sent.length, planned: result.planned.length, failed: result.failed.length },
        'Iniciativa social ejecutada',
      );
    }
  }
}

function createDataPort(deps: InitiativeRuntimeDeps): InitiativeDataPort {
  const { social, memory } = deps;

  const profileFor = (profile: UserProfile): InitiativeProfile => ({
    userId: profile.userId,
    guildId: profile.guildId || undefined,
    displayName: memory.getUser(profile.userId)?.displayName,
    timezone: profile.timezone,
    birthday: profile.birthday,
    preferredChannelId: profile.preferredChannelId,
    dmConsent: profile.dmConsent,
    proactiveConsent: profile.proactiveConsent,
  });

  const relationshipFor = (relationship: RelationshipState): InitiativeRelationship => ({
    userId: relationship.userId,
    guildId: relationship.guildId || undefined,
    warmth: relationship.warmth,
    lastInteractionAt: relationship.lastInteractionAt,
  });

  const mapLog = (entry: ReturnType<SocialMemory['initiativesSince']>[number]): InitiativeLogEntry => ({
    id: entry.id,
    dedupeKey: entry.dedupeKey ?? entry.id,
    kind: entry.kind as InitiativeKind,
    userId: entry.userId,
    channelId: entry.channelId,
    guildId: entry.guildId,
    reason: entry.reason ?? '',
    status: entry.status as InitiativeLogEntry['status'],
    payload:
      entry.payload && typeof entry.payload === 'object'
        ? (entry.payload as Record<string, unknown>)
        : undefined,
    createdAt: entry.createdAt,
    sentAt: entry.sentAt,
  });

  return {
    async listCommitments(query) {
      const commitments = social.listOpenCommitments({
        guildId: query?.guildId,
        limit: 100,
      });
      return commitments
        .filter((entry) => {
          if (query?.status && entry.status !== query.status) return false;
          const due = entry.followUpAt ?? entry.dueAt;
          if (query?.dueAtOrBefore !== undefined && (due === undefined || due > query.dueAtOrBefore)) {
            return false;
          }
          return true;
        })
        .map(
          (entry): InitiativeCommitment => ({
            id: entry.id,
            userId: entry.userId,
            guildId: entry.guildId || undefined,
            channelId: entry.channelId,
            description: entry.description,
            dueAt: entry.dueAt,
            followUpAt: entry.followUpAt,
            status: entry.status,
            createdAt: entry.createdAt,
          }),
        );
    },

    async listProfiles(guildId) {
      const profiles = guildId
        ? [...social.listProfiles(guildId), ...social.listProfiles('')]
        : social.listProfiles();
      const seen = new Set<string>();
      return profiles
        .filter((profile) => {
          const key = `${profile.userId}:${profile.guildId}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map(profileFor);
    },

    async listRelationships(guildId) {
      if (!guildId) return [];
      const rows = social.topRelationships(guildId, 200);
      const global = social.topRelationships('', 200);
      const seen = new Set<string>();
      return [...rows, ...global]
        .filter((relationship) => {
          if (seen.has(relationship.userId)) return false;
          seen.add(relationship.userId);
          return true;
        })
        .map(relationshipFor);
    },

    async listSocialEvents(query) {
      const events = social.listEvents({
        from: query.from,
        to: query.to,
        guildId: query.guildId,
        limit: 200,
      });
      return events
        .map((event): InitiativeSocialEvent | null => {
          const detail =
            event.detail && typeof event.detail === 'object'
              ? (event.detail as Record<string, unknown>)
              : {};
          if (event.kind === 'member.join') {
            return {
              key: event.eventKey,
              kind: 'member_join',
              guildId: event.guildId,
              channelId: event.channelId,
              userId: event.actorId,
              displayName:
                typeof detail.displayName === 'string'
                  ? detail.displayName
                  : typeof detail.username === 'string'
                    ? detail.username
                    : undefined,
              isBot: detail.isBot === true,
              startsAt: event.createdAt,
            };
          }
          if (event.kind.startsWith('scheduled_event.')) {
            return {
              key: event.eventKey,
              kind: 'scheduled_event',
              guildId: event.guildId,
              channelId: event.channelId,
              title: typeof detail.name === 'string' ? detail.name : undefined,
              description:
                typeof detail.description === 'string' ? detail.description : undefined,
              startsAt:
                typeof detail.scheduledStartAt === 'number'
                  ? detail.scheduledStartAt
                  : event.createdAt,
              endsAt:
                typeof detail.scheduledEndAt === 'number' ? detail.scheduledEndAt : undefined,
            };
          }
          return null;
        })
        .filter((event): event is InitiativeSocialEvent => event !== null);
    },

    async getLastInitiative(userId, guildId) {
      const entry = social.lastInitiativeFor(userId, guildId);
      return entry ? mapLog(entry) : null;
    },

    async countInitiativesSince(since, guildId) {
      return social
        .initiativesSince(since, guildId)
        .filter((entry) => !entry.kind.startsWith('agent.'))
        .filter((entry) => entry.status === 'sent' || entry.status === 'planned').length;
    },

    async listInitiativesSince(since, guildId) {
      return social
        .initiativesSince(since, guildId)
        .filter((entry) => !entry.kind.startsWith('agent.'))
        .map(mapLog)
        .filter((entry) => entry.status === 'sent' || entry.status === 'planned');
    },

    async appendInitiativeLog(entry) {
      social.logInitiative({
        id: entry.id,
        kind: entry.kind,
        userId: entry.userId,
        channelId: entry.channelId,
        guildId: entry.guildId,
        reason: entry.reason,
        status: entry.status,
        payload: entry.payload,
        dedupeKey: entry.dedupeKey,
        createdAt: entry.createdAt,
        sentAt: entry.sentAt,
      });
    },

    async hasInitiative(dedupeKey) {
      return social.hasInitiative(dedupeKey);
    },

    async markCommitmentFollowedUp(commitmentId) {
      social.completeCommitment(commitmentId);
    },
  };
}

function createSendPort(deps: InitiativeRuntimeDeps): InitiativeSendPort {
  return {
    async sendMessage(message) {
      const channelId = message.channelId;
      if (!channelId) throw new Error('iniciativa sin canal');
      const settings = deps.settings.get();
      if (message.guildId && !isGuildAllowed(settings.access, message.guildId)) {
        throw new Error('guild fuera de la allowlist');
      }
      if (deps.memory.getChannel(channelId)?.policy === 'off') {
        throw new Error('canal desactivado por política (policy=off)');
      }
      const channel = await deps.client.channels.fetch(channelId);
      if (!channel || !('send' in channel)) throw new Error('canal no disponible');
      const sent = await channel.send({
        content: message.text,
        allowedMentions: {
          parse: [],
          users: message.userId ? [message.userId] : [],
        },
      });
      deps.memory.recordMessage({
        id: sent.id,
        channelId,
        guildId: message.guildId,
        userId: deps.client.user?.id ?? 'bot',
        authorName: deps.client.user?.username ?? deps.settings.get().identity.name,
        role: 'assistant',
        content: message.text,
        isDm: !message.guildId,
      });
      await deps.memory
        .indexText('message', sent.id, message.text)
        .catch(() => undefined);
      return { messageId: sent.id };
    },

    async sendDm(message) {
      if (!message.userId) throw new Error('DM sin destinatario');
      if (!isDmAllowed(deps.settings.get().access, message.userId)) {
        throw new Error('DM bloqueado por la política de acceso (dmPolicy)');
      }
      const user = await deps.client.users.fetch(message.userId);
      const sent = await user.send({
        content: message.text,
        allowedMentions: { parse: [] },
      });
      deps.memory.recordMessage({
        id: sent.id,
        channelId: sent.channelId,
        guildId: undefined,
        userId: deps.client.user?.id ?? 'bot',
        authorName: deps.client.user?.username ?? deps.settings.get().identity.name,
        role: 'assistant',
        content: message.text,
        isDm: true,
      });
      await deps.memory
        .indexText('message', sent.id, message.text)
        .catch(() => undefined);
      return { messageId: sent.id };
    },
  };
}

function createTextPort(deps: InitiativeRuntimeDeps): InitiativeTextPort {
  return {
    async generate(kind, context) {
      const prompt = buildInitiativePrompt(kind, context, deps.settings.get().identity.name);
      try {
        const result = await deps.brain.chat({
          sessionKey: 'karakord:initiative',
          maxTokens: 220,
          temperature: 0.7,
          messages: [
            {
              role: 'system',
              content:
                'Eres una persona en Discord. Escribes mensajes breves, naturales y respetuosos. No inventas datos, no usas markdown, no mencionas sistema, memoria ni reglas internas. Si no sabes algo, preguntas con naturalidad. Devuelve solo el mensaje.',
            },
            { role: 'user', content: prompt },
          ],
        });
        deps.cost.record({
          channelId: context.channelId ?? 'initiative',
          kind: `initiative.${kind}`,
          usage: result.usage,
          promptText: prompt,
          responseText: result.text,
        });
        const clean = result.text.trim().replace(/^["']|["']$/g, '');
        return clean.length > 0 ? clean.slice(0, 800) : context.fallbackText;
      } catch (error) {
        deps.logger.debug({ err: error, kind }, 'Iniciativa: fallback de texto');
        return context.fallbackText;
      }
    },
  };
}

function buildInitiativePrompt(
  kind: InitiativeKind,
  context: InitiativeTextContext,
  botName: string,
): string {
  const relation =
    context.relationship !== undefined
      ? `Calidez ${context.relationship.warmth.toFixed(2)}.`
      : 'Relación normal.';
  const person = context.profile?.displayName ?? 'la persona';
  const lines = [
    `Tu nombre: ${botName}.`,
    `Tipo de mensaje: ${kind}.`,
    `Persona: ${person}. ${relation}`,
    `Hora local: ${context.localHour}:00 (${context.timeZone}).`,
    `Motivo: ${context.reason}.`,
  ];
  if (context.commitment) {
    lines.push(`Tema pendiente: ${context.commitment.description}.`);
  }
  if (context.event?.title) {
    lines.push(`Evento: ${context.event.title}.`);
  }
  lines.push(
    'Escribe 1 o 2 frases. No saludes de forma genérica si ya hablaste con la persona. No insistas ni reclames respuesta. No inventes intimidad.',
  );
  return lines.join('\n');
}

function findDefaultChannel(guild: { systemChannelId?: string | null; channels?: { cache: Map<string, unknown> } } | undefined): string | null {
  if (!guild) return null;
  if (guild.systemChannelId) return guild.systemChannelId;
  const channels = guild.channels?.cache;
  if (!channels) return null;
  for (const channel of channels.values()) {
    const candidate = channel as {
      id?: string;
      type?: number;
      isTextBased?: () => boolean;
      permissionsFor?: unknown;
    };
    if (candidate.id && candidate.type === 0) return candidate.id;
  }
  return null;
}
