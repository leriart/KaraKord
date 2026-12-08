let active = 0;
const waiters = new Set<() => void>();

/**
 * Marca trabajo en curso (generar y enviar una respuesta) para que un
 * apagado ordenado espere a que termine en vez de cortar el mensaje.
 */
export function beginInflight(): () => void {
  active += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active = Math.max(0, active - 1);
    if (active === 0) {
      for (const resolve of [...waiters]) resolve();
    }
  };
}

export function inflightCount(): number {
  return active;
}

/** Espera a que no quede trabajo en curso; devuelve false si vence el plazo. */
export function waitForIdle(timeoutMs: number): Promise<boolean> {
  if (active === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      waiters.delete(done);
      resolve(true);
    };
    const timer = setTimeout(() => {
      waiters.delete(done);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    waiters.add(done);
  });
}

