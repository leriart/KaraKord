import type { Brain } from '../brain/types.js';
import { logger } from '../logger.js';
import type { MemoryStore, EpisodeRecord } from '../memory/store.js';
import type { CostService } from '../observability/cost.js';
import type { Metrics } from '../observability/metrics.js';
import type { SettingsService } from '../settings/service.js';
import { dayKey } from '../util/ids.js';
import { isGuildAllowed } from '../security/access.js';
import { tokenize, truncate } from '../util/text.js';

/** Resumenes diarios por canal: la capa episodica de la memoria. */
export class SummaryService {
  constructor(
    private readonly brain: Brain,
    private readonly memory: MemoryStore,
    private readonly settings: SettingsService,
    private readonly cost: CostService,
    private readonly metrics?: Metrics,
  ) {}

  async summarizeChannel(
    channelId: string,
    options: { day?: string; since?: number; now?: number } = {},
  ): Promise<EpisodeRecord | null> {
    const now = options.now ?? Date.now();
    const since = options.since ?? now - 24 * 60 * 60 * 1_000;
    const min = this.settings.get().summary.minMessages;
    const messages = this.memory.messagesSince(channelId, since, 500);
    if (messages.length < min) return null;

    const day = options.day ?? dayKey(new Date(now), this.memory.timezone);
    const transcript = truncate(
      messages
        .map((message) => `${message.role === 'assistant' ? this.settings.get().identity.name : message.authorName ?? message.userId}: ${message.content}`)
        .join('\n'),
      8_000,
    );

    let summary: string;
    const summarize = (input: string, maxTokens: number) =>
      this.brain.chat({
        sessionKey: `karakord:summary:${channelId}`,
        messages: [
          {
            role: 'system',
            content:
              'Resume la conversacion de Discord en 3 a 6 vinetas cortas en espanol. Incluye temas, decisiones, hechos sobre personas y pendientes. No inventes nada que no aparezca. No incluyas enlaces ni IDs.',
          },
          { role: 'user', content: input },
        ],
        maxTokens,
        temperature: 0.3,
      });
    try {
      let reply: Awaited<ReturnType<typeof summarize>>;
      try {
        reply = await summarize(transcript, 2_000);
      } catch (firstError) {
        logger.warn(
          { err: firstError, channelId },
          'Resumen fallo con el transcript completo; se reintenta con uno corto',
        );
        reply = await summarize(truncate(transcript, 4_000), 2_200);
      }
      summary = reply.text.trim();
      if (!summary) throw new Error('resumen vacio');
      this.cost.record({
        channelId,
        kind: 'summary',
        usage: reply.usage,
        promptText: transcript,
        responseText: summary,
      });
    } catch (error) {
      logger.warn({ err: error, channelId }, 'Resumen con el cerebro fallo; se usa resumen local');
      summary = localSummary(messages.map((message) => message.content), messages.length);
    }

    const topics = topTopics(messages.map((message) => message.content));
    const episode = this.memory.saveEpisode({
      channelId,
      guildId: messages[0]?.guildId,
      day,
      summary,
      topics,
      messageCount: messages.length,
      createdAt: now,
    });
    await this.memory.indexText('episode', episode.id, summary).catch(() => undefined);
    this.metrics?.counter('karakord_summaries_total', { channelId });
    this.memory.audit({
      actor: this.settings.get().identity.name,
      action: 'memory.summary',
      target: channelId,
      detail: { day, messages: messages.length, episodeId: episode.id },
    });
    return episode;
  }

  /**
   * Resumen rodante: cada pocos minutos resume lo hablado en los canales con
   * actividad y lo guarda como episodio del día. Así el contexto de "todo lo
   * que pasó" está fresco sin esperar al resumen diario de las 4.
   */
  async rollupRecent(
    options: { windowMs?: number; sinceMs?: number; now?: number; minMessages?: number } = {},
  ): Promise<number> {
    const now = options.now ?? Date.now();
    const windowMs = options.windowMs ?? 15 * 60_000;
    const sinceMs = options.sinceMs ?? 3 * 60 * 60_000;
    const minMessages = options.minMessages ?? 10;
    const channels = this.memory.activeChannelsSince(now - windowMs, 50);
    let updated = 0;
    for (const channel of channels) {
      if (!isGuildAllowed(this.settings.get().access, channel.guildId)) continue;
      try {
        const messages = this.memory
          .messagesSince(channel.channelId, now - sinceMs, 200)
          .filter((message) => message.content.trim().length > 0);
        if (messages.length < minMessages) continue;
        const transcript = truncate(
          messages
            .map(
              (message) =>
                `${message.role === 'assistant' ? this.settings.get().identity.name : message.authorName ?? message.userId}: ${message.content}`,
            )
            .join('\n'),
          6_000,
        );
        const reply = await this.brain.chat({
          sessionKey: `karakord:rollup:${channel.channelId}`,
          maxTokens: 1_200,
          temperature: 0.3,
          timeoutMs: 20_000,
          maxRetries: 0,
          messages: [
            {
              role: 'system',
              content:
                'Resume esta conversación de Discord en 2 a 4 viñetas muy cortas, en español. Qué se habló, qué se decidió, qué quedó pendiente y cualquier dato sobre personas. Sin opiniones ni inventar. Sin enlaces ni IDs.',
            },
            { role: 'user', content: transcript },
          ],
        });
        const summary = reply.text.trim();
        if (!summary) continue;
        this.memory.saveEpisode({
          channelId: channel.channelId,
          ...(channel.guildId ? { guildId: channel.guildId } : {}),
          day: dayKey(new Date(now), this.memory.timezone),
          summary: `[Al día] ${summary}`,
          topics: topTopics(messages.map((message) => message.content), 5),
          messageCount: messages.length,
        });
        updated += 1;
      } catch (error) {
        logger.debug({ err: error, channelId: channel.channelId }, 'No se pudo actualizar el resumen rodante');
      }
    }
    if (updated > 0) this.metrics?.counter('karakord_rollups_total', { updated: String(updated) });
    return updated;
  }

  async runDaily(now = Date.now()): Promise<EpisodeRecord[]> {
    const channels = this.memory.listChannels(100);
    const results: EpisodeRecord[] = [];
    for (const channel of channels) {
      if (channel.policy === 'off') continue;
      if (!isGuildAllowed(this.settings.get().access, channel.guildId)) continue;
      try {
        const episode = await this.summarizeChannel(channel.id, { now });
        if (episode) results.push(episode);
      } catch (error) {
        logger.warn({ err: error, channelId: channel.id }, 'No se pudo resumir el canal');
      }
    }
    return results;
  }
}

function localSummary(contents: string[], messageCount: number): string {
  const topics = topTopics(contents, 6);
  if (topics.length === 0) return `Conversacion de ${messageCount} mensajes sin temas claros.`;
  return [
    `Resumen local de ${messageCount} mensajes (el modelo no estuvo disponible):`,
    ...topics.map((topic) => `- Se hablo de ${topic}`),
  ].join('\n');
}

export function topTopics(contents: string[], limit = 5): string[] {
  const counts = new Map<string, number>();
  for (const content of contents) {
    for (const token of tokenize(content)) {
      if (token.length < 4) continue;
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([token]) => token);
}
