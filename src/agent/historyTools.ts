/**
 * Herramientas de historial: permiten comprobar qué se dijo antes de afirmar
 * algo del pasado (quién habló, cuántas veces, cuándo fue la última vez) y
 * revisar los mensajes propios para no repetirse.
 *
 * La lógica vive aquí; `service.ts` solo valida argumentos, resuelve el canal
 * (con sus reglas de privacidad) y delega.
 */
import type { MemoryStore } from '../memory/store.js';
import type { SocialMemory } from '../memory/social.js';
import { dayKey } from '../util/ids.js';
import { truncate } from '../util/text.js';

const DAY_MS = 86_400_000;

export interface HistoryRead {
  kind: 'read';
  value: Record<string, unknown>;
}

type HistoryMemory = Pick<
  MemoryStore,
  'searchChannelMessages' | 'recentMessages' | 'messageCountSince' | 'timezone' | 'getChannel' | 'lastMessageOfUser'
>;

type HistorySocial = Pick<SocialMemory, 'canRemember'>;

interface CommonInput {
  memory: HistoryMemory;
  social: HistorySocial;
  /** Servidor; en MD queda indefinido. */
  guildId?: string;
  /** Canal ya validado por el servicio. */
  channelId: string;
  /** Autor del evento (quien pide la herramienta). */
  requesterId?: string;
  /** Mensaje que disparó el turno; nunca debe encontrarse a sí mismo. */
  excludeMessageId?: string;
  now?: number;
}

export interface SearchHistoryInput extends CommonInput {
  query: string;
  /** Solo mensajes de esta persona. */
  userId?: string;
  /** true: solo mensajes del propio bot; false: solo de personas. */
  fromSelf?: boolean;
  days?: number;
  limit?: number;
  /** Busca en todos los servidores y MD visibles para el bot, no solo en el canal. */
  allScopes?: boolean;
  /** Quien pide es owner/admin: puede ver MD y otros servidores. */
  requesterIsAdmin?: boolean;
}

export interface CountMentionsInput extends CommonInput {
  query: string;
  /** Persona a contar; el servicio ya resuelve el autor por defecto. */
  userId: string;
  days?: number;
  /** Cuenta en cualquier servidor o MD. */
  allScopes?: boolean;
}

export interface LastInteractionInput extends CommonInput {
  /** Persona a consultar; el servicio ya resuelve el autor por defecto. */
  userId: string;
  /** Busca el último contacto en cualquier servidor o MD. */
  allScopes?: boolean;
}

export interface MyRecentMessagesInput extends CommonInput {
  limit?: number;
}

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.max(min, Math.min(max, number));
}

function iso(createdAt: number): string {
  return new Date(createdAt).toISOString();
}

function sameLocalDay(createdAt: number, now: number, timezone: string): boolean {
  return dayKey(new Date(createdAt), timezone) === dayKey(new Date(now), timezone);
}

function daysAgo(createdAt: number, now: number): number {
  return Math.max(0, Math.floor((now - createdAt) / DAY_MS));
}

/** Devuelve true si la persona consultada puede aparecer en la respuesta. */
function hasConsent(input: CommonInput, userId: string | undefined): boolean {
  if (!userId) return true;
  return input.social.canRemember(userId, input.guildId ?? '');
}

/**
 * Busca en el historial guardado del canal (o del canal que el servicio haya
 * autorizado) y devuelve coincidencias con fecha local y pista para el modelo.
 */
export function searchHistory(input: SearchHistoryInput): HistoryRead {
  const now = input.now ?? Date.now();
  const days = clamp(input.days, 1, 90, 30);
  const limit = clamp(input.limit, 1, 15, 8);
  const targetId = input.userId ?? input.requesterId;
  if (!hasConsent(input, targetId)) {
    return { kind: 'read', value: { consent: false, total: 0, matches: [] } };
  }

  const role = input.fromSelf === undefined ? undefined : input.fromSelf ? 'assistant' : 'user';
  const result = input.memory.searchChannelMessages({
    query: input.query,
    ...(input.allScopes ? {} : { channelId: input.channelId }),
    since: now - days * DAY_MS,
    limit: input.allScopes ? 60 : limit,
    ...(input.userId ? { userId: input.userId } : {}),
    ...(role ? { role } : {}),
    ...(input.excludeMessageId ? { excludeIds: [input.excludeMessageId] } : {}),
  });
  // Entre servidores y MD se respeta el consentimiento de cada ámbito y los
  // canales apagados.
  // Un miembro normal solo ve este canal, este servidor y lo que él mismo dijo
  // en otro sitio: los MD y los servidores ajenos son de otras personas.
  const visible = input.allScopes
    ? result.messages.filter((message) => {
        if (input.memory.getChannel(message.channelId)?.policy === 'off') return false;
        if (!input.social.canRemember(message.userId, message.guildId ?? '')) return false;
        if (input.requesterIsAdmin) return true;
        if (message.channelId === input.channelId) return true;
        if (!message.isDm && input.guildId && message.guildId === input.guildId) return true;
        return Boolean(input.requesterId) && message.userId === input.requesterId;
      })
    : result.messages;
  const found = visible.slice(0, limit);
  const total = input.allScopes ? visible.length : result.total;

  const timezone = input.memory.timezone;
  const matches = found.map((message) => ({
    id: message.id,
    author: message.authorName ?? message.userId,
    authorId: message.userId,
    fromSelf: message.role === 'assistant',
    where: message.isDm ? 'dm' : 'guild',
    text: truncate(message.content, 240),
    at: iso(message.createdAt),
    daysAgo: daysAgo(message.createdAt, now),
    sameDay: sameLocalDay(message.createdAt, now, timezone),
  }));

  const hasPrivate = matches.some((match) => match.where === 'dm');
  const hint =
    total === 0
      ? 'No hay registro de eso: no afirmes que ya pasó.'
      : `Hay ${total} coincidencia${total === 1 ? '' : 's'} en el registro guardado.` +
        (hasPrivate
          ? ' Las de MD son privadas: úsalas para entender, no las cites en un canal.'
          : '');

  return {
    kind: 'read',
    value: {
      total,
      matches,
      hint,
    },
  };
}

