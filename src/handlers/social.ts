/**
 * Sentidos sociales de Discord.
 *
 * Este modulo solo traduce eventos de discord.js a eventos normalizados y los
 * entrega a un `SocialEventSink` inyectado. No conoce el cerebro, la memoria ni
 * la base de datos, y no importa el cliente real. Si no hay sink (o el sink no
 * implementa un metodo), los handlers no fallan.
 */

import type {
  GuildMember,
  GuildScheduledEvent,
  Message,
  MessageReaction,
  PartialGuildMember,
  PartialGuildScheduledEvent,
  PartialMessage,
  PartialMessageReaction,
  PartialUser,
  Typing,
  User,
} from 'discord.js';
import { classifyEdit, type EditClassification } from '../human/perception.js';

// ---------------------------------------------------------------------------
// Eventos normalizados
// ---------------------------------------------------------------------------

export type ReactionChange = 'add' | 'remove';
export type ScheduledEventChange = 'create' | 'update' | 'delete';

export interface MessageEditedEvent {
  messageId: string;
  channelId?: string;
  guildId?: string;
  authorId?: string;
  authorName?: string;
  authorIsBot?: boolean;
  /** `undefined` cuando el mensaje antiguo era parcial y no tenia contenido. */
  oldContent?: string;
  newContent: string;
  oldContentAvailable: boolean;
  createdAt?: number;
  editedAt: number;
  wasPartial: boolean;
  addsQuestion: boolean;
  addsMention: boolean;
  mentionsBot: boolean;
  edit: EditClassification;
}

export interface MessageDeletedEvent {
  messageId: string;
  channelId?: string;
  guildId?: string;
  authorId?: string;
  authorName?: string;
  authorIsBot?: boolean;
  content?: string;
  createdAt?: number;
  deletedAt: number;
  wasPartial: boolean;
}

export interface ReactionEvent {
  action: ReactionChange;
  messageId: string;
  channelId?: string;
  guildId?: string;
  messageAuthorId?: string;
  messageAuthorName?: string;
  messageAuthorIsBot?: boolean;
  messageContent?: string;
  userId: string;
  username?: string;
  displayName?: string;
  userIsBot?: boolean;
  emoji: string;
  emojiName?: string;
  emojiId?: string;
  count?: number;
  me?: boolean;
  at: number;
  wasPartial: boolean;
}

export interface MemberJoinEvent {
  guildId: string;
  guildName?: string;
  userId: string;
  username?: string;
  displayName?: string;
  userIsBot?: boolean;
  joinedAt?: number;
  accountCreatedAt?: number;
  memberCount?: number;
  at: number;
  wasPartial: boolean;
}

export interface MemberLeaveEvent {
  guildId: string;
  guildName?: string;
  userId: string;
  username?: string;
  displayName?: string;
  userIsBot?: boolean;
  joinedAt?: number;
  memberCount?: number;
  leftAt: number;
  wasPartial: boolean;
}

export interface TypingEvent {
  userId: string;
  username?: string;
  displayName?: string;
  userIsBot?: boolean;
  channelId: string;
  guildId?: string;
  startedAt: number;
}

export interface ScheduledEventSnapshot {
  id: string;
  guildId?: string;
  name?: string;
  description?: string;
  status?: number | string;
  entityType?: number | string;
  scheduledStartAt?: number;
  scheduledEndAt?: number;
  channelId?: string;
  creatorId?: string;
  userCount?: number;
  createdAt?: number;
}

export interface ScheduledEventEvent extends ScheduledEventSnapshot {
  action: ScheduledEventChange;
  at: number;
  previous?: ScheduledEventSnapshot;
  changes: string[];
}

/**
 * Destino de los eventos normalizados. Todos los metodos son opcionales para
 * permitir sinks parciales en pruebas o integraciones graduales.
 */
