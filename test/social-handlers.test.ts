import { describe, expect, it, vi } from 'vitest';
import type { GuildMember, GuildScheduledEvent, Message, MessageReaction, Typing, User } from 'discord.js';
import {
  createSocialHandlers,
  type MemberJoinEvent,
  type MemberLeaveEvent,
  type MessageDeletedEvent,
  type MessageEditedEvent,
  type ReactionEvent,
  type ScheduledEventEvent,
  type TypingEvent,
} from '../src/handlers/social.js';

const NOW = Date.UTC(2026, 11, 4, 10, 30, 0);
const BOT_ID = 'bot-1';

interface RecordedEvents {
  edited: MessageEditedEvent[];
  deleted: MessageDeletedEvent[];
  reactions: ReactionEvent[];
  joins: MemberJoinEvent[];
  leaves: MemberLeaveEvent[];
  typings: TypingEvent[];
  scheduled: ScheduledEventEvent[];
}

function createSink(): { recorded: RecordedEvents; sink: object } {
  const recorded: RecordedEvents = {
    edited: [],
    deleted: [],
    reactions: [],
    joins: [],
    leaves: [],
    typings: [],
    scheduled: [],
  };

  return {
    recorded,
    sink: {
      onMessageEdited: (event: MessageEditedEvent) => recorded.edited.push(event),
      onMessageDeleted: (event: MessageDeletedEvent) => recorded.deleted.push(event),
      onReaction: (event: ReactionEvent) => recorded.reactions.push(event),
      onMemberJoin: (event: MemberJoinEvent) => recorded.joins.push(event),
      onMemberLeave: (event: MemberLeaveEvent) => recorded.leaves.push(event),
      onTyping: (event: TypingEvent) => recorded.typings.push(event),
      onScheduledEvent: (event: ScheduledEventEvent) => recorded.scheduled.push(event),
    },
  };
}

function fakeMessage(overrides: Record<string, unknown> = {}): Message {
  return {
    id: 'm1',
    channelId: 'c1',
    guildId: 'g1',
    content: 'hola',
    createdTimestamp: NOW - 60_000,
    editedTimestamp: NOW,
    system: false,
    partial: false,
    author: {
      id: 'u1',
      username: 'alex',
      globalName: 'Alex',
      displayName: 'Alex',
      bot: false,
    },
    member: { displayName: 'Alex' },
    channel: { id: 'c1' },
    guild: { id: 'g1', name: 'Guild de prueba' },
    ...overrides,
  } as unknown as Message;
}

function fakeUser(overrides: Record<string, unknown> = {}): User {
  return {
    id: 'u2',
    username: 'marta',
    globalName: 'Marta',
    displayName: 'Marta',
    bot: false,
    ...overrides,
  } as unknown as User;
}

function fakeReaction(
  message: Message,
  overrides: Record<string, unknown> = {},
): MessageReaction {
  return {
    partial: false,
    emoji: { name: '🔥', id: null },
    message,
    count: 1,
    me: false,
    ...overrides,
  } as unknown as MessageReaction;
}

function fakeMember(overrides: Record<string, unknown> = {}): GuildMember {
  return {
    id: 'u3',
    partial: false,
    displayName: 'Nuevo',
    joinedTimestamp: NOW - 1_000,
    user: {
      id: 'u3',
      username: 'nuevo',
      globalName: 'Nuevo',
      displayName: 'Nuevo',
      bot: false,
      createdTimestamp: NOW - 24 * 60 * 60_000,
    },
    guild: { id: 'g1', name: 'Guild de prueba', memberCount: 42 },
    ...overrides,
  } as unknown as GuildMember;
}

function fakeTyping(overrides: Record<string, unknown> = {}): Typing {
  return {
    user: fakeUser(),
    member: { displayName: 'Marta' },
    channel: { id: 'c1' },
    guild: { id: 'g1', name: 'Guild de prueba' },
    startedTimestamp: NOW - 500,
    ...overrides,
  } as unknown as Typing;
}

function fakeScheduled(overrides: Record<string, unknown> = {}): GuildScheduledEvent {
  return {
    id: 'se1',
    guildId: 'g1',
    name: 'Noche de juegos',
    description: 'Trae snacks',
    status: 1,
    entityType: 3,
    scheduledStartTimestamp: NOW + 60 * 60_000,
    scheduledEndTimestamp: NOW + 2 * 60 * 60_000,
    channelId: 'c1',
    creatorId: 'u1',
    userCount: 5,
    createdTimestamp: NOW - 24 * 60 * 60_000,
    ...overrides,
  } as unknown as GuildScheduledEvent;
}

