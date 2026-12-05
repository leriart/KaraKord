import { KeyedQueue, TokenBucket, sleep } from '../util/async.js';

/**
 * Serializa y limita envios a Discord. Evita rafagas por canal y respuestas
 * intercaladas del mismo hilo.
 */
export class SendQueue {
  private readonly queue = new KeyedQueue();
  private readonly bucket: TokenBucket;
  private readonly lastSentAt = new Map<string, number>();

  constructor(
    private readonly minIntervalMs = 700,
    capacity = 6,
    refillPerSecond = 1.2,
  ) {
    this.bucket = new TokenBucket(capacity, refillPerSecond);
  }

  send<T>(key: string, task: () => Promise<T>): Promise<T> {
    return this.queue.run(key, async () => {
      await this.bucket.take();
      const last = this.lastSentAt.get(key) ?? 0;
      const wait = this.minIntervalMs - (Date.now() - last);
      if (wait > 0) await sleep(wait);
      try {
        return await task();
      } finally {
        this.lastSentAt.set(key, Date.now());
        if (this.lastSentAt.size > 1_000) {
          const oldest = this.lastSentAt.keys().next().value;
          if (oldest !== undefined) this.lastSentAt.delete(oldest);
        }
      }
    });
  }
}