/**
 * Cuenta cuántas veces una persona dijo o preguntó algo parecido, separando lo
 * de hoy del total del periodo pedido.
 */
export function countMentions(input: CountMentionsInput): HistoryRead {
  const now = input.now ?? Date.now();
  const days = clamp(input.days, 1, 90, 7);
  if (!hasConsent(input, input.userId)) {
    return {
      kind: 'read',
      value: {
        consent: false,
        count: 0,
        today: 0,
        firstAt: null,
        lastAt: null,
        examples: [],
      },
    };
  }

  const result = input.memory.searchChannelMessages({
    query: input.query,
    ...(input.allScopes ? {} : { channelId: input.channelId }),
    userId: input.userId,
    role: 'user',
    since: now - days * DAY_MS,
    limit: 100,
    ...(input.excludeMessageId ? { excludeIds: [input.excludeMessageId] } : {}),
  });
  if (input.allScopes) {
    result.messages = result.messages.filter(
      (message) =>
        input.memory.getChannel(message.channelId)?.policy !== 'off' &&
        input.social.canRemember(message.userId, message.guildId ?? ''),
    );
    result.total = result.messages.length;
  }

  const timezone = input.memory.timezone;
  const today = result.messages.filter((message) =>
    sameLocalDay(message.createdAt, now, timezone),
  ).length;
  const times = result.messages.map((message) => message.createdAt);
  const examples = result.messages
    .slice(0, 3)
    .map((message) => truncate(message.content, 160));

  return {
    kind: 'read',
    value: {
      count: result.total,
      today,
      firstAt: times.length > 0 ? iso(Math.min(...times)) : null,
      lastAt: times.length > 0 ? iso(Math.max(...times)) : null,
      examples,
    },
  };
}

/**
 * Cuándo fue la última vez que el bot y una persona hablaron en este ámbito y
 * de qué. Excluye el mensaje actual para no contar el turno en curso.
 */
export function lastInteraction(input: LastInteractionInput): HistoryRead {
  const now = input.now ?? Date.now();
  if (!hasConsent(input, input.userId)) {
    return {
      kind: 'read',
      value: {
        consent: false,
        lastUserMessageAt: null,
        lastBotReplyAt: null,
        daysAgo: null,
        lastTopic: null,
        messagesLast7Days: 0,
      },
    };
  }

  // Entre ámbitos: el último mensaje de la persona en cualquier canal y lo que
  // el bot respondió allí.
  const anywhere = input.allScopes
    ? input.memory.lastMessageOfUser(input.userId, input.excludeMessageId)
    : null;
  const channelId = anywhere?.channelId ?? input.channelId;
  const recent = input.memory
    .recentMessages(channelId, 300)
    .filter((message) => message.id !== input.excludeMessageId);
  const lastUser =
    anywhere ??
    [...recent]
      .reverse()
      .find((message) => message.role === 'user' && message.userId === input.userId);
  const lastBot = [...recent]
    .reverse()
    .find((message) => message.role === 'assistant');
  const latest = [lastUser?.createdAt, lastBot?.createdAt]
    .filter((value): value is number => typeof value === 'number')
    .sort((a, b) => b - a)[0];

  return {
    kind: 'read',
    value: {
      lastUserMessageAt: lastUser ? iso(lastUser.createdAt) : null,
      lastBotReplyAt: lastBot ? iso(lastBot.createdAt) : null,
      daysAgo: typeof latest === 'number' ? daysAgo(latest, now) : null,
      lastTopic: lastUser ? truncate(lastUser.content, 200) : null,
      ...(input.allScopes && lastUser ? { where: lastUser.isDm ? 'dm' : 'guild' } : {}),
      messagesLast7Days: input.memory.messageCountSince(channelId, now - 7 * DAY_MS),
    },
  };
}

/** Lo último que dijo el propio bot en este canal, para no repetirse. */
export function myRecentMessages(input: MyRecentMessagesInput): HistoryRead {
  const limit = clamp(input.limit, 1, 15, 8);
  const recent = input.memory
    .recentMessages(input.channelId, 300)
    .filter((message) => message.id !== input.excludeMessageId);
  const messages = recent
    .filter((message) => message.role === 'assistant')
    .slice(-limit)
    .map((message) => ({
      id: message.id,
      text: truncate(message.content, 300),
      at: iso(message.createdAt),
      ...(message.replyToId ? { replyToId: message.replyToId } : {}),
    }));

  return { kind: 'read', value: { messages } };
}