export interface SocialEventSink {
  onMessageEdited?(event: MessageEditedEvent): void | Promise<void>;
  onMessageDeleted?(event: MessageDeletedEvent): void | Promise<void>;
  onReaction?(event: ReactionEvent): void | Promise<void>;
  onMemberJoin?(event: MemberJoinEvent): void | Promise<void>;
  onMemberLeave?(event: MemberLeaveEvent): void | Promise<void>;
  onTyping?(event: TypingEvent): void | Promise<void>;
  onScheduledEvent?(event: ScheduledEventEvent): void | Promise<void>;
}

// ---------------------------------------------------------------------------
// Dependencias y handlers
// ---------------------------------------------------------------------------

export interface SocialLogger {
  debug(fields: unknown, message?: string): void;
  warn(fields: unknown, message?: string): void;
}

export interface SocialMetrics {
  counter(
    name: string,
    labels?: Record<string, string | number | boolean | undefined>,
    value?: number,
  ): void;
}

export interface SocialHandlerDeps {
  sink?: SocialEventSink;
  logger?: SocialLogger;
  metrics?: SocialMetrics;
  now?: () => number;
  onError?: (error: unknown, context: { handler: string }) => void;
  botId?: string;
  botNames?: readonly string[];
}

export interface SocialHandlers {
  messageUpdate: (oldMessage: AnyMessage, newMessage: AnyMessage) => Promise<void>;
  messageDelete: (message: AnyMessage) => Promise<void>;
  messageReactionAdd: (
    reaction: AnyReaction,
    user: AnyUser,
    details?: unknown,
  ) => Promise<void>;
  messageReactionRemove: (
    reaction: AnyReaction,
    user: AnyUser,
    details?: unknown,
  ) => Promise<void>;
  guildMemberAdd: (member: AnyMember) => Promise<void>;
  guildMemberRemove: (member: AnyMember) => Promise<void>;
  typingStart: (typing: Typing) => Promise<void>;
  scheduledEventCreate: (event: AnyScheduledEvent) => Promise<void>;
  scheduledEventUpdate: (
    oldEvent: AnyScheduledEvent | null,
    newEvent: AnyScheduledEvent,
  ) => Promise<void>;
  scheduledEventDelete: (event: AnyScheduledEvent) => Promise<void>;
}

type AnyMessage = Message | PartialMessage;
type AnyReaction = MessageReaction | PartialMessageReaction;
type AnyMember = GuildMember | PartialGuildMember;
type AnyUser = User | PartialUser;
type AnyScheduledEvent = GuildScheduledEvent | PartialGuildScheduledEvent;

export type SocialHandlerName = keyof SocialHandlers;

// ---------------------------------------------------------------------------
// Lectura defensiva de objetos de Discord
// ---------------------------------------------------------------------------

interface UserLike {
  id?: string;
  username?: string;
  globalName?: string | null;
  displayName?: string | null;
  bot?: boolean;
  createdTimestamp?: number | null;
}

interface GuildLike {
  id?: string;
  name?: string;
  memberCount?: number;
}

interface MemberLike {
  id?: string;
  user?: UserLike | null;
  guild?: GuildLike | null;
  guildId?: string;
  displayName?: string | null;
  joinedTimestamp?: number | null;
  joinedAt?: Date | null;
  partial?: boolean;
}

interface MessageLike {
  id?: string;
  channelId?: string | null;
  guildId?: string | null;
  content?: string | null;
  createdTimestamp?: number | null;
  editedTimestamp?: number | null;
  system?: boolean;
  partial?: boolean;
  author?: UserLike | null;
  member?: { displayName?: string | null } | null;
  channel?: {
    id?: string;
    guildId?: string | null;
    guild?: GuildLike | null;
  } | null;
  guild?: GuildLike | null;
}

interface ReactionLike {
  partial?: boolean;
  emoji?: unknown;
  message?: MessageLike | null;
  count?: number;
  me?: boolean;
}

interface EmojiLike {
  name?: string | null;
  id?: string | null;
}

