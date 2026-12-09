import { describe, expect, it } from 'vitest';
import { AbortError, Semaphore, TimeoutError, withTimeout } from '../src/util/async.js';

describe('Semaphore', () => {
  it('no sobre-suscribe plazas cuando un release despierta a un waiter', async () => {
    const semaphore = new Semaphore(2);
    const release1 = await semaphore.acquire();
    const release2 = await semaphore.acquire();

    const third = semaphore.acquire();
    await Promise.resolve();
    release1();
    // Un acquire nuevo llega justo después del release, antes de que el
    // waiter despierto pueda continuar. No debe colarse una tercera plaza.
    const fourth = semaphore.acquire();
    expect(semaphore.running).toBe(2);
    await Promise.resolve();
    expect(semaphore.running).toBe(2);

    const release3 = await third;
    release2();
    const release4 = await fourth;
    expect(semaphore.running).toBe(2);

    release3();
    release4();
    expect(semaphore.running).toBe(0);
  });

  it('limita la concurrencia real bajo carga', async () => {
    const semaphore = new Semaphore(3);
    let active = 0;
    let maxActive = 0;
    const tasks = Array.from({ length: 20 }, () =>
      semaphore.run(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
      }),
    );
    await Promise.all(tasks);
    expect(maxActive).toBeLessThanOrEqual(3);
    expect(semaphore.running).toBe(0);
  });
});

describe('withTimeout', () => {
  it('reporta TimeoutError y aborta la senal externa al vencer', async () => {
    const controller = new AbortController();
    const pending = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(controller.signal.reason instanceof Error ? controller.signal.reason : new AbortError('prueba')),
        { once: true },
      );
    });

    await expect(
      withTimeout(pending, 20, 'prueba', {
        onTimeout: () => controller.abort(new AbortError('prueba')),
      }),
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(controller.signal.aborted).toBe(true);
  });

  it('rechaza al instante si la senal ya estaba abortada', async () => {
    const controller = new AbortController();
    controller.abort(new AbortError('apagado'));
    await expect(
      withTimeout(new Promise(() => undefined), 10_000, 'prueba', {
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(AbortError);
  });

  it('corta la espera cuando la senal aborta aunque la promesa siga viva', async () => {
    const controller = new AbortController();
    const pending = withTimeout(new Promise<void>(() => undefined), 10_000, 'prueba', {
      signal: controller.signal,
    });
    controller.abort(new AbortError('apagado'));
    await expect(pending).rejects.toBeInstanceOf(AbortError);
  });
});
