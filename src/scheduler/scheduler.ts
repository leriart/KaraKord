import type { Logger } from '../logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { JobsRepo, JobRecord } from './jobs.js';
import { sleep, withTimeout, TimeoutError } from '../util/async.js';

export type JobHandler = (job: JobRecord) => Promise<void>;

export interface SchedulerOptions {
  pollMs?: number;
  batch?: number;
  /** Jobs que pueden correr a la vez. */
  maxInFlight?: number;
  /** Corte defensivo para que un handler colgado no bloquee la cola. */
  jobTimeoutMs?: number;
}

/**
 * Runner persistente de jobs.
 *
 * El tick solo reclama trabajo; los handlers corren en paralelo con un límite.
 * Así una llamada lenta al modelo no frena recordatorios, respuestas tardías
 * ni el resto de la cola. `drain()` espera a que no quede nada en vuelo.
 */
export class Scheduler {
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private readonly running = new Map<string, Promise<void>>();
  private readonly handlers = new Map<string, JobHandler>();
  private readonly maxInFlight: number;
  private readonly jobTimeoutMs: number;

  constructor(
    private readonly jobs: JobsRepo,
    private readonly logger: Logger,
    private readonly metrics?: Metrics,
    private readonly options: SchedulerOptions = {},
  ) {
    this.maxInFlight = Math.max(1, options.maxInFlight ?? 4);
    this.jobTimeoutMs = Math.max(5_000, options.jobTimeoutMs ?? 120_000);
  }

  register(type: string, handler: JobHandler): this {
    this.handlers.set(type, handler);
    return this;
  }

  start(): void {
    if (this.timer) return;
    const pollMs = this.options.pollMs ?? 1_000;
    const requeued = this.jobs.requeueStaleRunning(Math.max(5 * 60_000, this.jobTimeoutMs * 2));
    if (requeued > 0) {
      this.logger.warn({ requeued }, 'Jobs que quedaron en ejecución tras un cierre se reencolaron');
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, pollMs);
    this.timer.unref?.();
    void this.tick();
    this.logger.info(
      { pollMs, handlers: [...this.handlers.keys()], maxInFlight: this.maxInFlight },
      'Scheduler iniciado',
    );
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    // No bloquea el apagado para siempre; los handlers tienen su propio timeout.
    await Promise.race([this.drain(), sleep(5_000)]);
  }

  /** Espera a que terminen todos los jobs en vuelo (útil en pruebas y apagado). */
  async drain(): Promise<void> {
    while (this.running.size > 0) {
      await Promise.allSettled([...this.running.values()]);
    }
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (this.running.size >= this.maxInFlight) return;
      const due = this.jobs.due(now, this.options.batch ?? 10);
      for (const candidate of due) {
        if (this.running.size >= this.maxInFlight) break;
        if (this.running.has(candidate.id)) continue;
        const job = this.jobs.claim(candidate.id);
        if (!job) continue;
        const task = this.runJob(job).finally(() => {
          this.running.delete(job.id);
        });
        this.running.set(job.id, task);
      }
    } finally {
      this.ticking = false;
    }
  }

  private async runJob(job: JobRecord): Promise<void> {
    const handler = this.handlers.get(job.type);
    if (!handler) {
      this.jobs.fail(job.id, `Sin handler para ${job.type}`, { maxAttempts: 1 });
      this.metrics?.counter('karakord_jobs_failed_total', {
        type: job.type,
        reason: 'no_handler',
      });
      return;
    }
    const started = Date.now();
    try {
      await withTimeout(handler(job), this.jobTimeoutMs, `job ${job.type}`);
      this.jobs.complete(job.id);
      this.metrics?.counter('karakord_jobs_total', { type: job.type, status: 'done' });
      this.metrics?.observe('karakord_job_duration_ms', Date.now() - started, {
        type: job.type,
      });
      this.logger.debug({ jobId: job.id, type: job.type }, 'Job completado');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Un timeout no se reintenta a ciegas: el handler puede seguir vivo y
      // enviar el mensaje, así que un reintento duplicaría la entrega.
      this.jobs.fail(job.id, message, error instanceof TimeoutError ? { maxAttempts: 1 } : {});
      this.metrics?.counter('karakord_jobs_total', { type: job.type, status: 'failed' });
      this.logger.warn(
        { err: error, jobId: job.id, type: job.type },
        'Job falló',
      );
    }
  }
}
