/**
 * Indicador de "escribiendo…" con refresco.
 *
 * Discord lo apaga a los ~10 s, así que un turno largo (por ejemplo, generar
 * una imagen) se veía como si el bot no estuviera haciendo nada y contestara
 * de golpe. Se refresca cada 8 s hasta llamar a stop().
 */
export interface TypingChannel {
  sendTyping?: () => Promise<unknown>;
}

export interface TypingHandle {
  stop: () => void;
}

export function startTyping(channel: TypingChannel | null | undefined, intervalMs = 8_000): TypingHandle {
  const send = channel?.sendTyping;
  if (typeof send !== 'function' || !channel) return { stop: () => undefined };
  void send.call(channel).catch(() => undefined);
  const timer = setInterval(() => {
    void send.call(channel).catch(() => undefined);
  }, intervalMs);
  timer.unref?.();
  return {
    stop: () => {
      clearInterval(timer);
    },
  };
}

export interface TypingGate {
  /** Empieza a mostrar "escribiendo…". Idempotente. */
  begin: () => void;
  stop: () => void;
}

/**
 * Como startTyping, pero no muestra nada hasta que de verdad hay algo que
 * enviar. Evita el fantasma de "escribiendo…" en turnos que solo están
 * pensando y acaban sin decir nada.
 */
export function createTypingGate(
  channel: TypingChannel | null | undefined,
  intervalMs = 8_000,
): TypingGate {
  let handle: TypingHandle | null = null;
  return {
    begin: () => {
      if (handle) return;
      handle = startTyping(channel, intervalMs);
    },
    stop: () => {
      handle?.stop();
      handle = null;
    },
  };
}
