import type { Logger } from '../logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { JobsRepo, JobRecord } from './jobs.js';
import { AbortError, sleep, withTimeout, TimeoutError } from '../util/async.js';

export type JobHandler = (job: JobRecord, signal: AbortSignal) => Promise<void>;

export interface SchedulerOptions {
  pollMs?: number;
  batch?: number;
  /** Jobs que pueden correr a la vez. */
  maxInFlight?: number;
  /** Corte defensivo para que un handler colgado no bloquee la cola. */
  jobTimeoutMs?: number;
  /**
   * Filtro opcional por job. Devuelve false cuando el job no puede reclamarse
   * todavía (p. ej. necesita un cliente de Discord listo). El job sigue
   * `pending`: no se marca fallido ni se pierde.
   */
  canRun?: (job: JobRecord) => boolean;
}

export interface SchedulerStopOptions {
  /** Espera máxima tras abortar los jobs en vuelo (5 s por defecto). */
  timeoutMs?: number;
}

export interface SchedulerStopResult {
  /** true si quedaron handlers en vuelo al agotarse la espera. */
  forced: boolean;
  /** Jobs que seguían ejecutándose (incluidos los que ignoraron el abort). */
  remaining: number;
}

/**
 * Runner persistente de jobs.
 *
 * El tick solo reclama trabajo; los handlers corren en paralelo con un límite.
 * Así una llamada lenta al modelo no frena recordatorios, respuestas tardías
 * ni el resto de la cola. `drain()` espera a que no quede nada en vuelo.
 *
 * Al apagar se abortan los handlers cooperativos y se espera a que terminen de
 * verdad: un timeout corta la espera, no la ejecución, y cerrar SQLite mientras
 * un handler sigue vivo dejaría al proceso usando una base cerrada.
 */
export class Scheduler {
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private stopping = false;
  private readonly running = new Map<string, Promise<void>>();
  private readonly liveHandlers = new Set<Promise<void>>();
  private readonly aborts = new Map<string, AbortController>();
  private readonly handlers = new Map<string, JobHandler>();
  private readonly maxInFlight: number;
  private readonly jobTimeoutMs: number;
  private lastStaleCheck = 0;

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
    this.stopping = false;
    const pollMs = this.options.pollMs ?? 1_000;
    // Al arrancar no hay handlers propios en vuelo: todo `running` es de una
    // ejecución anterior que no pudo terminar. Se reencola sin esperar el
    // umbral, que solo aplica a la recuperación periódica en caliente.
    const requeued = this.jobs.requeueRunning();
    if (requeued > 0) {
      this.logger.warn({ requeued }, 'Jobs que quedaron en ejecución tras un cierre se reencolaron');
    }
    this.lastStaleCheck = Date.now();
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

  /**
   * Detiene el tick, aborta los jobs en vuelo y espera a que terminen.
   * Si un handler no responde al abort, devuelve `forced: true` con el número
   * de jobs que siguen vivos; el llamador no debe cerrar recursos compartidos
   * (SQLite) en ese caso.
   */
  async stop(options: SchedulerStopOptions = {}): Promise<SchedulerStopResult> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.running.size === 0 && this.liveHandlers.size === 0) {
      return { forced: false, remaining: 0 };
    }
    for (const controller of this.aborts.values()) {
      controller.abort(new AbortError('scheduler'));
    }
    const timeoutMs = Math.max(0, options.timeoutMs ?? 5_000);
    const drained = await Promise.race([
      this.drain().then(() => true),
      sleep(timeoutMs).then(() => false),
    ]);
    const remaining = Math.max(this.running.size, this.liveHandlers.size);
    if (!drained) {
      this.logger.warn(
        { remaining },
        'Scheduler: hay jobs o handlers en vuelo que ignoraron el abort; cierre forzado',
      );
    }
    return { forced: !drained, remaining };
  }

  /** Espera a que terminen todos los jobs y handlers en vuelo (pruebas y apagado). */
  async drain(): Promise<void> {
    while (this.running.size > 0 || this.liveHandlers.size > 0) {
      await Promise.allSettled([...this.running.values(), ...this.liveHandlers]);
    }
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.ticking || this.stopping) return;
    this.ticking = true;
    try {
      // Recuperación en caliente: un `running` que lleva más de
      // max(5 min, 2*timeout) sin avanzar ya no puede ser un handler vivo.
      if (now - this.lastStaleCheck >= 60_000) {
        this.lastStaleCheck = now;
        const stale = this.jobs.requeueStaleRunning(Math.max(5 * 60_000, this.jobTimeoutMs * 2));
        if (stale > 0) {
          this.logger.warn({ requeued: stale }, 'Jobs atascados en ejecución se reencolaron');
        }
      }
      if (this.running.size >= this.maxInFlight) return;
      const due = this.jobs.due(now, this.options.batch ?? 10);
      for (const candidate of due) {
        if (this.stopping) break;
        if (this.running.size >= this.maxInFlight) break;
        if (this.running.has(candidate.id)) continue;
        if (this.options.canRun && !this.options.canRun(candidate)) continue;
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
    const controller = new AbortController();
    this.aborts.set(job.id, controller);
    const started = Date.now();
    let handlerPromise: Promise<void>;
    try {
      handlerPromise = Promise.resolve(handler(job, controller.signal));
    } catch (error) {
      handlerPromise = Promise.reject(error);
    }
    // Se rastrea el handler real aunque el timeout corte la espera: así el
    // apagado sabe que sigue vivo y no cierra SQLite debajo de él.
    let tracked: Promise<void>;
    tracked = handlerPromise.finally(() => {
      this.liveHandlers.delete(tracked);
      this.aborts.delete(job.id);
    });
    this.liveHandlers.add(tracked);
    try {
      await withTimeout(tracked, this.jobTimeoutMs, `job ${job.type}`, {
        signal: controller.signal,
        onTimeout: () =>
          controller.abort(new TimeoutError(`job ${job.type}`, this.jobTimeoutMs)),
      });
      this.jobs.complete(job.id);
      this.metrics?.counter('karakord_jobs_total', { type: job.type, status: 'done' });
      this.metrics?.observe('karakord_job_duration_ms', Date.now() - started, {
        type: job.type,
      });
      this.logger.debug({ jobId: job.id, type: job.type }, 'Job completado');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Un timeout o un abort no se reintentan a ciegas: el handler puede
      // seguir vivo y enviar el mensaje, así que un reintento duplicaría la
      // entrega.
      this.jobs.fail(
        job.id,
        message,
        error instanceof TimeoutError || error instanceof AbortError ? { maxAttempts: 1 } : {},
      );
      this.metrics?.counter('karakord_jobs_total', { type: job.type, status: 'failed' });
      this.logger.warn(
        { err: error, jobId: job.id, type: job.type },
        'Job falló',
      );
    }
  }
}
