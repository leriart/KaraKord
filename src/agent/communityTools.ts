/**
 * Herramientas que acercan al agente a lo que cualquier miembro del servidor
 * puede hacer: leer el canal, consultar un mensaje o un miembro, ver eventos,
 * corregir sus propios mensajes, revisar compromisos y apuntar recordatorios.
 *
 * La lógica vive aquí y el `switch` de `AgentService` solo resuelve permisos y
 * llama a estas funciones, para no seguir engordando `service.ts`.
 */
import type { MemoryStore } from '../memory/store.js';
import type { SocialMemory } from '../memory/social.js';
import { truncate } from '../util/text.js';

export interface CommunityRead {
  kind: 'read';
  value: Record<string, unknown>;
}

export interface CommunityWrite {
  kind: 'write';
  sent: boolean;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface AgentReminderPort {
  schedule(input: {
    channelId: string;
    userId: string;
    text: string;
    when: string;
    timezone: string;
    actor: string;
  }): { id: string; at: number; description: string };
}

// ---------------------------------------------------------------- tipos laxos

interface CommunityRoleLike {
  name?: string | null;
  position?: number;
}

interface CommunityMemberLike {
  id: string;
  displayName?: string | null;
  nickname?: string | null;
  joinedAt?: Date | number | string | null;
  user?: {
    id?: string;
    username?: string;
    globalName?: string | null;
    bot?: boolean;
    createdAt?: Date | number | string;
  };
  roles?: { cache?: Iterable<CommunityRoleLike> | { values(): Iterable<CommunityRoleLike> } };
  voice?: { channelId?: string | null };
}

interface CommunityChannelLike {
  id: string;
  name?: string | null;
  type?: number;
  isVoiceBased?: () => boolean;
  messages?: { fetch?: (...args: unknown[]) => Promise<unknown> };
}

interface CommunityScheduledEventLike {
  name?: string | null;
  description?: string | null;
  scheduledStartAt?: Date | number | string | null;
  scheduledEndAt?: Date | number | string | null;
  channelId?: string | null;
  channel?: { id?: string; name?: string | null } | null;
  entityMetadata?: { location?: string | null } | null;
  interestedCount?: number | null;
}

interface CommunityScheduledEventsLike {
  cache?: Iterable<CommunityScheduledEventLike> | { values(): Iterable<CommunityScheduledEventLike> };
  fetch?: (...args: unknown[]) => Promise<unknown>;
}

export interface CommunityGuildLike {
  id: string;
  name?: string;
  description?: string | null;
  memberCount?: number;
  channels?: {
    cache?: Iterable<CommunityChannelLike> | { values(): Iterable<CommunityChannelLike> };
  };
  members?: {
    cache?:
      | { get?(id: string): CommunityMemberLike | undefined; values?(): Iterable<CommunityMemberLike> }
      | Map<string, CommunityMemberLike>;
    fetch?: (...args: unknown[]) => Promise<unknown>;
  };
  roles?: { cache?: Iterable<CommunityRoleLike> | { values(): Iterable<CommunityRoleLike> } };
  scheduledEvents?: CommunityScheduledEventsLike;
}

interface CommunityMessageLike {
  id: string;
  content?: string | null;
  createdAt?: Date | number | string;
  author?: {
    id?: string;
    username?: string;
    globalName?: string | null;
    bot?: boolean;
  };
  member?: { displayName?: string | null; nickname?: string | null } | null;
  attachments?:
    | Iterable<{ name?: string | null; contentType?: string | null }>
    | { values(): Iterable<{ name?: string | null; contentType?: string | null }> };
  reference?: { messageId?: string | null } | null;
  fetchReference?: () => Promise<CommunityMessageLike | null>;
  edit?: (options: Record<string, unknown>) => Promise<unknown>;
  delete?: () => Promise<unknown>;
}

export interface CommunityTextChannelLike {
  id: string;
  messages?: { fetch?: (...args: unknown[]) => Promise<unknown> };
}

// ------------------------------------------------------------------ utilería

function toArray<T>(source: Iterable<T> | { values(): Iterable<T> } | undefined | null): T[] {
  if (!source) return [];
  if (typeof (source as { values?: unknown }).values === 'function') {
    return [...(source as { values(): Iterable<T> }).values()];
  }
  return [...(source as Iterable<T>)];
}

function isoAt(value: unknown): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string' && value.trim()) return value;
  return undefined;
}

function messageDate(message: CommunityMessageLike): string | undefined {
  return isoAt(message.createdAt);
}

