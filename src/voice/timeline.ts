/**
 * Línea de tiempo pura de una llamada de voz multi-hablante.
 *
 * Guarda los turnos transcritos, los mensajes privados y quién está hablando
 * en cada momento, y produce un panorama compacto para el prompt. No toca
 * red, disco ni Discord: el reloj se inyecta por constructor, así que todo se
 * puede probar de forma determinista.
 */

export interface VoiceTurnInput {
  /** Id del evento original; si falta se autogenera uno estable por instancia. */
  id?: string;
  speakerId: string;
  speakerName: string;
  text: string;
  startedAt: number;
  endedAt: number;
  /** Si el turno estaba dirigido explícitamente al bot. */
  addressed?: boolean;
  /** Clasificación del utterance (ver `humanity.ts`), por ejemplo "question". */
  kind?: string;
  /** Quién produjo el turno. Los turnos del bot no cuentan como actividad humana. */
  role?: 'human' | 'bot';
}

export interface VoiceTurn {
  id: string;
  speakerId: string;
  speakerName: string;
  text: string;
  startedAt: number;
  endedAt: number;
  addressed?: boolean;
  kind?: string;
  role: 'human' | 'bot';
}

export interface VoiceDirectMessageInput {
  messageId: string;
  userId: string;
  authorName?: string;
  content: string;
  at: number;
}

export interface VoiceDirectMessage {
  messageId: string;
  userId: string;
  authorName?: string;
  content: string;
  at: number;
}

export interface VoiceActiveSpeaker {
  userId: string;
  speakerName: string;
  /** Momento en que empezó a hablar (ms epoch). */
  since: number;
  /** Cuánto lleva hablando, en ms, al momento de consultar. */
  durationMs: number;
}

export interface VoiceTimelineOptions {
  maxTurns?: number;
  maxDirectMessages?: number;
  now?: () => number;
}

export interface VoicePanoramaOptions {
  /** Reloj a usar para las edades y la hora actual; por defecto el del timeline. */
  now?: number;
  /** Zona horaria IANA para las horas; si falta se usa la local del proceso. */
  timeZone?: string;
  /** Cuántos turnos incluir (por defecto 8). */
  maxTurns?: number;
  /** Cuántos MD incluir (por defecto 4). */
  maxDirectMessages?: number;
  /** Tope de caracteres del panorama completo (por defecto 1800). */
  maxChars?: number;
  /** Nombre visible del bot; por defecto `KaraKord`. */
  botName?: string;
}

const DEFAULT_MAX_TURNS = 80;
const DEFAULT_MAX_DIRECT_MESSAGES = 20;
const TURN_TEXT_LIMIT = 280;
const DIRECT_MESSAGE_CONTENT_LIMIT = 240;
const PANORAMA_MAX_CHARS = 1_800;
const PANORAMA_TURNS = 8;
const PANORAMA_DIRECT_MESSAGES = 4;

/**
 * Registro en memoria de la llamada. Los turnos se ordenan por `endedAt` y los
 * MD por `at`; ambos se recortan a los últimos N para no crecer sin límite.
 */
export class VoiceTimeline {
  private readonly maxTurns: number;
  private readonly maxDirectMessages: number;
  private readonly now: () => number;
  private turns: VoiceTurn[] = [];
  private directMessages: VoiceDirectMessage[] = [];
  private readonly speaking = new Map<string, { speakerName: string; since: number }>();
  private lastHumanActivityAt: number | null = null;
  private lastBotSpeech: { startedAt: number; endedAt: number } | null = null;
  private turnSeq = 0;

  constructor(options: VoiceTimelineOptions = {}) {
    this.maxTurns = normalizeLimit(options.maxTurns, DEFAULT_MAX_TURNS);
    this.maxDirectMessages = normalizeLimit(
      options.maxDirectMessages,
      DEFAULT_MAX_DIRECT_MESSAGES,
    );
    this.now = options.now ?? Date.now;
  }

  /**
   * Guarda un turno. Si el id ya existe se ignora el duplicado y se devuelve
   * el turno original; si no, se inserta ordenado por `endedAt` y se recorta
   * el texto a ~280 caracteres.
   */
  recordTurn(input: VoiceTurnInput): VoiceTurn {
    const id = input.id?.trim() ? input.id.trim() : this.nextTurnId();
    const existing = this.turns.find((turn) => turn.id === id);
    if (existing) return { ...existing };

    const turn: VoiceTurn = {
      id,
      speakerId: input.speakerId,
      speakerName: input.speakerName.trim() || input.speakerId,
      text: clampText(input.text, TURN_TEXT_LIMIT),
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      role: input.role === 'bot' ? 'bot' : 'human',
    };
    if (input.addressed !== undefined) turn.addressed = input.addressed;
    if (input.kind !== undefined) turn.kind = input.kind;

    this.turns.push(turn);
    this.turns.sort(compareTurns);
    if (this.turns.length > this.maxTurns) {
      this.turns = this.turns.slice(-this.maxTurns);
    }
    if (turn.role !== 'bot') this.noteHumanActivity(turn.endedAt);
    return { ...turn };
  }