describe('social handlers: mensajes', () => {
  it('emite messageUpdate normalizado con pregunta y mención nuevas', async () => {
    const { recorded, sink } = createSink();
    const handlers = createSocialHandlers({ sink, now: () => NOW, botId: BOT_ID });

    await handlers.messageUpdate(
      fakeMessage({ content: 'no voy al concierto' }),
      fakeMessage({
        content: `¿no voy al concierto? <@${BOT_ID}>`,
        editedTimestamp: NOW + 25,
      }),
    );

    expect(recorded.edited).toHaveLength(1);
    expect(recorded.edited[0]).toMatchObject({
      messageId: 'm1',
      channelId: 'c1',
      guildId: 'g1',
      authorId: 'u1',
      authorName: 'Alex',
      authorIsBot: false,
      oldContent: 'no voy al concierto',
      newContent: `¿no voy al concierto? <@${BOT_ID}>`,
      oldContentAvailable: true,
      editedAt: NOW + 25,
      wasPartial: false,
      addsQuestion: true,
      addsMention: true,
      mentionsBot: true,
    });
  });

  it('emite messageUpdate aunque el mensaje antiguo sea parcial', async () => {
    const { recorded, sink } = createSink();
    const handlers = createSocialHandlers({ sink, now: () => NOW });

    await handlers.messageUpdate(
      fakeMessage({ content: null, partial: true, author: null, member: null }),
      fakeMessage({ content: '¿alguien viene a jugar?', editedTimestamp: NOW + 30 }),
    );

    const event = recorded.edited[0];
    expect(event).toBeDefined();
    expect(event?.oldContent).toBeUndefined();
    expect(event?.oldContentAvailable).toBe(false);
    expect(event?.newContent).toBe('¿alguien viene a jugar?');
    expect(event?.wasPartial).toBe(true);
    expect(event?.addsQuestion).toBe(true);
  });

  it('ignora messageUpdate sin cambio real de contenido', async () => {
    const { recorded, sink } = createSink();
    const handlers = createSocialHandlers({ sink, now: () => NOW });

    await handlers.messageUpdate(
      fakeMessage({ content: 'igual' }),
      fakeMessage({ content: 'igual' }),
    );

    expect(recorded.edited).toEqual([]);
  });

  it('emite messageDelete también con mensaje parcial', async () => {
    const { recorded, sink } = createSink();
    const handlers = createSocialHandlers({ sink, now: () => NOW });

    await handlers.messageDelete(
      fakeMessage({
        id: 'm-del',
        channelId: 'c9',
        guildId: 'g9',
        content: null,
        partial: true,
        author: null,
        member: null,
      }),
    );

    expect(recorded.deleted).toHaveLength(1);
    expect(recorded.deleted[0]).toMatchObject({
      messageId: 'm-del',
      channelId: 'c9',
      guildId: 'g9',
      deletedAt: NOW,
      wasPartial: true,
    });
    expect(recorded.deleted[0]?.content).toBeUndefined();
    expect(recorded.deleted[0]?.authorId).toBeUndefined();
  });
});

describe('social handlers: reacciones', () => {
  it('emite add y remove con emoji, mensaje y usuario', async () => {
    const { recorded, sink } = createSink();
    const handlers = createSocialHandlers({ sink, now: () => NOW });
    const target = fakeMessage({ id: 'm-react', channelId: 'c2', guildId: 'g2' });

    await handlers.messageReactionAdd(fakeReaction(target), fakeUser());
    await handlers.messageReactionRemove(
      fakeReaction(target, { partial: true, count: 0 }),
      fakeUser(),
    );

    expect(recorded.reactions).toHaveLength(2);
    expect(recorded.reactions[0]).toMatchObject({
      action: 'add',
      messageId: 'm-react',
      channelId: 'c2',
      guildId: 'g2',
      messageAuthorId: 'u1',
      messageAuthorName: 'Alex',
      userId: 'u2',
      displayName: 'Marta',
      emoji: '🔥',
      count: 1,
      at: NOW,
      wasPartial: false,
    });
    expect(recorded.reactions[1]).toMatchObject({
      action: 'remove',
      messageId: 'm-react',
      userId: 'u2',
      emoji: '🔥',
      wasPartial: true,
    });
  });
});

