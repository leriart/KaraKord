import type { Message } from 'discord.js';

export interface BurstOptions {
  /** Silencio necesario para considerar que la persona terminó de escribir. */
  quietMs?: number;
  /** Tiempo máximo de espera aunque siga escribiendo. */
  maxWaitMs?: number;
  /** Espera extra cuando Discord muestra "escribiendo". */
  typingGraceMs?: number;
}

interface Pending {
  key: string;
  messages: Message[];
  firstAt: number;
  options: Required<BurstOptions>;
  timer?: ReturnType<typeof setTimeout>;
  resolve: (messages: Message[] | null) => void;
}

const DEFAULTS: Required<BurstOptions> = {
  quietMs: 1_800,
  maxWaitMs: 7_000,
  typingGraceMs: 1_800,
};

/**
 * Agrupa mensajes seguidos de la misma persona en un solo turno.
 *
 * El primer mensaje espera a que la persona deje de escribir; los siguientes
 * se absorben en el mismo grupo y sus handlers terminan sin responder. Si la
 * persona vuelve a escribir mientras el bot genera, `hasNewerSince` permite
 * retractarse antes de enviar y dejar que el nuevo grupo responda.
 */
export class BurstCoordinator {
  private readonly pending = new Map<string, Pending>();
  private readonly latest = new Map<string, number>();
  private readonly recentByChannel = new Map<string, Array<{ at: number; authorId: string }>>();
  private readonly active = new Map<string, AbortController>();

  constructor(
    private readonly isTyping?: (key: string) => boolean,
    private readonly defaults: Required<BurstOptions> = DEFAULTS,
  ) {}

  static keyOf(message: Message): string {
    return message.channelId + ':' + message.author.id;
  }

  /** true si hay un mensaje nuevo del mismo autor después del instante dado. */
  hasNewerSince(key: string, since: number): boolean {
    return (this.latest.get(key) ?? 0) > since;
  }

  /** true si alguien más escribió en el canal después del instante dado. */
  hasNewerInChannel(channelId: string, since: number, exceptAuthorId?: string): boolean {
    const recent = this.recentByChannel.get(channelId);
    if (!recent) return false;
    return recent.some(
      (entry) => entry.at > since && (!exceptAuthorId || entry.authorId !== exceptAuthorId),
    );
  }

  isTypingNow(key: string): boolean {
    return this.isTyping?.(key) ?? false;
  }

  /** true si hay grupos esperando el silencio del autor. */
  hasPending(): boolean {
    return this.pending.size > 0;
  }

  /**
   * Devuelve el grupo completo al primer mensaje y null a los siguientes.
   * Si no hay coordinador configurado, el handler procesa el mensaje solo.
   */
  join(message: Message, options: BurstOptions = {}): Promise<Message[] | null> {
    const key = BurstCoordinator.keyOf(message);
    const now = Date.now();
    this.latest.set(key, now);
    if (this.latest.size > 5_000) {
      const cutoff = now - 60 * 60_000;
      for (const [entryKey, at] of this.latest) {
        if (at < cutoff) this.latest.delete(entryKey);
      }
    }
    const recent = this.recentByChannel.get(message.channelId) ?? [];
    recent.push({ at: now, authorId: message.author.id });
    if (recent.length > 20) recent.shift();
    this.recentByChannel.set(message.channelId, recent);
    const config = { ...this.defaults, ...options };
    const existing = this.pending.get(key);

    if (existing) {
      existing.messages.push(message);
      this.arm(existing);
      return Promise.resolve(null);
    }

    // Si el bot está generando una respuesta para esta misma persona y llega
    // otro mensaje, se cancela la generación: el nuevo grupo responderá con
    // todo el contexto en vez de enviar una respuesta ya obsoleta.
    const running = this.active.get(key);
    if (running && !running.signal.aborted) running.abort();

    return new Promise<Message[] | null>((resolve) => {
      const pending: Pending = {
        key,
        messages: [message],
        firstAt: now,
        options: config,
        resolve,
      };
      this.pending.set(key, pending);
      this.arm(pending);
    });
  }

  private arm(pending: Pending): void {
    if (pending.timer) clearTimeout(pending.timer);
    const elapsed = Date.now() - pending.firstAt;
    const remaining = pending.options.maxWaitMs - elapsed;
    if (remaining <= 0) {
      this.fire(pending);
      return;
    }
    const typing = this.isTypingNow(pending.key);
    const delay = Math.min(
      typing ? pending.options.typingGraceMs : pending.options.quietMs,
      remaining,
    );
    pending.timer = setTimeout(() => {
      if (this.isTypingNow(pending.key) && Date.now() - pending.firstAt < pending.options.maxWaitMs) {
        this.arm(pending);
        return;
      }
      this.fire(pending);
    }, Math.max(120, delay));
    pending.timer.unref?.();
  }

  private fire(pending: Pending): void {
    if (this.pending.get(pending.key) !== pending) return;
    this.pending.delete(pending.key);
    if (pending.timer) clearTimeout(pending.timer);
    pending.resolve(pending.messages);
  }

  /** Registra la generación en curso para poder cancelarla si llega otro mensaje. */
  activate(key: string, controller: AbortController): void {
    this.active.set(key, controller);
  }

  deactivate(key: string, controller: AbortController): void {
    if (this.active.get(key) === controller) this.active.delete(key);
  }

  /** Solo para pruebas: descarta grupos pendientes. */
  clear(): void {
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pending.clear();
    this.latest.clear();
    this.recentByChannel.clear();
  }
}
