import { ChannelType, type Client, type Message } from 'discord.js';
import type { Logger } from '../logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { SocialMemory } from '../memory/social.js';
import type { SettingsService } from '../settings/service.js';
import { mentionsPersona } from '../filter/participation.js';
import { selectCatchUpMessages, summarizeCatchUp } from './perception.js';

export interface CatchUpDeps {
  client: Client;
  social: SocialMemory;
  settings: SettingsService;
  logger: Logger;
  metrics: Metrics;
  botId?: string;
  botNames?: string[];
  /** Procesa un mensaje atrasado con el pipeline normal (forzando el dedupe). */
  processMessage: (message: Message) => Promise<void>;
}

export interface CatchUpReport {
  channels: number;
  scanned: number;
  actions: number;
  summaries: Array<{ channelId: string; summary: string }>;
}

const CATCH_UP_OVERLAP_MS = 60_000;

/**
 * Recupera menciones y preguntas que quedaron sin responder mientras el bot
 * estuvo desconectado. Es deliberadamente conservador: solo actúa en canales
 * con atención previa, dentro de una ventana corta y con un máximo de acciones.
 */
export class CatchUpService {
  constructor(private readonly deps: CatchUpDeps) {}

  async run(now = Date.now()): Promise<CatchUpReport> {
    const settings = this.deps.settings.get();
    const report: CatchUpReport = { channels: 0, scanned: 0, actions: 0, summaries: [] };
    if (!settings.humanity.enabled || !settings.humanity.attention.enabled || !settings.humanity.attention.catchUp) {
      return report;
    }
    const botId = this.deps.botId ?? this.deps.client.user?.id ?? '';
    if (!botId) return report;

    const access = settings.access;
    const windowMs = settings.humanity.attention.catchUpWindowHours * 3_600_000;
    const maxMessages = Math.min(100, settings.humanity.attention.catchUpMaxMessages);
    let remaining = settings.humanity.attention.catchUpMaxActions;
    if (remaining <= 0) return report;

    const aliases = (this.deps.botNames ?? []).filter((name) => name.trim().length >= 2);
    for (const guild of this.deps.client.guilds.cache.values()) {
      if (access.guildPolicy === 'whitelist' && !access.guildWhitelist.includes(guild.id)) continue;
      for (const channel of guild.channels.cache.values()) {
        if (remaining <= 0) break;
        if (
          channel.type !== ChannelType.GuildText &&
          channel.type !== ChannelType.GuildAnnouncement &&
          channel.type !== ChannelType.PublicThread &&
          channel.type !== ChannelType.PrivateThread
        ) {
          continue;
        }
        if (!('messages' in channel)) continue;
        const attention = this.deps.social.getAttention(channel.id);
        if (!attention?.lastSeenAt) continue;
        if (now - attention.lastSeenAt > windowMs) continue;
        if (attention.lastBackfillAt && attention.lastBackfillAt >= attention.lastSeenAt) continue;

        report.channels += 1;
        let messages: Message[];
        try {
          const fetched = await channel.messages.fetch({ limit: maxMessages });
          messages = [...fetched.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
        } catch (error) {
          this.deps.logger.debug({ err: error, channelId: channel.id }, 'Catch-up: no se pudo leer el canal');
          this.deps.social.setBackfill(channel.id, now);
          continue;
        }
        report.scanned += messages.length;

        const since = attention.lastSeenAt - CATCH_UP_OVERLAP_MS;
        const candidates = messages.filter((message) => {
          if (message.author.bot || message.system) return false;
          if (message.createdTimestamp < since) return false;
          const mentioned =
            message.mentions.users.has(botId) ||
            aliases.some((name) => mentionsPersona(message.content, [name]));
          const repliedToBot = Boolean(
            message.reference?.messageId &&
              messages.some(
                (candidate) =>
                  candidate.id === message.reference?.messageId &&
                  candidate.author.id === botId,
              ),
          );
          return mentioned || repliedToBot;
        });

        const normalized = selectCatchUpMessages(
          candidates.map((message) => ({
            id: message.id,
            channelId: message.channelId,
            guildId: message.guildId ?? undefined,
            authorId: message.author.id,
            authorName: message.author.username,
            authorIsBot: message.author.bot,
            system: message.system,
            content: message.content,
            createdAt: message.createdTimestamp,
          })),
          { since, maxMessages: 10, now },
        );
        if (normalized.length > 0) {
          const summary = summarizeCatchUp(normalized, { maxChars: 700 });
          report.summaries.push({ channelId: channel.id, summary });
          this.deps.logger.info({ channelId: channel.id, summary }, 'Catch-up: actividad pendiente');
        }

        for (const candidate of candidates) {
          if (remaining <= 0) break;
          const index = messages.findIndex((message) => message.id === candidate.id);
          const answeredAfter = messages
            .slice(index + 1)
            .some((message) => message.author.id === botId);
          if (answeredAfter) continue;
          try {
            await this.deps.processMessage(candidate);
            remaining -= 1;
            report.actions += 1;
            this.deps.metrics.counter('karakord_catch_up_actions_total');
          } catch (error) {
            this.deps.logger.warn({ err: error, messageId: candidate.id }, 'Catch-up: fallo al procesar');
          }
        }
        this.deps.social.setBackfill(channel.id, now);
      }
    }

    if (report.channels > 0) {
      this.deps.metrics.counter('karakord_catch_up_channels_total', {}, report.channels);
      this.deps.logger.info(
        { channels: report.channels, scanned: report.scanned, actions: report.actions },
        'Catch-up completado',
      );
    }
    return report;
  }
}
