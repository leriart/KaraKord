import type { Logger } from '../logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { JobsRepo, JobRecord } from './jobs.js';
import { sleep } from '../util/async.js';

export type JobHandler = (job: JobRecord) => Promise<void>;

/** Runner persistente de jobs. Un solo tick a la vez por proceso. */
export class Scheduler {
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private readonly handlers = new Map<string, JobHandler>();

  constructor(
    private readonly jobs: JobsRepo,
    private readonly logger: Logger,
    private readonly metrics?: Metrics,
    private readonly options: { pollMs?: number; batch?: number } = {},
  ) {}

  register(type: string, handler: JobHandler): this {
    this.handlers.set(type, handler);
    return this;
  }

  start(): void {
    if (this.timer) return;
    const pollMs = this.options.pollMs ?? 1_000;
    this.timer = setInterval(() => {
      void this.tick();
    }, pollMs);
    this.timer.unref?.();
    void this.tick();
    this.logger.info({ pollMs, handlers: [...this.handlers.keys()] }, 'Scheduler iniciado');
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (let i = 0; i < 20 && this.ticking; i += 1) await sleep(100);
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const due = this.jobs.due(now, this.options.batch ?? 10);
      for (const candidate of due) {
        const job = this.jobs.claim(candidate.id);
        if (!job) continue;
        const handler = this.handlers.get(job.type);
        if (!handler) {
          this.jobs.fail(job.id, `Sin handler para ${job.type}`, { maxAttempts: 1 });
          this.metrics?.counter('karakord_jobs_failed_total', { type: job.type, reason: 'no_handler' });
          continue;
        }
        try {
          const started = Date.now();
          await handler(job);
          this.jobs.complete(job.id);
          this.metrics?.counter('karakord_jobs_total', { type: job.type, status: 'done' });
          this.metrics?.observe('karakord_job_duration_ms', Date.now() - started, { type: job.type });
          this.logger.debug({ jobId: job.id, type: job.type }, 'Job completado');
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.jobs.fail(job.id, message);
          this.metrics?.counter('karakord_jobs_total', { type: job.type, status: 'failed' });
          this.logger.warn({ err: error, jobId: job.id, type: job.type }, 'Job fallo');
        }
      }
    } finally {
      this.ticking = false;
    }
  }
}
