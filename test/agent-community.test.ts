import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from 'discord.js';
import { AgentService } from '../src/agent/service.js';
import type { AgentReminderPort } from '../src/agent/communityTools.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { FakeBrain } from './helpers/fakeBrain.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

const BOT_ID = '999999999999999999';
const ALEX_ID = '111111111111111111';
const ANA_ID = '222222222222222222';
const OWN_MESSAGE_ID = '123456789012345678';
const OTHER_MESSAGE_ID = '234567890123456789';
const OTHER_GUILD_CHANNEL_ID = '345678901234567890';

const botUser = { id: BOT_ID, username: 'kara', globalName: 'Kara' };
const alexUser = {
  id: ALEX_ID,
  username: 'alex',
  globalName: 'Alex',
  bot: false,
  createdAt: new Date('2021-01-01T00:00:00.000Z'),
};
const anaUser = {
  id: ANA_ID,
  username: 'ana',
  globalName: 'Ana',
  bot: false,
  createdAt: new Date('2022-02-02T00:00:00.000Z'),
};

function fakeMessage(input: {
  id: string;
  content: string;
  author: Record<string, unknown>;
  displayName: string;
  edited: Array<Record<string, unknown>>;
  deleted: string[];
}) {
  return {
    id: input.id,
    content: input.content,
    createdAt: new Date('2026-01-01T10:00:00.000Z'),
    author: input.author,
    member: { displayName: input.displayName },
    attachments: new Map<string, unknown>(),
    reference: null,
    edit: async (payload: Record<string, unknown>) => {
      input.edited.push(payload);
      return { id: input.id };
    },
    delete: async () => {
      input.deleted.push(input.id);
      return { id: input.id };
    },
  };
}