interface TypingLike {
  user?: UserLike | null;
  member?: { displayName?: string | null } | null;
  channel?: {
    id?: string;
    guildId?: string | null;
    guild?: GuildLike | null;
  } | null;
  guild?: GuildLike | null;
  startedTimestamp?: number | null;
}

interface ScheduledEventLike {
  id?: string;
  guildId?: string;
  name?: string | null;
  description?: string | null;
  status?: number | string | null;
  entityType?: number | string | null;
  scheduledStartTimestamp?: number | null;
  scheduledStartAt?: Date | null;
  scheduledEndTimestamp?: number | null;
  scheduledEndAt?: Date | null;
  channelId?: string | null;
  creatorId?: string | null;
  userCount?: number | null;
  createdTimestamp?: number | null;
}

interface MessageSnapshot {
  id?: string;
  channelId?: string;
  guildId?: string;
  content?: string;
  createdAt?: number;
  editedAt?: number;
  wasPartial: boolean;
  author?: {
    id?: string;
    name?: string;
    username?: string;
    isBot?: boolean;
  };
}

interface UserSnapshot {
  id?: string;
  username?: string;
  displayName?: string;
  isBot?: boolean;
}

interface MemberSnapshot {
  userId?: string;
  user: UserSnapshot;
  guildId?: string;
  guildName?: string;
  joinedAt?: number;
  accountCreatedAt?: number;
  memberCount?: number;
  wasPartial: boolean;
}

function safeId(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function cleanString(value: unknown, maxChars = 500): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function safeTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function dateTimestamp(value: unknown): number | undefined {
  if (value instanceof Date) return safeTimestamp(value.getTime());
  return safeTimestamp(value);
}

function safeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function numberOrString(value: unknown): number | string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return cleanString(value, 80);
}

function readUser(user: unknown, member?: { displayName?: string | null } | null): UserSnapshot {
  const source = user as UserLike | null | undefined;
  if (!source) return {};
  return {
    id: safeId(source.id),
    username: cleanString(source.username, 80),
    displayName:
      cleanString(member?.displayName, 80) ??
      cleanString(source.displayName, 80) ??
      cleanString(source.globalName, 80) ??
      cleanString(source.username, 80),
    isBot: typeof source.bot === 'boolean' ? source.bot : undefined,
  };
}

function readMessageSnapshot(value: unknown): MessageSnapshot {
  const source = value as MessageLike | null | undefined;
  if (!source) return { wasPartial: true };

  const content = typeof source.content === 'string' ? source.content : undefined;
  const author = source.author;
  const snapshot: MessageSnapshot = {
    id: safeId(source.id),
    channelId: safeId(source.channelId) ?? safeId(source.channel?.id),
    guildId:
      safeId(source.guildId) ??
      safeId(source.guild?.id) ??
      safeId(source.channel?.guildId) ??
      safeId(source.channel?.guild?.id),
    content,
    createdAt: safeTimestamp(source.createdTimestamp),
    editedAt: safeTimestamp(source.editedTimestamp),
    wasPartial: Boolean(source.partial) || content === undefined || !author,
  };

  if (author) {
    const user = readUser(author, source.member);
    snapshot.author = {
      id: user.id,
      name: user.displayName,
      username: user.username,
      isBot: user.isBot,
    };
  }

  return snapshot;
}

function readEmoji(value: unknown): { emoji: string; name?: string; id?: string } {
  if (typeof value === 'string') return { emoji: value };
  const source = value as EmojiLike | null | undefined;
  if (!source) return { emoji: '' };
  const name = cleanString(source.name, 80);
  const id = safeId(source.id);
  return { emoji: name ?? id ?? '', name, id };
}