function messageTime(message: CommunityMessageLike): number {
  const iso = messageDate(message);
  const parsed = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function authorName(message: CommunityMessageLike): string {
  return (
    message.member?.displayName ??
    message.author?.globalName ??
    message.author?.username ??
    'desconocido'
  );
}

function messageSummary(message: CommunityMessageLike): Record<string, unknown> {
  const replyToId = message.reference?.messageId ?? undefined;
  return {
    id: message.id,
    author: authorName(message),
    authorId: message.author?.id ?? null,
    text: truncate(message.content ?? '', 300),
    at: messageDate(message) ?? null,
    ...(replyToId ? { replyToId } : {}),
  };
}

function toMessageArray(value: unknown): CommunityMessageLike[] {
  if (!value) return [];
  if (Array.isArray(value)) return value as CommunityMessageLike[];
  const record = value as Record<string, unknown>;
  // Un mensaje concreto (fetch por id) no es una colección.
  if (typeof record.id === 'string' && 'author' in record) {
    return [record as unknown as CommunityMessageLike];
  }
  return toArray<CommunityMessageLike>(
    value as Iterable<CommunityMessageLike> | { values(): Iterable<CommunityMessageLike> },
  );
}

function messageList(value: unknown): CommunityMessageLike[] {
  return toMessageArray(value).sort((a, b) => messageTime(a) - messageTime(b));
}

async function fetchMessage(
  channel: CommunityTextChannelLike,
  messageId: string,
): Promise<CommunityMessageLike | null> {
  const fetch = channel.messages?.fetch;
  if (typeof fetch !== 'function') return null;
  try {
    const result = await fetch.call(channel.messages, messageId);
    const record = result as CommunityMessageLike | null;
    return record && typeof record.id === 'string' ? record : null;
  } catch {
    return null;
  }
}

function findChannel(
  guild: CommunityGuildLike | undefined,
  channelId: string,
): CommunityChannelLike | undefined {
  if (!guild) return undefined;
  return toArray(guild.channels?.cache).find((channel) => channel.id === channelId);
}

function memberName(member: CommunityMemberLike): string {
  return (
    member.displayName ??
    member.nickname ??
    member.user?.globalName ??
    member.user?.username ??
    member.id
  );
}

function memberInfo(
  member: CommunityMemberLike,
  guild?: CommunityGuildLike,
): Record<string, unknown> {
  const roles = toArray(member.roles?.cache)
    .map((role) => role.name)
    .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
    .slice(0, 15);
  const voiceChannelId = member.voice?.channelId ?? null;
  const voiceChannel = voiceChannelId ? findChannel(guild, voiceChannelId) : undefined;
  return {
    id: member.id,
    username: member.user?.username ?? null,
    displayName: memberName(member),
    nickname: member.nickname ?? null,
    roles,
    joinedAt: isoAt(member.joinedAt) ?? null,
    accountCreatedAt: isoAt(member.user?.createdAt) ?? null,
    bot: member.user?.bot === true,
    voiceChannelId,
    voiceChannel: voiceChannel?.name ?? null,
  };
}

function eventsFrom(guild: CommunityGuildLike, fetchIfEmpty: boolean): Promise<CommunityScheduledEventLike[]> {
  const cached = toArray<CommunityScheduledEventLike>(guild.scheduledEvents?.cache);
  if (cached.length > 0 || !fetchIfEmpty) return Promise.resolve(cached);
  const fetch = guild.scheduledEvents?.fetch;
  if (typeof fetch !== 'function') return Promise.resolve(cached);
  return fetch
    .call(guild.scheduledEvents)
    .then((value) => toArray<CommunityScheduledEventLike>(value as never))
    .catch(() => cached);
}

function eventInfo(event: CommunityScheduledEventLike): Record<string, unknown> {
  return {
    name: event.name ?? null,
    description: event.description ? truncate(event.description, 200) : null,
    start: isoAt(event.scheduledStartAt) ?? null,
    end: isoAt(event.scheduledEndAt) ?? null,
    channel: event.channel?.name ?? event.channelId ?? null,
    location: event.entityMetadata?.location ?? null,
    interested: typeof event.interestedCount === 'number' ? event.interestedCount : null,
  };
}

function sortEvents(events: CommunityScheduledEventLike[]): CommunityScheduledEventLike[] {
  return [...events].sort((a, b) => {
    const left = Date.parse(isoAt(a.scheduledStartAt) ?? '');
    const right = Date.parse(isoAt(b.scheduledStartAt) ?? '');
    return (Number.isFinite(left) ? left : Infinity) - (Number.isFinite(right) ? right : Infinity);
  });
}

// --------------------------------------------------------------- herramientas

/** Últimos mensajes del canal, con autor, texto corto, id y fecha. */
export async function readChannelMessages(input: {
  channel: CommunityTextChannelLike;
  memory: Pick<MemoryStore, 'recentMessages'>;
  limit: number;
}): Promise<Record<string, unknown>> {
  const limit = Math.max(1, Math.min(30, Math.trunc(input.limit) || 20));
  const fetch = input.channel.messages?.fetch;
  if (typeof fetch === 'function') {
    try {
      const result = await fetch.call(input.channel.messages, { limit });
      return {
        channelId: input.channel.id,
        source: 'discord',
        messages: messageList(result).map(messageSummary),
      };
    } catch {
      // Sin acceso a Discord se usa la copia local.
    }
  }
  const recent = input.memory.recentMessages(input.channel.id, limit);
  return {
    channelId: input.channel.id,
    source: 'memory',
    messages: recent.map((entry) => ({
      id: entry.id,
      author: entry.authorName ?? entry.userId,
      authorId: entry.userId,
      text: truncate(entry.content, 300),
      at: new Date(entry.createdAt).toISOString(),
      ...(entry.replyToId ? { replyToId: entry.replyToId } : {}),
    })),
  };
}

/** Un mensaje concreto con adjuntos, autor y mensaje citado. */
export async function getMessageDetail(input: {
  channel: CommunityTextChannelLike;
  memory: Pick<MemoryStore, 'recentMessages'>;
  messageId: string;
}): Promise<CommunityRead> {
  const message = await fetchMessage(input.channel, input.messageId);
  if (!message) {
    const remembered = input.memory
      .recentMessages(input.channel.id, 50)
      .find((entry) => entry.id === input.messageId);
    if (!remembered) return { kind: 'read', value: { error: 'mensaje no encontrado' } };
    return {
      kind: 'read',
      value: {
        source: 'memory',
        message: {
          id: remembered.id,
          author: remembered.authorName ?? remembered.userId,
          authorId: remembered.userId,
          text: truncate(remembered.content, 1_000),
          at: new Date(remembered.createdAt).toISOString(),
          attachments: [],
          replyTo: null,
        },
      },
    };
  }

  const attachments = toArray(message.attachments)
    .slice(0, 10)
    .map((attachment) => ({
      name: attachment.name ?? null,
      type: attachment.contentType ?? null,
    }));

  let replyTo: Record<string, unknown> | null = null;
  const referenceId = message.reference?.messageId;
  if (referenceId) {
    replyTo = { messageId: referenceId };
    if (typeof message.fetchReference === 'function') {
      const referenced = await message.fetchReference().catch(() => null);
      if (referenced) {
        replyTo = {
          messageId: referenced.id ?? referenceId,
          author: authorName(referenced),
          authorId: referenced.author?.id ?? null,
          text: truncate(referenced.content ?? '', 300),
        };
      }
    }
  }

  return {
    kind: 'read',
    value: {
      source: 'discord',
      message: {
        id: message.id,
        author: authorName(message),
        authorId: message.author?.id ?? null,
        text: truncate(message.content ?? '', 1_000),
        at: messageDate(message) ?? null,
        attachments,
        replyTo,
      },
    },
  };
}

/** Datos públicos de un miembro: nombre, roles, antigüedad y voz. */
export async function whoIsMember(input: {
  guild: CommunityGuildLike;
  userId?: string;
  query?: string;
  limit?: number;
}): Promise<CommunityRead> {
  const limit = Math.max(1, Math.min(5, Math.trunc(input.limit ?? 5) || 5));
  const cache = input.guild.members?.cache;
  const fetch = input.guild.members?.fetch;
  const found = new Map<string, CommunityMemberLike>();

  const cacheAll = (): CommunityMemberLike[] => {
    if (!cache) return [];
    if (typeof (cache as { values?: unknown }).values === 'function') {
      return [...(cache as { values(): Iterable<CommunityMemberLike> }).values()];
    }
    return [...(cache as Iterable<CommunityMemberLike>)];
  };
  const cacheGet = (id: string): CommunityMemberLike | undefined => {
    if (!cache) return undefined;
    const get = (cache as { get?: (key: string) => CommunityMemberLike | undefined }).get;
    if (typeof get === 'function') return get.call(cache, id);
    return cacheAll().find((member) => member.id === id);
  };

  if (input.userId) {
    const cached = cacheGet(input.userId);
    if (cached) found.set(cached.id, cached);
    if (!cached && typeof fetch === 'function') {
      try {
        const member = (await fetch.call(input.guild.members, input.userId)) as
          | CommunityMemberLike
          | null;
        if (member && typeof member.id === 'string') found.set(member.id, member);
      } catch {
        // Sin permiso o miembro inexistente.
      }
    }
  } else if (input.query) {
    const needle = input.query.toLowerCase();
    for (const member of cacheAll()) {
      const names = [
        member.user?.username,
        member.displayName,
        member.nickname,
        member.user?.globalName,
      ]
        .filter((name): name is string => typeof name === 'string')
        .map((name) => name.toLowerCase());
      if (names.some((name) => name.includes(needle))) found.set(member.id, member);
      if (found.size >= limit) break;
    }
    if (typeof fetch === 'function') {
      try {
        const result = await fetch.call(input.guild.members, {
          query: truncate(input.query, 100),
          limit,
        });
        for (const member of toArray<CommunityMemberLike>(result as never)) {
          if (member && typeof member.id === 'string') found.set(member.id, member);
        }
      } catch {
        // La caché puede ser suficiente.
      }
    }
  } else {
    return { kind: 'read', value: { error: 'falta userId o query' } };
  }

  const members = [...found.values()].slice(0, limit).map((member) => memberInfo(member, input.guild));
  return {
    kind: 'read',
    value: {
      members,
      ...(members.length === 0
        ? { hint: 'No encontré a esa persona en este servidor; revisa el nombre o el ID.' }
        : {}),
    },
  };
}

/** Resumen del servidor actual: nombre, tamaño, canales, roles y eventos. */
export async function serverInfo(input: {
  guild: CommunityGuildLike;
  eventLimit?: number;
}): Promise<CommunityRead> {
  const { guild } = input;
  const channels = toArray(guild.channels?.cache);
  const isVoice = (channel: CommunityChannelLike): boolean =>
    typeof channel.isVoiceBased === 'function'
      ? channel.isVoiceBased()
      : channel.type === 2 || channel.type === 13;
  const textChannels = channels.filter(
    (channel) => !isVoice(channel) && (channel.type === 0 || channel.type === 5 || channel.type === 15),
  ).length;
  const voiceChannels = channels.filter(isVoice).length;
  const roles = toArray(guild.roles?.cache)
    .slice()
    .sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
    .map((role) => role.name)
    .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
    .slice(0, 15);
  const cacheSize = (value: unknown): number | undefined => {
    if (!value) return undefined;
    const size = (value as { size?: unknown }).size;
    if (typeof size === 'number') return size;
    if (typeof (value as { values?: unknown }).values === 'function') {
      return [...(value as { values(): Iterable<unknown> }).values()].length;
    }
    return undefined;
  };
  const events = sortEvents(await eventsFrom(guild, false))
    .slice(0, Math.max(1, Math.min(10, input.eventLimit ?? 5)))
    .map(eventInfo);

  return {
    kind: 'read',
    value: {
      id: guild.id,
      name: guild.name ?? null,
      description: guild.description ?? null,
      memberCount: guild.memberCount ?? cacheSize(guild.members?.cache) ?? null,
      textChannels,
      voiceChannels,
      roles,
      events,
    },
  };
}

/** Eventos programados del servidor con hora, lugar e interesados. */
export async function listScheduledEvents(input: {
  guild: CommunityGuildLike;
  limit?: number;
}): Promise<CommunityRead> {
  const events = sortEvents(await eventsFrom(input.guild, true))
    .slice(0, Math.max(1, Math.min(20, input.limit ?? 10)))
    .map(eventInfo);
  return {
    kind: 'read',
    value: {
      events,
      ...(events.length === 0 ? { hint: 'Este servidor no tiene eventos programados.' } : {}),
    },
  };
}

/** Edita un mensaje propio del bot y actualiza la copia en memoria. */
export async function editOwnMessage(input: {
  channel: CommunityTextChannelLike;
  memory: Pick<MemoryStore, 'updateMessageContent'>;
  messageId: string;
  text: string;
  botUserId?: string;
}): Promise<CommunityWrite> {
  if (!input.botUserId) {
    return { kind: 'write', sent: false, ok: false, error: 'no sé cuál es mi propio usuario' };
  }
  const message = await fetchMessage(input.channel, input.messageId);
  if (!message) {
    return { kind: 'write', sent: false, ok: false, error: 'mensaje no encontrado' };
  }
  if (message.author?.id !== input.botUserId) {
    return { kind: 'write', sent: false, ok: false, error: 'solo puedo editar mensajes míos' };
  }
  if (typeof message.edit !== 'function') {
    return { kind: 'write', sent: false, ok: false, error: 'este mensaje no se puede editar' };
  }
  try {
    await message.edit({ content: input.text, allowedMentions: { parse: [] } });
    input.memory.updateMessageContent(input.messageId, input.text);
    return {
      kind: 'write',
      sent: false,
      ok: true,
      result: { messageId: input.messageId, edited: true },
    };
  } catch (error) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: error instanceof Error ? error.message : 'no se pudo editar el mensaje',
    };
  }
}

