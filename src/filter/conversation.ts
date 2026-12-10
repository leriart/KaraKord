import type { MessageRecord } from '../memory/store.js';

export interface ParticipationHistoryOptions {
  /** Etiqueta para los mensajes del bot; por defecto BOT. */
  botLabel?: string;
  /** Si se indica, antepone la antigüedad relativa de cada mensaje. */
  now?: number;
}

/** Convierte el historial almacenado a contexto acotado para decidir con IA. */
export function formatParticipationHistory(
  history: MessageRecord[],
  maxMessages = 12,
  options: ParticipationHistoryOptions = {},
): string {
  const botLabel = options.botLabel?.trim() || 'BOT';
  return history
    .slice(-maxMessages)
    .map((entry) => {
      const speaker = entry.role === 'assistant' ? botLabel : entry.role === 'user' ? 'USUARIO' : 'SISTEMA';
      const age = options.now === undefined ? '' : `[${formatAge(options.now - entry.createdAt)}] `;
      const replyMark = formatReplyMark(entry, history, botLabel);
      return `${age}${speaker} (${entry.authorName ?? entry.userId}${replyMark}): ${entry.content.slice(0, 600)}`;
    })
    .join('\n');
}

/**
 * Marca a quién responde una entrada, buscando el mensaje citado en el
 * historial completo (no solo en la ventana recortada). Sin referencia
 * resoluble no cambia la salida.
 */
function formatReplyMark(entry: MessageRecord, history: MessageRecord[], botLabel: string): string {
  if (!entry.replyToId) return '';
  const referenced = history.find((candidate) => candidate.id === entry.replyToId);
  if (!referenced) return '';
  const label =
    referenced.role === 'assistant' ? botLabel : referenced.authorName ?? referenced.userId;
  return ` → responde a ${label}`;
}

export interface ChannelActivitySummary {
  /** Edad del último mensaje del bot dentro de la ventana, si existe. */
  lastBotReplyAgeMs?: number;
  /** Respuestas del bot dentro de la ventana reciente. */
  recentBotReplies: number;
  /** Nivel de actividad reciente del canal. */
  channelActivity: 'quiet' | 'normal' | 'active';
}

export interface ChannelActivityOptions {
  now?: number;
  /** Ventana para contar respuestas y actividad (por defecto 15 min). */
  windowMs?: number;
}

/**
 * Resume la actividad reciente para alimentar al juez de participación sin
 * obligarlo a contar mensajes por su cuenta.
 */
export function summarizeChannelActivity(
  history: MessageRecord[],
  options: ChannelActivityOptions = {},
): ChannelActivitySummary {
  const now = options.now ?? Date.now();
  const windowMs = options.windowMs ?? 15 * 60_000;
  const recent = history.filter((entry) => {
    const age = now - entry.createdAt;
    return age >= 0 && age <= windowMs;
  });

  let lastBotReplyAgeMs: number | undefined;
  let recentBotReplies = 0;
  const participants = new Set<string>();
  for (const entry of recent) {
    if (entry.role === 'assistant') {
      recentBotReplies += 1;
      const age = now - entry.createdAt;
      if (lastBotReplyAgeMs === undefined || age < lastBotReplyAgeMs) lastBotReplyAgeMs = age;
    } else if (entry.role === 'user') {
      participants.add(entry.userId);
    }
  }

  const channelActivity: ChannelActivitySummary['channelActivity'] =
    recent.length >= 8 || (recent.length >= 4 && participants.size >= 3)
      ? 'active'
      : recent.length <= 1
        ? 'quiet'
        : 'normal';

  return { lastBotReplyAgeMs, recentBotReplies, channelActivity };
}

function formatAge(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 30_000) return 'ahora';
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `hace ${hours} h`;
}