function build(
  options: {
    reminders?: AgentReminderPort;
  } = {},
) {
  env = createTestEnv();
  const sent: Array<Record<string, unknown>> = [];
  const edited: Array<Record<string, unknown>> = [];
  const deleted: string[] = [];

  const ownMessage = fakeMessage({
    id: OWN_MESSAGE_ID,
    content: 'Hola, soy Kara.',
    author: botUser,
    displayName: 'Kara',
    edited,
    deleted,
  });
  const otherMessage = fakeMessage({
    id: OTHER_MESSAGE_ID,
    content: 'Yo también estoy aquí.',
    author: anaUser,
    displayName: 'Ana',
    edited,
    deleted,
  });
  const recent = [
    fakeMessage({
      id: '111111111111111112',
      content: '¿Alguien vio el partido?',
      author: alexUser,
      displayName: 'Alex',
      edited,
      deleted,
    }),
    ownMessage,
  ];

  const channel = {
    id: 'channel-1',
    name: 'general',
    type: 0,
    guildId: 'guild-1',
    isVoiceBased: () => false,
    send: async (payload: Record<string, unknown>) => {
      sent.push(payload);
      return { id: `sent-${sent.length}`, channelId: 'channel-1' };
    },
    messages: {
      fetch: async (arg: unknown) => {
        if (typeof arg === 'string') {
          if (arg === OWN_MESSAGE_ID) return ownMessage;
          if (arg === OTHER_MESSAGE_ID) return otherMessage;
          return null;
        }
        const limit = Number((arg as { limit?: number } | null)?.limit ?? 20);
        return new Map(recent.slice(-limit).map((message) => [message.id, message]));
      },
    },
  };
  const voiceChannel = {
    id: 'voice-1',
    name: 'General',
    type: 2,
    isVoiceBased: () => true,
  };
  const otherGuildChannel = {
    id: OTHER_GUILD_CHANNEL_ID,
    name: 'otro-servidor',
    type: 0,
    guildId: 'guild-2',
    isVoiceBased: () => false,
    send: async () => ({ id: 'ajeno' }),
    messages: { fetch: async () => new Map() },
  };

  const guild = {
    id: 'guild-1',
    name: 'Servidor de prueba',
    description: 'Un lugar para charlar',
    memberCount: 3,
    channels: {
      cache: new Map<string, unknown>([
        ['channel-1', channel],
        ['voice-1', voiceChannel],
      ]),
    },
    members: {
      cache: new Map<string, unknown>([
        [
          ALEX_ID,
          {
            id: ALEX_ID,
            displayName: 'Alex',
            nickname: 'Alexito',
            joinedAt: new Date('2025-05-01T12:00:00.000Z'),
            user: alexUser,
            roles: { cache: new Map([['role-1', { name: 'Moderador', position: 2 }]]) },
            voice: { channelId: 'voice-1' },
          },
        ],
        [
          ANA_ID,
          {
            id: ANA_ID,
            displayName: 'Ana',
            nickname: null,
            joinedAt: new Date('2025-09-09T12:00:00.000Z'),
            user: anaUser,
            roles: { cache: new Map([['role-2', { name: 'Miembro', position: 1 }]]) },
            voice: { channelId: null },
          },
        ],
      ]),
      fetch: async () => new Map(),
    },
    roles: {
      cache: new Map<string, unknown>([
        ['role-1', { id: 'role-1', name: 'Moderador', position: 2 }],
        ['role-2', { id: 'role-2', name: 'Miembro', position: 1 }],
      ]),
    },
    scheduledEvents: {
      cache: new Map<string, unknown>([
        [
          'event-1',
          {
            name: 'Noche de juegos',
            description: 'Traé tu juego favorito',
            scheduledStartAt: new Date('2026-02-01T20:00:00.000Z'),
            scheduledEndAt: new Date('2026-02-01T22:00:00.000Z'),
            channel: { id: 'voice-1', name: 'General' },
            interestedCount: 4,
          },
        ],
      ]),
    },
  };

  const client = {
    user: { id: BOT_ID, username: 'Kara' },
    guilds: { cache: new Map([['guild-1', guild]]) },
    channels: {
      fetch: async (id: string) => {
        if (id === 'channel-1') return channel;
        if (id === OTHER_GUILD_CHANNEL_ID) return otherGuildChannel;
        return null;
      },
    },
    users: {
      fetch: async (id: string) => ({ id, username: 'alguien', displayName: 'Alguien' }),
    },
  } as unknown as Client;

  env.settings.update({
    agent: {
      enabled: true,
      autonomy: true,
      maxSteps: 2,
      maxActionsPerHour: 20,
      maxMessagesPerRun: 1,
    },
  });

  const agent = new AgentService({
    client,
    brain: new FakeBrain('{"thought":"no aporta","actions":[]}'),
    memory: env.memory,
    social: env.social,
    settings: env.settings,
    cost: new CostService(env.memory, env.settings, new Metrics()),
    metrics: new Metrics(),
    logger,
    ...(options.reminders ? { reminders: options.reminders } : {}),
  });

  return { agent, sent, edited, deleted };
}

const event = {
  type: 'after_reply' as const,
  guildId: 'guild-1',
  channelId: 'channel-1',
  userId: ALEX_ID,
  messageId: '111111111111111112',
};