/** Borra un mensaje propio del bot y limpia la copia en memoria. */
export async function deleteOwnMessage(input: {
  channel: CommunityTextChannelLike;
  memory: Pick<MemoryStore, 'deleteMessage'>;
  messageId: string;
  botUserId?: string;
}): Promise<CommunityWrite> {
  if (!input.botUserId) {
    return { kind: 'write', sent: false, ok: false, error: 'no sé cuál es mi propio usuario' };
  }
  const message = await fetchMessage(input.channel, input.messageId);
  if (!message) {
    return { kind: 'write', sent: false, ok: false, error: 'mensaje no encontrado' };
  }
  if (message.author?.id !== input.botUserId) {
    return { kind: 'write', sent: false, ok: false, error: 'solo puedo borrar mensajes míos' };
  }
  if (typeof message.delete !== 'function') {
    return { kind: 'write', sent: false, ok: false, error: 'este mensaje no se puede borrar' };
  }
  try {
    await message.delete();
    input.memory.deleteMessage(input.messageId);
    return {
      kind: 'write',
      sent: false,
      ok: true,
      result: { messageId: input.messageId, deleted: true },
    };
  } catch (error) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: error instanceof Error ? error.message : 'no se pudo borrar el mensaje',
    };
  }
}

/** Compromisos abiertos de una persona, solo con consentimiento de memoria. */
export function listOpenCommitments(input: {
  social: SocialMemory;
  userId: string;
  guildId: string;
  limit?: number;
}): CommunityRead {
  if (!input.social.canRemember(input.userId, input.guildId)) {
    return {
      kind: 'read',
      value: { consent: false, commitments: [], error: 'sin consentimiento de memoria' },
    };
  }
  const commitments = input.social
    .listOpenCommitments({
      userId: input.userId,
      guildId: input.guildId,
      limit: Math.max(1, Math.min(20, input.limit ?? 10)),
    })
    .map((commitment) => ({
      id: commitment.id,
      description: truncate(commitment.description, 240),
      kind: commitment.kind,
      dueAt: commitment.dueAt ? new Date(commitment.dueAt).toISOString() : null,
      followUpAt: commitment.followUpAt
        ? new Date(commitment.followUpAt).toISOString()
        : null,
      channelId: commitment.channelId ?? null,
    }));
  return { kind: 'read', value: { consent: true, commitments } };
}

