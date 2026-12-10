import type { Brain } from '../brain/types.js';
import type { Logger } from '../logger.js';
import type { MemoryStore } from '../memory/store.js';
import type { CostService } from '../observability/cost.js';
import type { Metrics } from '../observability/metrics.js';

export interface HealthCheck {
  name: string;
  ok: boolean;
  detail?: string;
  latencyMs?: number;
}

export interface HealthSnapshot {
  ok: boolean;
  checkedAt: number;
  uptimeSeconds: number;
  checks: HealthCheck[];
}

export class HealthService {
  private lastAlertAt = 0;
  private cached?: { at: number; snapshot: HealthSnapshot };

  constructor(
    private readonly brain: Brain,
    private readonly memory: MemoryStore,
    private readonly cost: CostService,
    private readonly metrics: Metrics,
    private readonly logger: Logger,
    private readonly options: {
      webhook?: string;
      alertCooldownMs?: number;
      cacheTtlMs?: number;
      fetchImpl?: typeof fetch;
      version?: string;
      /**
       * Estado de la conexión con Discord. Se inyecta de forma opcional para
       * no acoplar el health a discord.js. `configured=false` (modo
       * configuración, sin token) cuenta como sano: el contenedor no debe
       * reiniciarse en bucle mientras el operador configura el bot.
       */
      discord?: () => { configured: boolean; ready: boolean };
    } = {},
  ) {}

  async check(force = false): Promise<HealthSnapshot> {
    const cacheTtl = Math.max(0, this.options.cacheTtlMs ?? 30_000);
    if (!force && this.cached && Date.now() - this.cached.at < cacheTtl) {
      return this.cached.snapshot;
    }
    const checks: HealthCheck[] = [];
    const started = Date.now();

    try {
      const stats = this.memory.stats();
      checks.push({
        name: 'database',
        ok: true,
        detail: `${stats.messages} mensajes, ${stats.facts} hechos`,
        latencyMs: Date.now() - started,
      });
    } catch (error) {
      checks.push({ name: 'database', ok: false, detail: String(error) });
    }

    const brainStarted = Date.now();
    try {
      const ok = await this.brain.health();
      checks.push({
        name: 'gateway',
        ok,
        detail: ok ? 'alcanzable' : 'sin respuesta',
        latencyMs: Date.now() - brainStarted,
      });
    } catch (error) {
      checks.push({ name: 'gateway', ok: false, detail: String(error), latencyMs: Date.now() - brainStarted });
    }

    const budget = this.cost.snapshot();
    const budgetOk = budget.budgetCents <= 0 || budget.spentCents < budget.budgetCents;
    checks.push({
      name: 'budget',
      ok: budgetOk,
      detail: `${budget.spentCents.toFixed(2)} / ${budget.budgetCents.toFixed(2)} centavos`,
    });

    const discord = this.options.discord?.();
    if (discord) {
      checks.push({
        name: 'discord',
        ok: !discord.configured || discord.ready,
        detail: !discord.configured
          ? 'no configurado'
          : discord.ready
            ? 'conectado'
            : 'sin conexión',
      });
    }

    const snapshot: HealthSnapshot = {
      ok: checks.every((check) => check.ok),
      checkedAt: Date.now(),
      uptimeSeconds: this.metrics.snapshot().uptimeSeconds,
      checks,
    };
    this.metrics.gauge('karakord_health', snapshot.ok ? 1 : 0);
    if (!snapshot.ok) {
      this.metrics.counter('karakord_health_failures_total');
      await this.alert(snapshot);
    }
    this.cached = { at: Date.now(), snapshot };
    return snapshot;
  }

  private async alert(snapshot: HealthSnapshot): Promise<void> {
    const webhook = this.options.webhook;
    if (!webhook) return;
    const cooldown = this.options.alertCooldownMs ?? 10 * 60_000;
    if (Date.now() - this.lastAlertAt < cooldown) return;
    this.lastAlertAt = Date.now();
    const failed = snapshot.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.detail}`);
    try {
      const fetchImpl = this.options.fetchImpl ?? fetch;
      await fetchImpl(webhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          content: `KaraKord health degraded (${this.options.version ?? 'dev'}): ${failed.join(' | ')}`.slice(0, 1_900),
        }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error) {
      this.logger.warn({ err: error }, 'No se pudo enviar la alerta de salud');
    }
  }
}