  /**
   * Guarda un mensaje privado. Deduplica por `messageId`, ordena por `at` y
   * conserva solo los últimos `maxDirectMessages`.
   */
  recordDirectMessage(input: VoiceDirectMessageInput): VoiceDirectMessage {
    const messageId = input.messageId.trim();
    const existing = this.directMessages.find(
      (message) => message.messageId === messageId,
    );
    if (existing) return { ...existing };

    const message: VoiceDirectMessage = {
      messageId,
      userId: input.userId,
      content: clampText(input.content, DIRECT_MESSAGE_CONTENT_LIMIT),
      at: input.at,
    };
    const authorName = input.authorName?.trim();
    if (authorName) message.authorName = authorName;

    this.directMessages.push(message);
    this.directMessages.sort(compareDirectMessages);
    if (this.directMessages.length > this.maxDirectMessages) {
      this.directMessages = this.directMessages.slice(-this.maxDirectMessages);
    }
    return { ...message };
  }

  /**
   * Marca a una persona como hablando ahora. Si ya estaba marcada, conserva
   * el `since` original para que la duración no se reinicie con cada evento.
   */
  startSpeaking(userId: string, speakerName: string, at = this.now()): VoiceActiveSpeaker {
    const current = this.speaking.get(userId);
    const since = current?.since ?? at;
    const name = speakerName.trim() || current?.speakerName || userId;
    this.speaking.set(userId, { speakerName: name, since });
    return {
      userId,
      speakerName: name,
      since,
      durationMs: Math.max(0, at - since),
    };
  }

  /**
   * Marca que una persona dejó de hablar. Devuelve `false` si no estaba
   * marcada (por ejemplo, un evento `end` sin `start`).
   */
  stopSpeaking(userId: string, at = this.now()): boolean {
    if (!this.speaking.has(userId)) return false;
    this.speaking.delete(userId);
    this.noteHumanActivity(at);
    return true;
  }

  /** Personas que están hablando en `now`, ordenadas por inicio. */
  activeSpeakers(now = this.now()): VoiceActiveSpeaker[] {
    return [...this.speaking.entries()]
      .map(([userId, state]) => ({
        userId,
        speakerName: state.speakerName,
        since: state.since,
        durationMs: Math.max(0, now - state.since),
      }))
      .sort((a, b) => a.since - b.since || a.userId.localeCompare(b.userId));
  }

  /**
   * Silencio humano actual: 0 si alguien está hablando, ms desde el último
   * fin de turno o fin de habla, o `Infinity` si todavía no hubo actividad.
   */
  silenceMs(now = this.now()): number {
    if (this.speaking.size > 0) return 0;
    if (this.lastHumanActivityAt === null) return Number.POSITIVE_INFINITY;
    return Math.max(0, now - this.lastHumanActivityAt);
  }

  /** Ms desde que KaraKord terminó de hablar por última vez; `Infinity` si nunca. */
  botSilenceMs(now = this.now()): number {
    if (!this.lastBotSpeech) return Number.POSITIVE_INFINITY;
    return Math.max(0, now - this.lastBotSpeech.endedAt);
  }

  /**
   * Anota una intervención del bot. Si llega un evento viejo fuera de orden no
   * pisa el último fin de habla conocido.
   */
  noteBotSpeech(startedAt: number, endedAt: number): void {
    if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return;
    if (!this.lastBotSpeech || endedAt >= this.lastBotSpeech.endedAt) {
      this.lastBotSpeech = { startedAt, endedAt };
    }
  }

  /**
   * Últimos turnos en orden cronológico (del más viejo al más nuevo). Sin
   * límite explícito devuelve todo lo conservado en la instancia.
   */
  recentTurns(limit = this.maxTurns): VoiceTurn[] {
    if (!Number.isFinite(limit) || limit <= 0) return [];
    return this.turns.slice(-Math.floor(limit)).map((turn) => ({ ...turn }));
  }

  /**
   * Últimos MD, opcionalmente filtrados por usuario, en orden cronológico.
   * `userId` filtra por el id de quien escribió, no por el autor visible.
   */
  recentDirectMessages(limit = this.maxDirectMessages, userId?: string): VoiceDirectMessage[] {
    if (!Number.isFinite(limit) || limit <= 0) return [];
    const filtered =
      userId === undefined
        ? this.directMessages
        : this.directMessages.filter((message) => message.userId === userId);
    return filtered.slice(-Math.floor(limit)).map((message) => ({ ...message }));
  }