describe('herramientas de comunidad', () => {
  it('read_channel devuelve los mensajes recientes con autor y fecha', async () => {
    const { agent } = build();
    const result = await agent.executeTool('read_channel', { limit: 10 }, event);
    expect(result.kind).toBe('read');
    if (result.kind !== 'read') return;
    const messages = result.value.messages as Array<Record<string, unknown>>;
    expect(messages).toHaveLength(2);
    expect(messages.map((message) => message.author)).toEqual(['Alex', 'Kara']);
    expect(String(messages[0]?.text)).toContain('partido');
    expect(messages[0]?.at).toBeTruthy();
    expect(messages[1]?.id).toBe(OWN_MESSAGE_ID);
  });

  it('read_channel rechaza un canal de otro servidor y un id inválido', async () => {
    const { agent } = build();
    const foreign = await agent.executeTool(
      'read_channel',
      { channelId: OTHER_GUILD_CHANNEL_ID },
      event,
    );
    expect(foreign.kind).toBe('read');
    if (foreign.kind === 'read') {
      expect(foreign.value.error).toBe('canal no disponible');
      expect(foreign.value.messages).toBeUndefined();
    }

    const invalid = await agent.executeTool('read_channel', { channelId: 'no-es-id' }, event);
    expect(invalid.kind).toBe('read');
    if (invalid.kind === 'read') {
      expect(invalid.value.error).toBe('channelId inválido');
    }
  });

  it('who_is devuelve roles, fecha de ingreso y voz del miembro', async () => {
    const { agent } = build();
    const result = await agent.executeTool('who_is', { userId: ALEX_ID }, event);
    expect(result.kind).toBe('read');
    if (result.kind !== 'read') return;
    const members = result.value.members as Array<Record<string, unknown>>;
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({
      id: ALEX_ID,
      displayName: 'Alex',
      nickname: 'Alexito',
      roles: ['Moderador'],
      voiceChannel: 'General',
    });
    expect(String(members[0]?.joinedAt)).toContain('2025-05-01');
    expect(String(members[0]?.accountCreatedAt)).toContain('2021-01-01');
  });

  it('server_info resume canales, miembros, roles y eventos', async () => {
    const { agent } = build();
    const result = await agent.executeTool('server_info', {}, event);
    expect(result.kind).toBe('read');
    if (result.kind !== 'read') return;
    expect(result.value).toMatchObject({
      name: 'Servidor de prueba',
      description: 'Un lugar para charlar',
      memberCount: 3,
      textChannels: 1,
      voiceChannels: 1,
    });
    expect(result.value.roles).toEqual(expect.arrayContaining(['Moderador', 'Miembro']));
    const events = result.value.events as Array<Record<string, unknown>>;
    expect(events[0]).toMatchObject({ name: 'Noche de juegos' });
  });

  it('edit_own_message edita un mensaje del bot y actualiza la memoria', async () => {
    const { agent, edited } = build();
    env.memory.recordMessage({
      id: OWN_MESSAGE_ID,
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: BOT_ID,
      authorName: 'Kara',
      role: 'assistant',
      content: 'Hola, soy Kara.',
    });

    const result = await agent.executeTool(
      'edit_own_message',
      { messageId: OWN_MESSAGE_ID, text: 'Hola, sigo siendo Kara.' },
      event,
    );

    expect(result).toMatchObject({ kind: 'write', ok: true, sent: false });
    expect(edited).toHaveLength(1);
    expect(edited[0]?.allowedMentions).toEqual({ parse: [] });
    expect(edited[0]?.content).toContain('sigo siendo');
    const stored = env.memory
      .recentMessages('channel-1', 5)
      .find((message) => message.id === OWN_MESSAGE_ID);
    expect(stored?.content).toContain('sigo siendo');
  });

  it('edit_own_message quita directivas internas antes de editar', async () => {
    const { agent, edited } = build();
    env.memory.recordMessage({
      id: OWN_MESSAGE_ID,
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: BOT_ID,
      authorName: 'Kara',
      role: 'assistant',
      content: 'Hola, soy Kara.',
    });

    const result = await agent.executeTool(
      'edit_own_message',
      { messageId: OWN_MESSAGE_ID, text: '[[reply_to_current]] Hola otra vez.' },
      event,
    );

    expect(result).toMatchObject({ kind: 'write', ok: true, sent: false });
    expect(edited[0]?.content).toBe('Hola otra vez.');
  });

  it('edit_own_message rechaza un mensaje ajeno', async () => {
    const { agent, edited } = build();
    const result = await agent.executeTool(
      'edit_own_message',
      { messageId: OTHER_MESSAGE_ID, text: 'No debería poder.' },
      event,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') {
      expect(result.ok).toBe(false);
      expect(result.error).toContain('solo puedo editar');
    }
    expect(edited).toHaveLength(0);
  });

  it('delete_own_message borra un mensaje del bot y limpia la memoria', async () => {
    const { agent, deleted } = build();
    env.memory.recordMessage({
      id: OWN_MESSAGE_ID,
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: BOT_ID,
      authorName: 'Kara',
      role: 'assistant',
      content: 'Hola, soy Kara.',
    });

    const result = await agent.executeTool(
      'delete_own_message',
      { messageId: OWN_MESSAGE_ID },
      event,
    );

    expect(result).toMatchObject({ kind: 'write', ok: true, sent: false });
    expect(deleted).toEqual([OWN_MESSAGE_ID]);
    expect(
      env.memory.recentMessages('channel-1', 5).some((message) => message.id === OWN_MESSAGE_ID),
    ).toBe(false);
  });

  it('delete_own_message rechaza un mensaje ajeno', async () => {
    const { agent, deleted } = build();
    const result = await agent.executeTool(
      'delete_own_message',
      { messageId: OTHER_MESSAGE_ID },
      event,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') {
      expect(result.ok).toBe(false);
      expect(result.error).toContain('solo puedo borrar');
    }
    expect(deleted).toHaveLength(0);
  });

  it('list_commitments respeta el consentimiento de memoria', async () => {
    const { agent } = build();
    env.social.addCommitment({
      userId: ALEX_ID,
      guildId: 'guild-1',
      channelId: 'channel-1',
      description: 'Terminar el informe del trabajo',
      followUpAt: Date.now() + 3_600_000,
    });

    const allowed = await agent.executeTool('list_commitments', {}, event);
    expect(allowed.kind).toBe('read');
    if (allowed.kind === 'read') {
      const commitments = allowed.value.commitments as Array<Record<string, unknown>>;
      expect(commitments).toHaveLength(1);
      expect(String(commitments[0]?.description)).toContain('informe');
    }

    env.social.upsertProfile({ userId: ALEX_ID, guildId: 'guild-1', memoryConsent: false });
    const denied = await agent.executeTool('list_commitments', {}, event);
    expect(denied.kind).toBe('read');
    if (denied.kind === 'read') {
      expect(denied.value.error).toBe('sin consentimiento de memoria');
      expect(denied.value.commitments).toEqual([]);
    }
  });

  it('list_commitments y complete_commitment no exponen pendientes ajenos', async () => {
    const { agent } = build();
    const commitment = env.social.addCommitment({
      userId: ANA_ID,
      guildId: 'guild-1',
      channelId: 'channel-1',
      description: 'Llamar al médico',
      followUpAt: Date.now() + 3_600_000,
    });

    const listed = await agent.executeTool('list_commitments', { userId: ANA_ID }, event);
    expect(listed.kind).toBe('read');
    if (listed.kind === 'read') {
      expect(listed.value.error).toBe('solo puedes ver tus propios pendientes');
      expect(listed.value.commitments).toBeUndefined();
    }

    const closed = await agent.executeTool(
      'complete_commitment',
      { commitmentId: commitment.id },
      event,
    );
    expect(closed.kind).toBe('write');
    if (closed.kind === 'write') expect(closed.ok).toBe(false);
    expect(
      env.social.listOpenCommitments({ userId: ANA_ID, guildId: 'guild-1' }),
    ).toHaveLength(1);
  });

  it('complete_commitment cierra un compromiso abierto', async () => {
    const { agent } = build();
    const commitment = env.social.addCommitment({
      userId: ALEX_ID,
      guildId: 'guild-1',
      description: 'Mandarle el enlace',
    });

    const result = await agent.executeTool(
      'complete_commitment',
      { commitmentId: commitment.id },
      event,
    );

    expect(result).toMatchObject({ kind: 'write', ok: true, sent: false });
    expect(env.social.listOpenCommitments({ userId: ALEX_ID, guildId: 'guild-1' })).toHaveLength(0);
  });

  it('set_reminder crea el recordatorio cuando el servicio está inyectado', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const reminders: AgentReminderPort = {
      schedule(input) {
        calls.push(input);
        return {
          id: 'reminder-1',
          at: Date.now() + 3_600_000,
          description: 'Recordar el informe',
        };
      },
    };
    const { agent } = build({ reminders });

    const result = await agent.executeTool(
      'set_reminder',
      { text: 'Terminar el informe', when: 'en una hora' },
      event,
    );

    expect(result).toMatchObject({ kind: 'write', ok: true, sent: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      channelId: 'channel-1',
      userId: ALEX_ID,
      text: 'Terminar el informe',
      when: 'en una hora',
    });
  });

  it('set_reminder avisa si no hay servicio de recordatorios', async () => {
    const { agent } = build();
    const result = await agent.executeTool(
      'set_reminder',
      { text: 'Terminar el informe', when: 'en una hora' },
      event,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') {
      expect(result.ok).toBe(false);
      expect(result.error).toBe('recordatorios no disponibles');
    }
  });
});
