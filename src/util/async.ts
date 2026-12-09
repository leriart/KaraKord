/** Utilidades async sin dependencias externas. */

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} excedio ${ms} ms`);
    this.name = 'TimeoutError';
  }
}

export class AbortError extends Error {
  constructor(label = 'operacion') {
    super(`${label} cancelada`);
    this.name = 'AbortError';
  }
}

export interface WithTimeoutOptions {
  /** Corta la espera cuando la senal se dispara; no cancela la promesa original. */
  signal?: AbortSignal;
  /** Se invoca al vencer el plazo, antes de rechazar con `TimeoutError`. */
  onTimeout?: () => void;
}

function abortReason(signal: AbortSignal | undefined, label: string): Error {
  const reason: unknown = signal?.reason;
  return reason instanceof Error ? reason : new AbortError(label);
}

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label = 'operacion',
  options: WithTimeoutOptions = {},
): Promise<T> {
  if (options.signal?.aborted) {
    return Promise.reject(abortReason(options.signal, label));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    function finish(callback: () => void): void {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      callback();
    }

    function onAbort(): void {
      finish(() => reject(abortReason(options.signal, label)));
    }

    timer = setTimeout(() => {
      finish(() => {
        options.onTimeout?.();
        reject(new TimeoutError(label, ms));
      });
    }, ms);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

export interface RetryOptions {
  attempts: number;
  baseMs?: number;
  maxMs?: number;
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

export async function retry<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  const attempts = Math.max(1, options.attempts);
  const baseMs = options.baseMs ?? 250;
  const maxMs = options.maxMs ?? 5_000;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const canRetry =
        attempt < attempts && (options.shouldRetry ? options.shouldRetry(error, attempt) : true);
      if (!canRetry) throw error;
      const delay = Math.min(maxMs, baseMs * 2 ** (attempt - 1)) + Math.random() * baseMs;
      options.onRetry?.(error, attempt, delay);
      await sleep(delay);
    }
  }
  throw lastError;
}

/**
 * Ejecuta tareas async en serie por clave. Evita respuestas concurrentes
 * duplicadas para una misma sesion/canal.
 */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(task);
    const tail = current.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.finally(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return current;
  }

  get pending(): number {
    return this.tails.size;
  }
}

export class Semaphore {
  private active = 0;
  private readonly limit: number;
  private readonly waiters: Array<() => void> = [];

  constructor(limit: number) {
    this.limit = Math.max(1, Math.floor(limit));
  }

  async acquire(): Promise<() => void> {
    if (this.active < this.limit) {
      this.active += 1;
    } else {
      // `release()` transfiere el permiso directamente al waiter. Así el
      // contador no baja antes de que el waiter despierte y un `acquire()`
      // nuevo no puede colarse en esa ventana (carrera de sobre-suscripción).
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        // El permiso sigue ocupado, solo cambia de dueño.
        next();
      } else {
        this.active = Math.max(0, this.active - 1);
      }
    };
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await task();
    } finally {
      release();
    }
  }

  get running(): number {
    return this.active;
  }
}

/** Token bucket simple para limitar envios. */
export class TokenBucket {
  private tokens: number;
  private lastRefill = Date.now();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
  ) {
    this.tokens = capacity;
  }

  async take(count = 1): Promise<void> {
    while (true) {
      this.refill();
      if (this.tokens >= count) {
        this.tokens -= count;
        return;
      }
      const missing = count - this.tokens;
      const waitMs = Math.ceil((missing / this.refillPerSecond) * 1000);
      await sleep(Math.max(25, waitMs));
    }
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = (now - this.lastRefill) / 1000;
    if (elapsed <= 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSecond);
    this.lastRefill = now;
  }
}
