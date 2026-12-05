import type { MemoryStore } from '../memory/store.js';
import type { SettingsService } from '../settings/service.js';
import type { ChatUsage } from '../brain/types.js';
import type { Metrics } from './metrics.js';
import { dayKey } from '../util/ids.js';

export class CostService {
  constructor(
    private readonly memory: MemoryStore,
    private readonly settings: SettingsService,
    private readonly metrics?: Metrics,
  ) {}

  estimateTokens(text: string): number {
    return Math.max(1, Math.ceil(text.length / 4));
  }

  costCents(usage: ChatUsage): number {
    const budget = this.settings.get().budget;
    const input = (usage.promptTokens / 1_000_000) * budget.costInputPerMTok * 100;
    const output = (usage.completionTokens / 1_000_000) * budget.costOutputPerMTok * 100;
    return Number((input + output).toFixed(6));
  }

  record(options: {
    channelId?: string;
    kind: string;
    usage?: ChatUsage;
    promptText?: string;
    responseText?: string;
  }): number {
    const usage =
      options.usage && options.usage.totalTokens > 0
        ? options.usage
        : {
            promptTokens: this.estimateTokens(options.promptText ?? ''),
            completionTokens: this.estimateTokens(options.responseText ?? ''),
            totalTokens:
              this.estimateTokens(options.promptText ?? '') +
              this.estimateTokens(options.responseText ?? ''),
          };
    const cents = this.costCents(usage);
    this.memory.recordCost({
      channelId: options.channelId,
      kind: options.kind,
      tokensIn: usage.promptTokens,
      tokensOut: usage.completionTokens,
      costCents: cents,
    });
    this.metrics?.counter('karakord_tokens_total', { kind: options.kind, direction: 'in' }, usage.promptTokens);
    this.metrics?.counter('karakord_tokens_total', { kind: options.kind, direction: 'out' }, usage.completionTokens);
    this.metrics?.counter('karakord_cost_cents_total', { kind: options.kind }, cents);
    return cents;
  }

  spentToday(guildId?: string): number {
    return this.memory.costTodayCents(dayKey(new Date(), this.memory.timezone), guildId);
  }

  budgetExceeded(): boolean {
    const budget = this.settings.get().budget;
    if (budget.dailyCents <= 0) return false;
    return this.spentToday() >= budget.dailyCents;
  }

  remainingCents(): number {
    const budget = this.settings.get().budget;
    if (budget.dailyCents <= 0) return Number.POSITIVE_INFINITY;
    return Math.max(0, budget.dailyCents - this.spentToday());
  }

  snapshot(guildId?: string): {
    day: string;
    spentCents: number;
    budgetCents: number;
    remainingCents: number;
    byChannel: Array<{ channelId: string; costCents: number }>;
    inputPerMTok: number;
    outputPerMTok: number;
  } {
    const settings = this.settings.get().budget;
    const day = dayKey(new Date(), this.memory.timezone);
    return {
      day,
      spentCents: this.spentToday(guildId),
      budgetCents: settings.dailyCents,
      remainingCents: this.remainingCents(),
      byChannel: this.memory.costByChannel(day, guildId),
      inputPerMTok: settings.costInputPerMTok,
      outputPerMTok: settings.costOutputPerMTok,
    };
  }
}