function readMemberSnapshot(value: unknown): MemberSnapshot {
  const source = value as MemberLike | null | undefined;
  if (!source) return { user: {}, wasPartial: true };

  const user = readUser(source.user, source);
  const userId = safeId(source.id) ?? user.id;
  return {
    userId,
    user,
    guildId: safeId(source.guild?.id) ?? safeId(source.guildId),
    guildName: cleanString(source.guild?.name, 120),
    joinedAt: safeTimestamp(source.joinedTimestamp) ?? dateTimestamp(source.joinedAt),
    accountCreatedAt: safeTimestamp(source.user?.createdTimestamp),
    memberCount: safeNumber(source.guild?.memberCount),
    wasPartial: Boolean(source.partial) || !source.user,
  };
}

function readScheduledSnapshot(value: unknown): ScheduledEventSnapshot | null {
  const source = value as ScheduledEventLike | null | undefined;
  const id = safeId(source?.id);
  if (!source || !id) return null;

  return {
    id,
    guildId: safeId(source.guildId),
    name: cleanString(source.name, 120),
    description: cleanString(source.description, 500),
    status: numberOrString(source.status),
    entityType: numberOrString(source.entityType),
    scheduledStartAt:
      safeTimestamp(source.scheduledStartTimestamp) ?? dateTimestamp(source.scheduledStartAt),
    scheduledEndAt:
      safeTimestamp(source.scheduledEndTimestamp) ?? dateTimestamp(source.scheduledEndAt),
    channelId: safeId(source.channelId),
    creatorId: safeId(source.creatorId),
    userCount: safeNumber(source.userCount),
    createdAt: safeTimestamp(source.createdTimestamp),
  };
}

const SCHEDULED_EVENT_CHANGE_KEYS: Array<keyof ScheduledEventSnapshot> = [
  'name',
  'description',
  'status',
  'entityType',
  'scheduledStartAt',
  'scheduledEndAt',
  'channelId',
  'creatorId',
  'userCount',
];

function diffScheduledSnapshots(
  previous: ScheduledEventSnapshot | null,
  next: ScheduledEventSnapshot,
): string[] {
  if (!previous) return [];
  return SCHEDULED_EVENT_CHANGE_KEYS.filter((key) => previous[key] !== next[key]).map(String);
}

// ---------------------------------------------------------------------------
// Metricas, errores y despacho
// ---------------------------------------------------------------------------

function nowMs(deps: SocialHandlerDeps): number {
  try {
    const value = deps.now?.();
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  } catch {
    // El reloj inyectado nunca debe tumbar un handler.
  }
  return Date.now();
}

function recordEvent(
  deps: SocialHandlerDeps,
  event: string,
  guildId: string | undefined,
): void {
  try {
    deps.metrics?.counter('karakord_social_events_total', {
      event,
      guild: guildId ?? 'dm',
    });
  } catch {
    // Las metricas son opcionales.
  }
}

function reportError(deps: SocialHandlerDeps, handler: string, error: unknown): void {
  try {
    deps.metrics?.counter('karakord_social_handler_errors_total', { handler });
  } catch {
    // Las metricas son opcionales.
  }
  try {
    const warn = deps.logger?.warn;
    if (typeof warn === 'function') {
      warn.call(deps.logger, { err: error, handler }, 'Error en handler social');
    }
  } catch {
    // El logger es opcional.
  }
  try {
    deps.onError?.(error, { handler });
  } catch {
    // El callback de error no debe propagar.
  }
}

async function dispatch<T>(
  deps: SocialHandlerDeps,
  method: keyof SocialEventSink,
  event: T,
  handler: string,
): Promise<boolean> {
  const sink = deps.sink;
  if (!sink) return false;

  const callback = (sink as Record<string, unknown>)[method];
  if (typeof callback !== 'function') return false;

  try {
    await (callback as (payload: T) => void | Promise<void>).call(sink, event);
    return true;
  } catch (error) {
    reportError(deps, handler, error);
    return false;
  }
}

