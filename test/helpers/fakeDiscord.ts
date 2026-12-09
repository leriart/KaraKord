import { ChannelType, type Message } from 'discord.js';

export interface SentMessage {
  id: string;
  content: string;
  options: Record<string, unknown>;
  reactions: string[];
  via: 'reply' | 'send' | 'thread';
  pin?: () => Promise<void>;
  unpin?: () => Promise<void>;
}

export interface FakeMessageOptions {
  id?: string;
  content?: string;
  authorId?: string;
  authorName?: string;
  channelId?: string;
  guildId?: string;
  isDM?: boolean;
  mentioned?: boolean;
  /** Otras personas mencionadas además del bot. */
  mentionedUsers?: Array<{ id: string; name: string }>;
  withThreads?: boolean;
  reference?: { messageId: string } | null;
  referenceAuthorId?: string;
}

export interface FakeDiscord {
  message: Message;
  client: {
    user: { id: string; username: string };
    guilds: { cache: Map<string, unknown> };
    users: unknown;
  };
  sent: SentMessage[];
  threadSent: SentMessage[];
  reactions: string[];
  deletes: string[];
  forwarded: Array<{ channelId: string; messageId: string }>;
  pins: string[];
  unpins: string[];
  invites: Array<{ code: string; url: string }>;
  threadCreated: number;
}

/**
 * Objeto minimo que satisface lo que usan los handlers reales. No simula la
 * red de Discord: solo captura envios, reacciones y borrados.
 */
export function createFakeMessage(options: FakeMessageOptions = {}): FakeDiscord {
  const bot = { id: '999999999999999999', username: 'KaraKord', bot: true };
  const client = {
    user: bot,
    guilds: { cache: new Map<string, unknown>() },
    users: {
      cache: new Map<string, unknown>(),
      fetch: async (id: string) => ({
        id,
        username: `user-${id}`,
        globalName: `User ${id}`,
        displayName: `User ${id}`,
        send: async () => ({ id: `dm-${id}`, channelId: `dm-${id}` }),
      }),
    },
  };
  const sent: SentMessage[] = [];
  const threadSent: SentMessage[] = [];
  const reactions: string[] = [];
  const deletes: string[] = [];
  const forwarded: Array<{ channelId: string; messageId: string }> = [];
  const pins: string[] = [];
  const unpins: string[] = [];
  const invites: Array<{ code: string; url: string }> = [];
  let threadCreated = 0;

  const makeSent = (prefix: string, payload: Record<string, unknown>): SentMessage => {
    const id = `${prefix}_${sent.length + threadSent.length + 1}`;
    return {
      id,
      content: typeof payload.content === 'string' ? payload.content : '',
      options: payload,
      reactions: [],
      via: prefix === 'reply' ? 'reply' : prefix === 'thread' ? 'thread' : 'send',
      pin: async () => {
        pins.push(id);
      },
      unpin: async () => {
        unpins.push(id);
      },
    };
  };

  const channel = {
    id: options.channelId ?? 'channel-1',
    name: 'general',
    type: ChannelType.GuildText,
    sendTyping: async () => undefined,
    send: async (payload: Record<string, unknown>) => {
      const message = makeSent('sent', payload);
      sent.push(message);
      return message;
    },
    createInvite: async () => {
      const invite = { code: 'fake-invite', url: 'https://discord.gg/fake-invite' };
      invites.push(invite);
      return invite;
    },
    ...(options.withThreads ? { threads: {} } : {}),
  };

  const thread = {
    id: 'thread-1',
    send: async (payload: Record<string, unknown>) => {
      const message = makeSent('thread', payload);
      threadSent.push(message);
      return message;
    },
  };

  const mentionedUsers = new Map<string, Record<string, unknown>>();
  if (options.mentioned) mentionedUsers.set(bot.id, bot);
  for (const mentionedUser of options.mentionedUsers ?? []) {
    mentionedUsers.set(mentionedUser.id, {
      id: mentionedUser.id,
      username: mentionedUser.name,
      globalName: mentionedUser.name,
      displayName: mentionedUser.name,
    });
  }
  const message = {
    id: options.id ?? 'message-1',
    content: options.content ?? 'hola KaraKord',
    channelId: options.channelId ?? channel.id,
    guildId: options.isDM ? null : (options.guildId ?? 'guild-1'),
    createdTimestamp: Date.now(),
    system: false,
    author: {
      id: options.authorId ?? 'user-1',
      username: options.authorName ?? 'alex',
      displayName: options.authorName ?? 'Alex',
      bot: false,
    },
    member: {
      id: options.authorId ?? 'user-1',
      user: { id: options.authorId ?? 'user-1', username: options.authorName ?? 'alex', bot: false },
    },
    channel,
    guild: options.isDM
      ? null
      : {
          id: options.guildId ?? 'guild-1',
          name: 'Test Guild',
          channels: { cache: new Map([[channel.id, channel]]) },
        },
    client,
    mentions: {
      users: mentionedUsers,
      members: {
        get: (id: string) => {
          const user = mentionedUsers.get(id);
          return user ? { id, displayName: user.displayName } : undefined;
        },
      },
      roles: new Map(),
      channels: { first: () => null },
      everyone: false,
    },
    attachments: new Map(),
    reference: options.reference ?? null,
    inGuild: () => !options.isDM,
    fetchReference: async () => {
      if (!options.reference) throw new Error('sin referencia');
      return {
        id: options.reference.messageId,
        author: { id: options.referenceAuthorId ?? bot.id },
      };
    },
    reply: async (payload: Record<string, unknown>) => {
      const sentMessage = makeSent('reply', payload);
      sent.push(sentMessage);
      return sentMessage;
    },
    delete: async () => {
      deletes.push(options.id ?? 'message-1');
    },
    react: async (emoji: string) => {
      reactions.push(emoji);
      return { emoji };
    },
    startThread: async () => {
      threadCreated += 1;
      return thread;
    },
    forward: async (channelId: string) => {
      forwarded.push({ channelId, messageId: options.id ?? 'message-1' });
      return { id: `forwarded_${forwarded.length}` };
    },
    pin: async () => {
      pins.push(options.id ?? 'message-1');
    },
    unpin: async () => {
      unpins.push(options.id ?? 'message-1');
    },
  };

  return {
    message: message as unknown as Message,
    client,
    sent,
    threadSent,
    reactions,
    deletes,
    forwarded,
    pins,
    unpins,
    invites,
    get threadCreated() {
      return threadCreated;
    },
  };
}
