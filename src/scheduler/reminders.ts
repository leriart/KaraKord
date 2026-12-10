import type { Client } from 'discord.js';
import type { Logger } from '../logger.js';
import type { MemoryStore } from '../memory/store.js';
import type { Metrics } from '../observability/metrics.js';
import { sha256 } from '../util/text.js';
import type { JobsRepo } from './jobs.js';
import type { JobRecord } from './jobs.js';
import { parseWhen } from './time.js';

export interface ReminderInput {
  channelId: string;
  userId: string;
  text: string;
  when: string;
  timezone?: string;
  actor?: string;
}

export interface ReminderResult {
  id: string;
  at: number;
  description: string;
}

export class ReminderService {
  constructor(
    private readonly jobs: JobsRepo,
    private readonly client: Client,
    private readonly memory: MemoryStore,
    private readonly logger: Logger,
    private readonly metrics?: Metrics,
  ) {}

  schedule(input: ReminderInput, now = new Date()): ReminderResult {
    const when = parseWhen(input.when, now, input.timezone ?? this.memory.timezone);
    const text = input.text.trim().slice(0, 500);
    if (!text) throw new Error('El recordatorio esta vacio');
    const key = `rem:${input.channelId}:${input.userId}:${when.at}:${sha256(text).slice(0, 12)}`;
    const job = this.jobs.add({
      type: 'reminder',
      runAt: when.at,
      payload: {
        channelId: input.channelId,
        userId: input.userId,
        text,
        key,
      },
      key,
    });
    this.memory.audit({
      actor: input.actor ?? input.userId,
      action: 'reminder.create',
      target: job.id,
      detail: { channelId: input.channelId, at: when.at, text },
    });
    this.logger.info({ jobId: job.id, at: when.at, channelId: input.channelId }, 'Recordatorio programado');
    return { id: job.id, at: when.at, description: when.description };
  }

  async deliver(job: JobRecord): Promise<void> {
    const channelId = String(job.payload.channelId ?? '');
    const userId = String(job.payload.userId ?? '');
    const text = String(job.payload.text ?? '');
    if (!channelId || !text) throw new Error('Recordatorio sin canal o texto');
    const channel = await this.client.channels.fetch(channelId);
    if (!channel || !('send' in channel)) {
      throw new Error(`El canal ${channelId} ya no existe o no acepta mensajes`);
    }
    if (this.memory.getChannel(channelId)?.policy === 'off') {
      throw new Error(`El canal ${channelId} está desactivado en KaraKord`);
    }
    const content = `<@${userId}> recordatorio: ${text}`;
    const sent = await channel.send({
      content,
      allowedMentions: { users: [userId], parse: [] },
    });
    // A partir de aquí el mensaje YA se envió. Un fallo secundario no debe
    // propagarse: el scheduler reintentaría el job y el recordatorio saldría
    // dos veces. Se registra y se deja el job como completado.
    this.metrics?.counter('karakord_reminders_delivered_total');
    try {
      const guildId = 'guildId' in channel && typeof channel.guildId === 'string'
        ? channel.guildId
        : undefined;
      this.memory.recordMessage({
        id: sent.id,
        channelId,
        guildId,
        userId: this.client.user?.id ?? 'bot',
        authorName: this.client.user?.username ?? 'KaraKord',
        role: 'assistant',
        content,
        isDm: !guildId,
      });
      await this.memory.indexText('message', sent.id, content);
    } catch (error) {
      this.logger.warn(
        { err: error, jobId: job.id, channelId },
        'Recordatorio enviado; fallo al registrarlo en memoria',
      );
    }
    this.logger.info({ jobId: job.id, channelId, userId }, 'Recordatorio entregado');
  }

  listPending(limit = 50): JobRecord[] {
    return this.jobs.list({ status: 'pending', limit }).filter((job) => job.type === 'reminder');
  }
}