function debugSkip(deps: SocialHandlerDeps, handler: string, reason: string): void {
  try {
    const debug = deps.logger?.debug;
    if (typeof debug === 'function') {
      debug.call(deps.logger, { handler, reason }, 'Evento social ignorado');
    }
  } catch {
    // El logger es opcional.
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Crea handlers listos para `client.on(...)`. No tocan Discord: solo leen el
 * evento recibido y lo normalizan.
 */
export function createSocialHandlers(deps: SocialHandlerDeps = {}): SocialHandlers {
  async function messageUpdate(oldMessage: AnyMessage, newMessage: AnyMessage): Promise<void> {
    try {
      if (!deps.sink) return;

      const oldSnapshot = readMessageSnapshot(oldMessage);
      const newSnapshot = readMessageSnapshot(newMessage);
      const newContent = newSnapshot.content;
      if (newContent === undefined) {
        debugSkip(deps, 'messageUpdate', 'mensaje nuevo sin contenido');
        return;
      }

      const messageId = newSnapshot.id;
      if (!messageId) {
        debugSkip(deps, 'messageUpdate', 'mensaje sin id');
        return;
      }

      const oldContent = oldSnapshot.content;
      if (oldContent !== undefined && oldContent === newContent) {
        return;
      }

      const edition = classifyEdit(oldContent ?? '', newContent, {
        botId: deps.botId,
        botNames: deps.botNames,
      });
      const author = newSnapshot.author ?? oldSnapshot.author;
      const event: MessageEditedEvent = {
        messageId,
        channelId: newSnapshot.channelId ?? oldSnapshot.channelId,
        guildId: newSnapshot.guildId ?? oldSnapshot.guildId,
        authorId: author?.id,
        authorName: author?.name,
        authorIsBot: author?.isBot,
        oldContent,
        newContent,
        oldContentAvailable: oldContent !== undefined,
        createdAt: newSnapshot.createdAt ?? oldSnapshot.createdAt,
        editedAt: newSnapshot.editedAt ?? nowMs(deps),
        wasPartial: oldSnapshot.wasPartial || newSnapshot.wasPartial,
        addsQuestion: edition.addsQuestion,
        addsMention: edition.addsMention,
        mentionsBot: edition.mentionsBot,
        edit: edition,
      };

      if (await dispatch(deps, 'onMessageEdited', event, 'messageUpdate')) {
        recordEvent(deps, 'message_edited', event.guildId);
      }
    } catch (error) {
      reportError(deps, 'messageUpdate', error);
    }
  }

  async function messageDelete(message: AnyMessage): Promise<void> {
    try {
      if (!deps.sink) return;

      const snapshot = readMessageSnapshot(message);
      if (!snapshot.id) {
        debugSkip(deps, 'messageDelete', 'mensaje sin id');
        return;
      }

      const event: MessageDeletedEvent = {
        messageId: snapshot.id,
        channelId: snapshot.channelId,
        guildId: snapshot.guildId,
        authorId: snapshot.author?.id,
        authorName: snapshot.author?.name,
        authorIsBot: snapshot.author?.isBot,
        content: snapshot.content,
        createdAt: snapshot.createdAt,
        deletedAt: nowMs(deps),
        wasPartial: snapshot.wasPartial,
      };

      if (await dispatch(deps, 'onMessageDeleted', event, 'messageDelete')) {
        recordEvent(deps, 'message_deleted', event.guildId);
      }
    } catch (error) {
      reportError(deps, 'messageDelete', error);
    }
  }

  async function handleReaction(
    action: ReactionChange,
    reaction: AnyReaction,
    user: AnyUser,
  ): Promise<void> {
    const handler = action === 'add' ? 'messageReactionAdd' : 'messageReactionRemove';
    try {
      if (!deps.sink) return;

      const source = reaction as ReactionLike;
      const messageSnapshot = readMessageSnapshot(source.message);
      if (!messageSnapshot.id) {
        debugSkip(deps, handler, 'reaccion sin mensaje identificable');
        return;
      }

      const userSnapshot = readUser(user);
      if (!userSnapshot.id) {
        debugSkip(deps, handler, 'reaccion sin usuario identificable');
        return;
      }

      const emoji = readEmoji(source.emoji);
      const event: ReactionEvent = {
        action,
        messageId: messageSnapshot.id,
        channelId: messageSnapshot.channelId,
        guildId: messageSnapshot.guildId,
        messageAuthorId: messageSnapshot.author?.id,
        messageAuthorName: messageSnapshot.author?.name,
        messageAuthorIsBot: messageSnapshot.author?.isBot,
        messageContent: messageSnapshot.content,
        userId: userSnapshot.id,
        username: userSnapshot.username,
        displayName: userSnapshot.displayName,
        userIsBot: userSnapshot.isBot,
        emoji: emoji.emoji,
        emojiName: emoji.name,
        emojiId: emoji.id,
        count: safeNumber(source.count),
        me: typeof source.me === 'boolean' ? source.me : undefined,
        at: nowMs(deps),
        wasPartial: Boolean(source.partial) || messageSnapshot.wasPartial,
      };

      if (await dispatch(deps, 'onReaction', event, handler)) {
        recordEvent(deps, action === 'add' ? 'reaction_add' : 'reaction_remove', event.guildId);
      }
    } catch (error) {
      reportError(deps, handler, error);
    }
  }

  async function messageReactionAdd(
    reaction: AnyReaction,
    user: AnyUser,
    _details?: unknown,
  ): Promise<void> {
    await handleReaction('add', reaction, user);
  }

  async function messageReactionRemove(
    reaction: AnyReaction,
    user: AnyUser,
    _details?: unknown,
  ): Promise<void> {
    await handleReaction('remove', reaction, user);
  }

  async function guildMemberAdd(member: AnyMember): Promise<void> {
    try {
      if (!deps.sink) return;

      const snapshot = readMemberSnapshot(member);
      if (!snapshot.guildId || !snapshot.userId) {
        debugSkip(deps, 'guildMemberAdd', 'miembro sin guild o usuario');
        return;
      }

      const event: MemberJoinEvent = {
        guildId: snapshot.guildId,
        guildName: snapshot.guildName,
        userId: snapshot.userId,
        username: snapshot.user.username,
        displayName: snapshot.user.displayName,
        userIsBot: snapshot.user.isBot,
        joinedAt: snapshot.joinedAt,
        accountCreatedAt: snapshot.accountCreatedAt,
        memberCount: snapshot.memberCount,
        at: nowMs(deps),
        wasPartial: snapshot.wasPartial,
      };

      if (await dispatch(deps, 'onMemberJoin', event, 'guildMemberAdd')) {
        recordEvent(deps, 'member_join', event.guildId);
      }
    } catch (error) {
      reportError(deps, 'guildMemberAdd', error);
    }
  }

  async function guildMemberRemove(member: AnyMember): Promise<void> {
    try {
      if (!deps.sink) return;

      const snapshot = readMemberSnapshot(member);
      if (!snapshot.guildId || !snapshot.userId) {
        debugSkip(deps, 'guildMemberRemove', 'miembro sin guild o usuario');
        return;
      }

      const event: MemberLeaveEvent = {
        guildId: snapshot.guildId,
        guildName: snapshot.guildName,
        userId: snapshot.userId,
        username: snapshot.user.username,
        displayName: snapshot.user.displayName,
        userIsBot: snapshot.user.isBot,
        joinedAt: snapshot.joinedAt,
        memberCount: snapshot.memberCount,
        leftAt: nowMs(deps),
        wasPartial: snapshot.wasPartial,
      };

      if (await dispatch(deps, 'onMemberLeave', event, 'guildMemberRemove')) {
        recordEvent(deps, 'member_leave', event.guildId);
      }
    } catch (error) {
      reportError(deps, 'guildMemberRemove', error);
    }
  }

  async function typingStart(typing: Typing): Promise<void> {
    try {
      if (!deps.sink) return;

      const source = typing as TypingLike;
      const channelId = safeId(source.channel?.id);
      if (!channelId) {
        debugSkip(deps, 'typingStart', 'typing sin canal');
        return;
      }

      const userSnapshot = readUser(source.user, source.member);
      if (!userSnapshot.id) {
        debugSkip(deps, 'typingStart', 'typing sin usuario');
        return;
      }

      const event: TypingEvent = {
        userId: userSnapshot.id,
        username: userSnapshot.username,
        displayName: userSnapshot.displayName,
        userIsBot: userSnapshot.isBot,
        channelId,
        guildId:
          safeId(source.guild?.id) ??
          safeId(source.channel?.guildId) ??
          safeId(source.channel?.guild?.id),
        startedAt: safeTimestamp(source.startedTimestamp) ?? nowMs(deps),
      };

      if (await dispatch(deps, 'onTyping', event, 'typingStart')) {
        recordEvent(deps, 'typing_start', event.guildId);
      }
    } catch (error) {
      reportError(deps, 'typingStart', error);
    }
  }

  async function scheduledEventCreate(event: AnyScheduledEvent): Promise<void> {
    try {
      if (!deps.sink) return;

      const snapshot = readScheduledSnapshot(event);
      if (!snapshot) {
        debugSkip(deps, 'scheduledEventCreate', 'evento sin id');
        return;
      }

      const normalized: ScheduledEventEvent = {
        ...snapshot,
        action: 'create',
        at: nowMs(deps),
        changes: [],
      };

      if (await dispatch(deps, 'onScheduledEvent', normalized, 'scheduledEventCreate')) {
        recordEvent(deps, 'scheduled_event_create', normalized.guildId);
      }
    } catch (error) {
      reportError(deps, 'scheduledEventCreate', error);
    }
  }

  async function scheduledEventUpdate(
    oldEvent: AnyScheduledEvent | null,
    newEvent: AnyScheduledEvent,
  ): Promise<void> {
    try {
      if (!deps.sink) return;

      const previous = readScheduledSnapshot(oldEvent);
      const snapshot = readScheduledSnapshot(newEvent);
      if (!snapshot) {
        debugSkip(deps, 'scheduledEventUpdate', 'evento sin id');
        return;
      }

      const normalized: ScheduledEventEvent = {
        ...snapshot,
        action: 'update',
        at: nowMs(deps),
        ...(previous ? { previous } : {}),
        changes: diffScheduledSnapshots(previous, snapshot),
      };

      if (await dispatch(deps, 'onScheduledEvent', normalized, 'scheduledEventUpdate')) {
        recordEvent(deps, 'scheduled_event_update', normalized.guildId);
      }
    } catch (error) {
      reportError(deps, 'scheduledEventUpdate', error);
    }
  }

  async function scheduledEventDelete(event: AnyScheduledEvent): Promise<void> {
    try {
      if (!deps.sink) return;

      const snapshot = readScheduledSnapshot(event);
      if (!snapshot) {
        debugSkip(deps, 'scheduledEventDelete', 'evento sin id');
        return;
      }

      const normalized: ScheduledEventEvent = {
        ...snapshot,
        action: 'delete',
        at: nowMs(deps),
        changes: [],
      };

      if (await dispatch(deps, 'onScheduledEvent', normalized, 'scheduledEventDelete')) {
        recordEvent(deps, 'scheduled_event_delete', normalized.guildId);
      }
    } catch (error) {
      reportError(deps, 'scheduledEventDelete', error);
    }
  }

  return {
    messageUpdate,
    messageDelete,
    messageReactionAdd,
    messageReactionRemove,
    guildMemberAdd,
    guildMemberRemove,
    typingStart,
    scheduledEventCreate,
    scheduledEventUpdate,
    scheduledEventDelete,
  };
}
