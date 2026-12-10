import type { Logger } from '../logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { JobsRepo, JobRecord } from './jobs.js';
import { AbortError, sleep, withTimeout, TimeoutError } from '../util/async.js';

export type JobHandler = (job: JobRecord, signal: AbortSignal) => Promise<void>;

/**
 * Qué hacer con un job que aparece `running` cuando ya no puede haber un
 * handler vivo (arranque o recuperación en caliente). Por defecto `fail`:
 * es preferible no repetir un efecto visible (un mensaje) que duplicarlo.
 */
export type InterruptionPolicy = 'retry' | 'fail';

export interface JobRegistrationOptions {
  /**
   * Política ante una interrupción. Puede depender del job (p. ej. un aviso de
   * imagen es seguro de reintentar porque comprueba `isDelivered`).
   */
  onInterrupted?: InterruptionPolicy | ((job: JobRecord) => InterruptionPolicy);
  /**
   * Timeout del handler para este tipo. Si se omite, aplica `jobTimeoutMs`.
   * Debe cubrir el trabajo real (p. ej. un turno del agente) para que el corte
   * defensivo no marque `failed` mientras el efecto aún puede ocurrir.
   */
  timeoutMs?: number;
}

interface JobRegistration {
  handler: JobHandler;
  onInterrupted: InterruptionPolicy | ((job: JobRecord) => InterruptionPolicy);
  timeoutMs?: number;
}

const INTERRUPTED_ERROR =
  'interrumpido por reinicio; no se reintenta para no duplicar el efecto';
const STALE_ERROR =
  'interrumpido o atascado; no se reintenta para no duplicar el efecto';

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
  private readonly registrations = new Map<string, JobRegistration>();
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

  register(type: string, handler: JobHandler, options: JobRegistrationOptions = {}): this {
    this.registrations.set(type, {
      handler,
      onInterrupted: options.onInterrupted ?? 'fail',
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
    return this;
  }

  /**
   * Aborta el handler de un job en vuelo (p. ej. cuando el operador lo cancela
   * desde el panel). El handler debe respetar la señal y comprobarla antes de
   * producir el efecto visible. Devuelve false si el job no está en vuelo.
   */
  abort(jobId: string, reason: unknown = new AbortError('cancelado')): boolean {
    const controller = this.aborts.get(jobId);
    if (!controller) return false;
    controller.abort(reason);
    return true;
  }

  private policyFor(job: JobRecord): InterruptionPolicy {
    const registration = this.registrations.get(job.type);
    const policy = registration?.onInterrupted ?? 'fail';
    return typeof policy === 'function' ? policy(job) : policy;
  }

  /**
   * Reencola o falla los jobs `running` según la política de su tipo. En el
   * arranque no hay handlers propios, así que se aplica a todos; en caliente
   * solo a los que superaron el umbral (`staleBefore`) y nunca a uno que este
   * proceso tenga en vuelo.
   */
  private recoverInterrupted(options: { staleBefore?: number; reason: string }): {
    retried: number;
    failed: number;
  } {
    let retried = 0;
    let failed = 0;
    for (const job of this.jobs.running()) {
      if (this.running.has(job.id)) continue;
      if (options.staleBefore !== undefined && job.updatedAt >= options.staleBefore) continue;
      if (this.policyFor(job) === 'retry') {
        if (this.jobs.requeue(job.id)) retried += 1;
      } else if (this.jobs.failPermanently(job.id, options.reason)) {
        failed += 1;
      }
    }
    return { retried, failed };
  }

  /** Umbral de la recuperación en caliente, según el mayor timeout registrado. */
  private staleThresholdMs(): number {
    let maxTimeout = this.jobTimeoutMs;
    for (const registration of this.registrations.values()) {
      if (registration.timeoutMs !== undefined) {
        maxTimeout = Math.max(maxTimeout, registration.timeoutMs);
      }
    }
    return Math.max(5 * 60_000, maxTimeout * 2);
  }

  start(): void {
    if (this.timer) return;
    this.stopping = false;
    const pollMs = this.options.pollMs ?? 1_000;
    // Al arrancar no hay handlers propios en vuelo: todo `running` es de una
    // ejecución anterior que no pudo terminar. Los tipos con efecto visible
    // se fallan en vez de repetirse; los seguros de reintentar vuelven a la
    // cola. El operador puede reintentar un `failed` desde el panel.
    const { retried, failed } = this.recoverInterrupted({ reason: INTERRUPTED_ERROR });
    if (retried > 0 || failed > 0) {
      this.logger.warn(
        { requeued: retried, failed, failedReason: INTERRUPTED_ERROR },
        'Jobs que quedaron en ejecución tras un cierre se recuperaron',
      );
    }
    this.lastStaleCheck = Date.now();
    this.timer = setInterval(() => {
      void this.tick();
    }, pollMs);
    this.timer.unref?.();
    void this.tick();
    this.logger.info(
      { pollMs, handlers: [...this.registrations.keys()], maxInFlight: this.maxInFlight },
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
        const staleBefore = now - this.staleThresholdMs();
        const stale = this.recoverInterrupted({ staleBefore, reason: STALE_ERROR });
        if (stale.retried > 0 || stale.failed > 0) {
          this.logger.warn(
            { requeued: stale.retried, failed: stale.failed },
            'Jobs atascados en ejecución se recuperaron',
          );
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
    const registration = this.registrations.get(job.type);
    if (!registration) {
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
      handlerPromise = Promise.resolve(registration.handler(job, controller.signal));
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
    const timeoutMs = Math.max(5_000, registration.timeoutMs ?? this.jobTimeoutMs);
    try {
      await withTimeout(tracked, timeoutMs, `job ${job.type}`, {
        signal: controller.signal,
        onTimeout: () =>
          controller.abort(new TimeoutError(`job ${job.type}`, timeoutMs)),
      });
      if (this.jobs.complete(job.id)) {
        this.metrics?.counter('karakord_jobs_total', { type: job.type, status: 'done' });
        this.metrics?.observe('karakord_job_duration_ms', Date.now() - started, {
          type: job.type,
        });
        this.logger.debug({ jobId: job.id, type: job.type }, 'Job completado');
      } else {
        // El operador lo canceló mientras corría: no se pisa `cancelled`.
        this.metrics?.counter('karakord_jobs_total', { type: job.type, status: 'cancelled' });
        this.logger.debug({ jobId: job.id, type: job.type }, 'Job cancelado durante la ejecución');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const cancelled = this.jobs.get(job.id)?.status === 'cancelled';
      if (!cancelled) {
        // Un timeout o un abort no se reintentan a ciegas: el handler puede
        // seguir vivo y enviar el mensaje, así que un reintento duplicaría la
        // entrega.
        this.jobs.fail(
          job.id,
          message,
          error instanceof TimeoutError || error instanceof AbortError ? { maxAttempts: 1 } : {},
        );
      }
      this.metrics?.counter('karakord_jobs_total', {
        type: job.type,
        status: cancelled ? 'cancelled' : 'failed',
      });
      this.logger.warn(
        { err: error, jobId: job.id, type: job.type },
        'Job falló',
      );
    }
  }
}