/** Marca un compromiso como cumplido. */
export function completeCommitment(input: {
  social: SocialMemory;
  commitmentId: string;
}): CommunityWrite {
  try {
    const done = input.social.completeCommitment(input.commitmentId);
    return done
      ? {
          kind: 'write',
          sent: false,
          ok: true,
          result: { commitmentId: input.commitmentId, completed: true },
        }
      : {
          kind: 'write',
          sent: false,
          ok: false,
          error: 'compromiso no encontrado o ya cerrado',
        };
  } catch (error) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: error instanceof Error ? error.message : 'no se pudo completar el compromiso',
    };
  }
}

/** Apunta un recordatorio para el autor en el canal actual. */
export function setReminder(input: {
  reminders?: AgentReminderPort;
  text: string;
  when: string;
  channelId?: string;
  userId?: string;
  timezone: string;
  actor: string;
}): CommunityWrite {
  if (!input.reminders) {
    return { kind: 'write', sent: false, ok: false, error: 'recordatorios no disponibles' };
  }
  if (!input.text) {
    return { kind: 'write', sent: false, ok: false, error: 'falta text' };
  }
  if (!input.when) {
    return { kind: 'write', sent: false, ok: false, error: 'falta when' };
  }
  if (!input.channelId || !input.userId) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: 'necesito el canal y la persona para el recordatorio',
    };
  }
  try {
    const reminder = input.reminders.schedule({
      channelId: input.channelId,
      userId: input.userId,
      text: truncate(input.text, 500),
      when: input.when,
      timezone: input.timezone,
      actor: input.actor,
    });
    return {
      kind: 'write',
      sent: false,
      ok: true,
      result: {
        id: reminder.id,
        at: new Date(reminder.at).toISOString(),
        description: truncate(reminder.description, 300),
      },
    };
  } catch (error) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: error instanceof Error ? error.message : 'no se pudo crear el recordatorio',
    };
  }
}