describe('social handlers: miembros y typing', () => {
  it('emite guildMemberAdd y guildMemberRemove', async () => {
    const { recorded, sink } = createSink();
    const handlers = createSocialHandlers({ sink, now: () => NOW });

    await handlers.guildMemberAdd(fakeMember());
    await handlers.guildMemberRemove(
      fakeMember({ partial: true, user: null, joinedTimestamp: null }),
    );

    expect(recorded.joins).toHaveLength(1);
    expect(recorded.joins[0]).toMatchObject({
      guildId: 'g1',
      guildName: 'Guild de prueba',
      userId: 'u3',
      username: 'nuevo',
      displayName: 'Nuevo',
      userIsBot: false,
      joinedAt: NOW - 1_000,
      accountCreatedAt: NOW - 24 * 60 * 60_000,
      memberCount: 42,
      at: NOW,
      wasPartial: false,
    });

    expect(recorded.leaves).toHaveLength(1);
    expect(recorded.leaves[0]).toMatchObject({
      guildId: 'g1',
      userId: 'u3',
      leftAt: NOW,
      wasPartial: true,
    });
    expect(recorded.leaves[0]?.username).toBeUndefined();
  });

  it('emite typingStart con canal, usuario y hora de inicio', async () => {
    const { recorded, sink } = createSink();
    const handlers = createSocialHandlers({ sink, now: () => NOW });

    await handlers.typingStart(fakeTyping());

    expect(recorded.typings).toHaveLength(1);
    expect(recorded.typings[0]).toMatchObject({
      userId: 'u2',
      username: 'marta',
      displayName: 'Marta',
      userIsBot: false,
      channelId: 'c1',
      guildId: 'g1',
      startedAt: NOW - 500,
    });
  });
});

describe('social handlers: eventos programados', () => {
  it('emite create, update (con cambios) y delete', async () => {
    const { recorded, sink } = createSink();
    const handlers = createSocialHandlers({ sink, now: () => NOW });

    await handlers.scheduledEventCreate(fakeScheduled());
    await handlers.scheduledEventUpdate(
      fakeScheduled({ name: 'Nombre viejo', channelId: 'c-old' }),
      fakeScheduled({ name: 'Nombre nuevo', channelId: 'c1' }),
    );
    await handlers.scheduledEventDelete(fakeScheduled({ name: 'Nombre nuevo' }));

    expect(recorded.scheduled).toHaveLength(3);
    expect(recorded.scheduled[0]).toMatchObject({
      action: 'create',
      id: 'se1',
      guildId: 'g1',
      name: 'Noche de juegos',
      channelId: 'c1',
      changes: [],
      at: NOW,
    });
    expect(recorded.scheduled[1]).toMatchObject({
      action: 'update',
      id: 'se1',
      name: 'Nombre nuevo',
      changes: expect.arrayContaining(['name', 'channelId']),
      at: NOW,
    });
    expect(recorded.scheduled[1]?.previous).toMatchObject({
      name: 'Nombre viejo',
      channelId: 'c-old',
    });
    expect(recorded.scheduled[2]).toMatchObject({
      action: 'delete',
      id: 'se1',
      name: 'Nombre nuevo',
      changes: [],
    });
  });
});

describe('social handlers: robustez', () => {
  it('no falla si no hay sink', async () => {
    const handlers = createSocialHandlers();

    await expect(
      handlers.messageUpdate(fakeMessage(), fakeMessage({ content: 'otra cosa' })),
    ).resolves.toBeUndefined();
    await expect(handlers.messageDelete(fakeMessage())).resolves.toBeUndefined();
    await expect(
      handlers.messageReactionAdd(fakeReaction(fakeMessage()), fakeUser()),
    ).resolves.toBeUndefined();
    await expect(handlers.guildMemberAdd(fakeMember())).resolves.toBeUndefined();
    await expect(handlers.guildMemberRemove(fakeMember())).resolves.toBeUndefined();
    await expect(handlers.typingStart(fakeTyping())).resolves.toBeUndefined();
    await expect(handlers.scheduledEventCreate(fakeScheduled())).resolves.toBeUndefined();
    await expect(
      handlers.scheduledEventUpdate(fakeScheduled(), fakeScheduled()),
    ).resolves.toBeUndefined();
    await expect(handlers.scheduledEventDelete(fakeScheduled())).resolves.toBeUndefined();
  });

  it('absorbe errores del sink y registra la métrica de error', async () => {
    const counter = vi.fn();
    const handlers = createSocialHandlers({
      sink: {
        onMemberJoin: () => {
          throw new Error('sink roto');
        },
      },
      metrics: { counter },
      now: () => NOW,
    });

    await expect(handlers.guildMemberAdd(fakeMember())).resolves.toBeUndefined();

    expect(counter).toHaveBeenCalledWith('karakord_social_handler_errors_total', {
      handler: 'guildMemberAdd',
    });
  });

  it('registra un contador por evento emitido', async () => {
    const { sink } = createSink();
    const counter = vi.fn();
    const handlers = createSocialHandlers({ sink, metrics: { counter }, now: () => NOW });

    await handlers.typingStart(fakeTyping());

    expect(counter).toHaveBeenCalledWith('karakord_social_events_total', {
      event: 'typing_start',
      guild: 'g1',
    });
  });
});
