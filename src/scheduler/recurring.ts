import { zonedParts, zonedTimeToUtc } from './time.js';

export interface Stoppable {
  stop(): void;
}

export function nextDailyAt(hour: number, timeZone: string, now = new Date()): number {
  const parts = zonedParts(now, timeZone);
  let at = zonedTimeToUtc(parts.year, parts.month, parts.day, hour, 0, timeZone);
  if (at <= now.getTime() + 1_000) {
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1_000);
    const next = zonedParts(tomorrow, timeZone);
    at = zonedTimeToUtc(next.year, next.month, next.day, hour, 0, timeZone);
  }
  return at;
}

/** Ejecuta fn a la hora local indicada, cada dia, sin solapar ejecuciones. */
export function scheduleDaily(
  hour: number,
  timeZone: string,
  fn: () => Promise<void> | void,
): Stoppable {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let running = false;

  const arm = (): void => {
    if (stopped) return;
    const delay = Math.max(1_000, nextDailyAt(hour, timeZone) - Date.now());
    timer = setTimeout(() => {
      void (async () => {
        if (running) return;
        running = true;
        try {
          await fn();
        } finally {
          running = false;
          arm();
        }
      })();
    }, delay);
    timer.unref?.();
  };
  arm();

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}

export function scheduleInterval(
  ms: number,
  fn: () => Promise<void> | void,
): Stoppable {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void Promise.resolve(fn()).finally(() => {
      running = false;
    });
  }, ms);
  timer.unref?.();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}