  /**
   * Panorama compacto en español para inyectar en el prompt. Solo describe lo
   * que está guardado: no inventa participantes, turnos ni mensajes.
   */
  describePanorama(options: VoicePanoramaOptions = {}): string {
    const now = options.now ?? this.now();
    const clock = makeClock(options.timeZone);
    const timeLabel =
      options.timeZone && options.timeZone.trim()
        ? `${clock(now)} (${options.timeZone})`
        : clock(now);
    const botName = options.botName?.trim() || 'KaraKord';
    const lines: string[] = [`Panorama de la llamada de voz — hora local ${timeLabel}:`];

    const speakers = this.activeSpeakers(now);
    if (speakers.length > 0) {
      lines.push(`Hablan ahora (${speakers.length}):`);
      for (const speaker of speakers) {
        lines.push(`- ${speaker.speakerName}: desde hace ${formatSeconds(speaker.durationMs)}`);
      }
    } else {
      lines.push('Nadie está hablando ahora.');
    }

    const silence = this.silenceMs(now);
    if (!Number.isFinite(silence)) {
      lines.push('Silencio actual: sin actividad humana registrada.');
    } else if (silence === 0 && speakers.length > 0) {
      lines.push('Silencio actual: 0s (hay alguien hablando).');
    } else {
      lines.push(`Silencio actual: ${formatSeconds(silence)}.`);
    }

    const botSilence = this.botSilenceMs(now);
    if (!Number.isFinite(botSilence)) {
      lines.push(`${botName} todavía no habló en esta llamada.`);
    } else {
      lines.push(`${botName} habló por última vez hace ${formatSeconds(botSilence)}.`);
    }

    const turns = this.recentTurns(options.maxTurns ?? PANORAMA_TURNS);
    lines.push('Últimos turnos:');
    if (turns.length === 0) {
      lines.push('Sin turnos registrados todavía.');
    } else {
      for (const turn of turns) {
        const age = formatSeconds(Math.max(0, now - turn.endedAt));
        lines.push(`[${clock(turn.endedAt)}] ${turn.speakerName}: ${turn.text} (hace ${age})`);
      }
    }

    const directMessages = this.recentDirectMessages(
      options.maxDirectMessages ?? PANORAMA_DIRECT_MESSAGES,
    );
    if (directMessages.length > 0) {
      lines.push('Mensajes privados recientes:');
      for (const message of directMessages) {
        const author = message.authorName?.trim() || message.userId;
        lines.push(
          `[${clock(message.at)}] ${author} te escribió por privado: "${quoteSafe(message.content)}"`,
        );
      }
    }

    return truncateBlock(lines.join('\n'), options.maxChars ?? PANORAMA_MAX_CHARS);
  }

  private noteHumanActivity(at: number): void {
    if (!Number.isFinite(at)) return;
    if (this.lastHumanActivityAt === null || at > this.lastHumanActivityAt) {
      this.lastHumanActivityAt = at;
    }
  }

  private nextTurnId(): string {
    let candidate: string;
    do {
      this.turnSeq += 1;
      candidate = `voice_turn_${this.turnSeq}`;
    } while (this.turns.some((turn) => turn.id === candidate));
    return candidate;
  }
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

function compareTurns(a: VoiceTurn, b: VoiceTurn): number {
  return a.endedAt - b.endedAt || a.startedAt - b.startedAt || a.id.localeCompare(b.id);
}

function compareDirectMessages(a: VoiceDirectMessage, b: VoiceDirectMessage): number {
  return a.at - b.at || a.messageId.localeCompare(b.messageId);
}

/** Colapsa espacios y corta a `limit` caracteres, con elipsis si hace falta. */
function clampText(text: string, limit: number): string {
  const clean = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (limit <= 0) return '';
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit - 1).trimEnd()}…`;
}

/** Recorta un bloque multilínea sin destruir sus saltos de línea. */
function truncateBlock(text: string, maxChars: number): string {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return '';
  const limit = Math.floor(maxChars);
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

function formatSeconds(ms: number): string {
  const seconds = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1_000)) : 0;
  return `${seconds}s`;
}

function quoteSafe(text: string): string {
  return text.replace(/"/g, "'");
}

/**
 * Formateador HH:MM:SS en la zona pedida. Si la zona no existe, cae a la
 * local del proceso en vez de romper la respuesta de voz.
 */
function makeClock(timeZone?: string): (at: number) => string {
  const build = (zone?: string): Intl.DateTimeFormat =>
    new Intl.DateTimeFormat('es-ES', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      ...(zone ? { timeZone: zone } : {}),
    });
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = build(timeZone?.trim() || undefined);
  } catch {
    formatter = build();
  }
  return (at: number): string => formatter.format(new Date(at));
}
