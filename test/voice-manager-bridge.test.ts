import { EventEmitter } from 'node:events';
import { ChannelType } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { looksLikeVoiceToolRequest, VoiceManager } from '../src/voice/manager.js';
import { VoiceTimeline } from '../src/voice/timeline.js';

const voiceMocks = vi.hoisted(() => ({
  joinVoiceChannel: vi.fn(),
  entersState: vi.fn(async () => undefined),
  connections: [] as Array<{
    receiver: { speaking: EventEmitter };
    subscribe: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock('@discordjs/voice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@discordjs/voice')>();
  return {
    ...actual,
    joinVoiceChannel: voiceMocks.joinVoiceChannel,
    entersState: voiceMocks.entersState,
  };
});

function makeConnection() {
  const connection = {
    receiver: { speaking: new EventEmitter() },
    subscribe: vi.fn(),
    destroy: vi.fn(),
    on: vi.fn(() => connection),
  };
  voiceMocks.connections.push(connection);
  return connection;
}

function fakeManager(
  options: {
    brain?: unknown;
    judgeBrain?: unknown;
    access?: Record<string, unknown>;
    users?: string[];
    memory?: Record<string, unknown>;
    social?: unknown;
    voice?: Record<string, unknown>;
    installSession?: boolean;
  } = {},
): {
  manager: VoiceManager;
  session: {
    guildId: string;
    channelId: string;
    startedAt: number;
    callId: string;
    callParticipants: Map<string, string>;
    destroyed: boolean;
    timeline: VoiceTimeline;
    dmExpectations: Map<string, number>;
    bargeTimers: Map<string, ReturnType<typeof setTimeout>>;
    transcribing: number;
    turnEpoch: number;
  };
} {
  const users = options.users ?? ['u1'];
  const guild = {
    id: 'g1',
    name: 'Guild',
    voiceAdapterCreator: {},
    voiceStates: {
      cache: new Map(users.map((id) => [id, { id, channelId: 'c1' }])),
    },
    members: { cache: new Map() },
    channels: {
      cache: new Map<string, unknown>([
        ['c1', { id: 'c1', name: 'sala', isVoiceBased: () => true }],
      ]),
    },
    roles: { everyone: {} },
  };
  const client = {
    user: { id: 'bot', username: 'KaraKord' },
    guilds: { cache: new Map([['g1', guild]]) },
  };
  const manager = new VoiceManager({
    client: client as never,
    brain: (options.brain ?? {}) as never,
    judgeBrain: options.judgeBrain as never,
    memory: {
      listFacts: () => [],
      listChannels: () => [],
      ensureChannel: () => undefined,
      audit: () => undefined,
      upsertVoiceCall: () => undefined,
      finishVoiceCall: () => undefined,
      messagesSince: () => [],
      ...options.memory,
    } as never,
    social: options.social as never,
    settings: {
      get: () => ({
        voice: {
          enabled: false,
          dmAnnounce: true,
          ttsEnabled: true,
          maxSessionMinutes: 30,
          idleTimeoutSeconds: 120,
          bargeIn: false,
          streaming: false,
          turnQuietMs: 900,
          ...options.voice,
        },
        agent: { maxSteps: 3, maxMessagesPerRun: 1 },
        identity: { name: 'KaraKord' },
        participation: { quietHours: { timezone: 'UTC' } },
        access: options.access ?? {
          guildPolicy: 'all',
          guildWhitelist: [],
          dmPolicy: 'all',
          dmWhitelist: [],
          adminUsers: [],
          ownerUsers: [],
        },
      }),
    } as never,
    cost: { record: () => undefined } as never,
    metrics: new Metrics(),
    logger,
    stt: { enabled: true } as never,
    tts: { enabled: true } as never,
    config: {} as never,
  });
  const session = {
    guildId: 'g1',
    channelId: 'c1',
    startedAt: Date.now(),
    callId: 'vc:g1:session',
    callParticipants: new Map<string, string>(),
    destroyed: false,
    timeline: new VoiceTimeline(),
    dmExpectations: new Map<string, number>(),
    knownNames: new Map(),
    bargeTimers: new Map(),
    transcribing: 0,
    turnEpoch: 0,
  };
  if (options.installSession !== false) {
    (manager as unknown as { sessions: Map<string, unknown> }).sessions.set('g1', session);
  }
  return { manager, session };
}

describe('VoiceManager: puente de MD y expectativa', () => {
  it('detecta los turnos que pueden necesitar herramientas', () => {
    expect(looksLikeVoiceToolRequest('busca el precio del dólar')).toBe(true);
    expect(looksLikeVoiceToolRequest('mándame un sticker')).toBe(true);
    expect(looksLikeVoiceToolRequest('https://example.com')).toBe(true);
    expect(looksLikeVoiceToolRequest('escríbeme en privado lo que te dicté')).toBe(true);
    expect(looksLikeVoiceToolRequest('mándame el resumen por MD')).toBe(true);
    expect(looksLikeVoiceToolRequest('¿cómo estás?')).toBe(false);
  });

  it('ejecuta las herramientas de voz con un evento de tipo voice', async () => {
    const { manager, session } = fakeManager();
    const events: Array<{ type?: string }> = [];
    const deps = (
      manager as unknown as {
        agent: unknown;
        deps: { brain: { chat: unknown } };
      }
    ).deps;
    (manager as unknown as { agent: unknown }).agent = {
      executeTool: async (_name: string, _args: unknown, event: { type?: string }) => {
        events.push(event);
        return { kind: 'write', sent: false, ok: true };
      },
    };
    deps.brain.chat = async () => ({
      text: 'listo',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      latencyMs: 1,
      model: 'fake',
      streamed: false,
      toolCalls: [],
    });
    const request = {
      model: 'fake',
      messages: [],
      tools: [{ type: 'function', function: { name: 'send_message', parameters: {} } }],
    } as never;
    const initial = {
      text: '',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      latencyMs: 1,
      model: 'fake',
      streamed: false,
      toolCalls: [{ id: 'call-1', name: 'send_message', arguments: '{"text":"hola"}' }],
    };
    const reply = await (
      manager as unknown as {
        resolveVoiceTools: (
          session: unknown,
          messages: unknown[],
          request: unknown,
          initial: unknown,
          event: Record<string, unknown>,
        ) => Promise<{ text: string }>;
      }
    ).resolveVoiceTools(session, [], request, initial, {
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      messageId: 'm1',
      goal: 'escríbeme en privado',
    });
    expect(events[0]?.type).toBe('voice');
    expect(reply.text).toBe('listo');
  });

  it('no filtra conversaciones de canales de voz privados al contexto', () => {
    const { manager } = fakeManager();
    const deps = (
      manager as unknown as {
        deps: {
          memory: { recentVoiceMessages: unknown };
          client: { guilds: { cache: Map<string, unknown> } };
        };
      }
    ).deps;
    deps.memory.recentVoiceMessages = () => [
      {
        id: 'v1',
        channelId: 'public',
        guildId: 'g1',
        userId: 'u2',
        authorName: 'Ana',
        role: 'user',
        content: '[voz] hola publico',
        createdAt: Date.now(),
        isDm: false,
        surface: 'voice',
      },
      {
        id: 'v2',
        channelId: 'private',
        guildId: 'g1',
        userId: 'u2',
        authorName: 'Ana',
        role: 'user',
        content: '[voz] secreto',
        createdAt: Date.now(),
        isDm: false,
        surface: 'voice',
      },
    ];
    const guild = deps.client.guilds.cache.get('g1') as {
      channels: { cache: Map<string, unknown> };
      roles?: unknown;
    };
    guild.channels.cache.set('public', {
      type: ChannelType.GuildVoice,
      permissionsFor: () => ({ has: () => true }),
    });
    guild.channels.cache.set('private', {
      type: ChannelType.GuildVoice,
      permissionsFor: () => ({ has: () => false }),
    });
    guild.roles = { everyone: {} };
    const context = (
      manager as unknown as {
        contextFor: (options: Record<string, unknown>) => string | undefined;
      }
    ).contextFor({ guildId: 'g1', userId: 'u1', isDM: false, channelId: 'c1' });
    expect(context).toContain('hola publico');
    expect(context).not.toContain('secreto');
  });

  it('incluye a las personas presentes en el contexto de la llamada', () => {
    const { manager, session } = fakeManager();
    const guild = (
      manager as unknown as { deps: { client: { guilds: { cache: Map<string, unknown> } } } }
    ).deps.client.guilds.cache.get('g1');
    const context = (
      manager as unknown as {
        buildCallContext: (session: unknown, guild: unknown, speakerId: string) => string;
      }
    ).buildCallContext(session, guild, 'u1');
    expect(context).toContain('Personas presentes ahora (1)');
    expect(context).toContain('u1');
    expect(context).toContain('[turno actual]');
  });
  it('registra un MD en el timeline de la llamada donde está el autor', async () => {
    const { manager, session } = fakeManager();
    const notified = await manager.observeDirectMessage({
      messageId: 'm1',
      userId: 'u1',
      authorName: 'Juan',
      content: 'Te paso el link por acá',
      at: Date.now(),
    });
    expect(notified).toBe(1);
    expect(session.timeline.recentDirectMessages()).toHaveLength(1);
    expect(session.timeline.recentDirectMessages()[0]?.content).toContain('link');
  });

  it('registra un MD esperado y consume la expectativa', async () => {
    const { manager, session } = fakeManager({
      access: {
        guildPolicy: 'all',
        guildWhitelist: [],
        dmPolicy: 'whitelist',
        dmWhitelist: [],
        adminUsers: [],
        ownerUsers: [],
      },
    });
    expect(
      manager.expectDirectMessage({
        userId: 'u1',
        guildId: 'g1',
        text: 'Dale, te lo mando por privado',
      }),
    ).toBe(true);
    const notified = await manager.observeDirectMessage({
      messageId: 'm-expected',
      userId: 'u1',
      authorName: 'Juan',
      content: 'el secreto',
      at: Date.now(),
    });
    expect(notified).toBe(1);
    expect(session.dmExpectations.has('u1')).toBe(false);
    expect(session.timeline.recentDirectMessages()).toHaveLength(1);
  });

  it('no incorpora un MD no esperado si el owner no autorizó al autor', async () => {
    const { manager, session } = fakeManager({
      access: {
        guildPolicy: 'all',
        guildWhitelist: [],
        dmPolicy: 'off',
        dmWhitelist: [],
        adminUsers: [],
        ownerUsers: [],
      },
    });
    const notified = await manager.observeDirectMessage({
      messageId: 'm-unexpected',
      userId: 'u1',
      authorName: 'Juan',
      content: 'contenido privado',
      at: Date.now(),
    });
    expect(notified).toBe(0);
    expect(session.timeline.recentDirectMessages()).toHaveLength(0);
  });

  it('marca la expectativa cuando alguien avisa que manda un privado', () => {
    const { manager, session } = fakeManager();
    expect(
      manager.expectDirectMessage({
        userId: 'u1',
        guildId: 'g1',
        text: 'Dale, te lo mando por privado',
      }),
    ).toBe(true);
    expect(session.dmExpectations.get('u1')).toBeGreaterThan(Date.now());
  });

  it('el fin de habla de Discord limpia el altavoz del timeline', () => {
    const { manager, session } = fakeManager();
    session.timeline.startSpeaking('u1', 'Juan', Date.now() - 1_000);
    expect(session.timeline.activeSpeakers()).toHaveLength(1);

    (manager as unknown as { onSpeakingEnd: (session: unknown, userId: string) => void }).onSpeakingEnd(
      session,
      'u1',
    );

    expect(session.timeline.activeSpeakers()).toHaveLength(0);
  });

  it('no descarta una respuesta por charla cruzada si el turno nuevo no va dirigido al bot', async () => {
    const { manager, session } = fakeManager();
    session.timeline.recordTurn({
      id: 'turno-propio',
      speakerId: 'u1',
      speakerName: 'Juan',
      text: 'hola',
      startedAt: Date.now() - 2_000,
      endedAt: Date.now() - 1_000,
    });
    session.timeline.recordTurn({
      id: 'turno-otro',
      speakerId: 'u2',
      speakerName: 'Ana',
      text: 'sigo hablando',
      startedAt: Date.now() - 500,
      endedAt: Date.now() - 400,
    });
    session.turnEpoch = 2;

    const ready = await (
      manager as unknown as {
        waitForQuiet: (session: unknown, epoch: number, quietMs: number, turnId: string) => Promise<boolean>;
      }
    ).waitForQuiet(session, 1, 450, 'turno-propio');

    expect(ready).toBe(true);
  });

  it('sí descarta una respuesta si un turno nuevo va dirigido al bot', async () => {
    const { manager, session } = fakeManager();
    session.timeline.recordTurn({
      id: 'turno-propio',
      speakerId: 'u1',
      speakerName: 'Juan',
      text: 'hola',
      startedAt: Date.now() - 2_000,
      endedAt: Date.now() - 1_000,
    });
    session.timeline.recordTurn({
      id: 'turno-dirigido',
      speakerId: 'u2',
      speakerName: 'Ana',
      text: 'Asistente, responde tú',
      startedAt: Date.now() - 500,
      endedAt: Date.now() - 400,
      addressed: true,
    });
    session.turnEpoch = 2;

    const ready = await (
      manager as unknown as {
        waitForQuiet: (session: unknown, epoch: number, quietMs: number, turnId: string) => Promise<boolean>;
      }
    ).waitForQuiet(session, 1, 450, 'turno-propio');

    expect(ready).toBe(false);
  });

  it('el jurado de voz decide sumarse a una charla grupal', async () => {
    const judgeBrain = {
      chat: async () => ({
        text: '{"action":"speak","reason":"puede aportar una pregunta"}',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        latencyMs: 1,
        model: 'fake',
        streamed: false,
      }),
    };
    const { manager, session } = fakeManager({ judgeBrain });
    const verdict = await (
      manager as unknown as {
        decideVoiceParticipation: (
          session: unknown,
          input: Record<string, unknown>,
        ) => Promise<{ action: string; reason: string }>;
      }
    ).decideVoiceParticipation(session, {
      speakerId: 'u1',
      speakerName: 'Juan',
      query: '¿vieron la nueva película?',
      kind: 'question',
      humanParticipants: 3,
      addressed: false,
    });
    expect(verdict.action).toBe('speak');
    expect(verdict.reason).toContain('pregunta');
  });

  it('el jurado de voz puede decidir quedarse callada', async () => {
    const judgeBrain = {
      chat: async () => ({
        text: '{"action":"silent","reason":"charla ajena"}',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        latencyMs: 1,
        model: 'fake',
        streamed: false,
      }),
    };
    const { manager, session } = fakeManager({ judgeBrain });
    const verdict = await (
      manager as unknown as {
        decideVoiceParticipation: (
          session: unknown,
          input: Record<string, unknown>,
        ) => Promise<{ action: string; reason: string }>;
      }
    ).decideVoiceParticipation(session, {
      speakerId: 'u1',
      speakerName: 'Juan',
      query: 'yo prefiero la otra',
      kind: 'statement',
      humanParticipants: 3,
      addressed: false,
    });
    expect(verdict.action).toBe('silent');
    expect(verdict.reason).toContain('ajena');
  });

  it('no registra un MD de alguien que no está en la llamada', async () => {
    const { manager, session } = fakeManager();
    const notified = await manager.observeDirectMessage({
      messageId: 'm2',
      userId: 'u2',
      authorName: 'Otra',
      content: 'Hola',
      at: Date.now(),
    });
    expect(notified).toBe(0);
    expect(session.timeline.recentDirectMessages()).toHaveLength(0);
  });
});

interface FakeGuild {
  members: { cache: Map<string, unknown> };
  channels: { cache: Map<string, unknown> };
}

function guildOf(manager: VoiceManager): FakeGuild {
  return (
    manager as unknown as { deps: { client: { guilds: { cache: Map<string, FakeGuild> } } } }
  ).deps.client.guilds.cache.get('g1') as FakeGuild;
}

function buildTextContext(manager: VoiceManager, session: unknown, query: string): string {
  return (
    manager as unknown as {
      buildTextChannelsContext: (session: unknown, query: string) => string;
    }
  ).buildTextChannelsContext(session, query);
}

function addChannel(
  guild: FakeGuild,
  id: string,
  name: string,
  visible: boolean,
  textBased = true,
): void {
  guild.channels.cache.set(id, {
    id,
    name,
    type: textBased ? ChannelType.GuildText : ChannelType.GuildVoice,
    isTextBased: () => textBased,
    permissionsFor: () => ({ has: () => visible }),
  });
}

function addMember(guild: FakeGuild, id: string, displayName: string): void {
  guild.members.cache.set(id, { id, displayName, user: { bot: false } });
}

function humansOf(guild: FakeGuild, ids: string[]): unknown[] {
  return ids.map((id) => guild.members.cache.get(id));
}

function callHistory(
  manager: VoiceManager,
  session: unknown,
  humans: unknown[],
  visible: Set<string> | undefined,
  query: string,
): string {
  return (
    manager as unknown as {
      buildCallHistoryContext: (
        session: unknown,
        humans: unknown[],
        visible: Set<string> | undefined,
        query: string,
      ) => string;
    }
  ).buildCallHistoryContext(session, humans, visible, query);
}

describe('VoiceManager: cabecera de la llamada en voice_calls', () => {
  it('join registra la llamada con sus participantes', async () => {
    const upserts: Array<Record<string, unknown>> = [];
    const { manager } = fakeManager({
      installSession: false,
      voice: { enabled: true, ttsEnabled: false },
      memory: {
        upsertVoiceCall: (input: Record<string, unknown>) => upserts.push(input),
      },
    });
    const guild = guildOf(manager);
    addMember(guild, 'u1', 'Juan');
    voiceMocks.joinVoiceChannel.mockReset();
    voiceMocks.joinVoiceChannel.mockImplementation(() => makeConnection());

    await manager.join(guild as never, 'c1', { listen: false });

    const header = upserts.find((entry) => entry.messageCount === 0);
    expect(header).toMatchObject({
      guildId: 'g1',
      channelId: 'c1',
      startedAt: expect.any(Number),
      topics: ['llamada de voz'],
    });
    expect(header?.id).toBe(`vc:g1:${String(header?.startedAt)}`);
    expect(header?.participants).toEqual([{ id: 'u1', name: 'Juan' }]);
    await manager.leave('g1');
  });

  it('leave cierra la llamada aunque haya menos de 6 mensajes', async () => {
    const upserts: Array<Record<string, unknown>> = [];
    const finishes: Array<Record<string, unknown>> = [];
    const { manager } = fakeManager({
      installSession: false,
      voice: { enabled: true, ttsEnabled: false },
      memory: {
        upsertVoiceCall: (input: Record<string, unknown>) => upserts.push(input),
        finishVoiceCall: (input: Record<string, unknown>) => finishes.push(input),
        messagesSince: () => [
          {
            id: 'v1',
            channelId: 'c1',
            userId: 'u1',
            authorName: 'Juan',
            role: 'user',
            content: '[voz] hola',
            createdAt: Date.now(),
            isDm: false,
            surface: 'voice',
          },
        ],
      },
    });
    const guild = guildOf(manager);
    addMember(guild, 'u1', 'Juan');
    voiceMocks.joinVoiceChannel.mockReset();
    voiceMocks.joinVoiceChannel.mockImplementation(() => makeConnection());

    await manager.join(guild as never, 'c1', { listen: false });
    expect(await manager.leave('g1')).toBe(true);

    const header = upserts.find((entry) => entry.messageCount === 0);
    expect(finishes).toHaveLength(1);
    expect(finishes[0]).toMatchObject({
      id: header?.id,
      endedAt: expect.any(Number),
      participants: [{ id: 'u1', name: 'Juan' }],
      messageCount: 1,
    });
    expect(finishes[0]?.summary).toBeUndefined();
  });
});

describe('VoiceManager: llamadas anteriores en el contexto', () => {
  it('solo cita llamadas cuyos participantes están presentes', () => {
    const now = Date.now();
    const { manager, session } = fakeManager({
      memory: {
        listVoiceCalls: () => [
          {
            id: 'vc:g1:vieja',
            guildId: 'g1',
            channelId: 'c1',
            startedAt: Date.UTC(2026, 11, 10, 12),
            participants: [
              { id: 'u1', name: 'Juan' },
              { id: 'u2', name: 'Ana' },
            ],
            summary: 'Hablamos del torneo',
            topics: ['llamada de voz'],
            messageCount: 8,
          },
          {
            id: 'vc:g1:ajena',
            guildId: 'g1',
            channelId: 'c1',
            startedAt: now - 2 * 86_400_000,
            participants: [
              { id: 'u1', name: 'Juan' },
              { id: 'u3', name: 'Luis' },
            ],
            summary: 'Secreto con Luis',
            topics: ['llamada de voz'],
            messageCount: 4,
          },
          {
            id: 'vc:g1:session',
            guildId: 'g1',
            channelId: 'c1',
            startedAt: now,
            participants: [{ id: 'u1', name: 'Juan' }],
            summary: 'Llamada en curso',
            topics: ['llamada de voz'],
            messageCount: 2,
          },
        ],
      },
    });
    const guild = guildOf(manager);
    addMember(guild, 'u1', 'Juan');
    addMember(guild, 'u2', 'Ana');
    addMember(guild, 'u3', 'Luis');

    const block = callHistory(manager, session, humansOf(guild, ['u1', 'u2']), new Set(['c1']), 'hola');

    expect(block).toContain('Llamadas anteriores');
    expect(block).toContain('Hablamos del torneo');
    expect(block).toContain('- 2026-12-10 en #sala:');
    expect(block).not.toContain('Secreto con Luis');
    expect(block).not.toContain('Llamada en curso');
  });

  it('con «qué hablamos ayer» busca en llamadas y chats', () => {
    const now = Date.now();
    const voiceQueries: string[] = [];
    const channelQueries: string[] = [];
    const call = {
      id: 'vc:g1:vieja',
      guildId: 'g1',
      channelId: 'c1',
      startedAt: now - 86_400_000,
      participants: [
        { id: 'u1', name: 'Juan' },
        { id: 'u2', name: 'Ana' },
      ],
      summary: 'Hablamos del torneo del sábado',
      topics: ['llamada de voz'],
      messageCount: 6,
    };
    const { manager, session } = fakeManager({
      memory: {
        listVoiceCalls: () => [],
        searchVoiceCalls: (input: { query: string }) => {
          voiceQueries.push(input.query);
          return [call];
        },
        listVoiceCallMessages: () => [
          {
            id: 'v1',
            channelId: 'c1',
            guildId: 'g1',
            userId: 'u1',
            authorName: 'Juan',
            role: 'user',
            content: '[voz] hablamos del torneo',
            createdAt: now - 86_000_000,
            isDm: false,
            surface: 'voice',
          },
        ],
        searchChannelMessages: (input: { query: string }) => {
          channelQueries.push(input.query);
          return {
            total: 1,
            messages: [
              {
                id: 't1',
                channelId: 'tx-general',
                guildId: 'g1',
                userId: 'u2',
                authorName: 'Ana',
                role: 'user',
                content: 'hablamos del equipo',
                createdAt: now - 3_600_000,
                isDm: false,
                surface: 'text',
              },
            ],
          };
        },
      },
    });
    const guild = guildOf(manager);
    addMember(guild, 'u1', 'Juan');
    addMember(guild, 'u2', 'Ana');
    addChannel(guild, 'tx-general', 'general', true);

    const block = callHistory(
      manager,
      session,
      humansOf(guild, ['u1', 'u2']),
      new Set(['c1', 'tx-general']),
      '¿qué hablamos ayer?',
    );

    expect(voiceQueries).toEqual(['¿qué hablamos ayer?']);
    expect(channelQueries).toHaveLength(1);
    expect(block).toContain('Resultados de la búsqueda');
    expect(block).toContain('Hablamos del torneo del sábado');
    expect(block).toContain('Juan: hablamos del torneo');
    expect(block).toContain('#general · ');
  });

  it('sin humanos o sin consentimiento devuelve un bloque vacío', () => {
    const now = Date.now();
    const call = {
      id: 'vc:g1:vieja',
      guildId: 'g1',
      channelId: 'c1',
      startedAt: now - 86_400_000,
      participants: [{ id: 'u1', name: 'Juan' }],
      summary: 'Hablamos del torneo',
      topics: ['llamada de voz'],
      messageCount: 3,
    };
    const withoutHumans = fakeManager({ memory: { listVoiceCalls: () => [call] } });
    expect(callHistory(withoutHumans.manager, withoutHumans.session, [], new Set(['c1']), 'hola')).toBe(
      '',
    );

    const denied = fakeManager({
      social: { canRemember: () => false },
      memory: { listVoiceCalls: () => [call] },
    });
    const guild = guildOf(denied.manager);
    addMember(guild, 'u1', 'Juan');
    expect(
      callHistory(denied.manager, denied.session, humansOf(guild, ['u1']), new Set(['c1']), 'hola'),
    ).toBe('');

    const noVisible = fakeManager({ memory: { listVoiceCalls: () => [call] } });
    expect(
      callHistory(noVisible.manager, noVisible.session, humansOf(guild, ['u1']), undefined, 'hola'),
    ).toBe('');
  });

  it('el bloque completo no supera 1.800 caracteres', () => {
    const now = Date.now();
    const long = 'x'.repeat(400);
    const calls = [0, 1, 2].map((index) => ({
      id: `vc:g1:${index}`,
      guildId: 'g1',
      channelId: 'c1',
      startedAt: now - (index + 1) * 86_400_000,
      participants: [
        { id: 'u1', name: 'Juan' },
        { id: 'u2', name: 'Ana' },
      ],
      summary: `Hablamos del torneo ${long}`,
      topics: ['llamada de voz'],
      messageCount: 6,
    }));
    const { manager, session } = fakeManager({
      memory: {
        listVoiceCalls: () => calls,
        searchVoiceCalls: () => calls,
        listVoiceCallMessages: () =>
          Array.from({ length: 6 }, (_, index) => ({
            id: `v${index}`,
            channelId: 'c1',
            guildId: 'g1',
            userId: 'u1',
            authorName: 'Juan',
            role: 'user',
            content: `[voz] hablamos del torneo ${long}`,
            createdAt: now - index * 1_000,
            isDm: false,
            surface: 'voice',
          })),
        searchChannelMessages: () => ({
          total: 12,
          messages: Array.from({ length: 12 }, (_, index) => ({
            id: `t${index}`,
            channelId: 'tx-general',
            guildId: 'g1',
            userId: 'u2',
            authorName: 'Ana',
            role: 'user',
            content: `hablamos del equipo ${long}`,
            createdAt: now - index * 1_000,
            isDm: false,
            surface: 'text',
          })),
        }),
      },
    });
    const guild = guildOf(manager);
    addMember(guild, 'u1', 'Juan');
    addMember(guild, 'u2', 'Ana');
    addChannel(guild, 'tx-general', 'general', true);

    const block = callHistory(
      manager,
      session,
      humansOf(guild, ['u1', 'u2']),
      new Set(['c1', 'tx-general']),
      'qué hablamos ayer',
    );

    expect(block.length).toBeGreaterThan(0);
    expect(block.length).toBeLessThanOrEqual(1_800);
  });
});

describe('VoiceManager: memoria del servidor en la llamada', () => {
  it('incluye mensajes, resúmenes y hechos visibles y excluye lo privado', () => {
    const now = Date.now();
    const { manager, session } = fakeManager({
      memory: {
        recentGuildMessages: () => [
          {
            id: 'm1',
            channelId: 'tx-general',
            guildId: 'g1',
            userId: 'u3',
            authorName: 'Ana',
            role: 'user',
            content: 'hola desde general',
            createdAt: now - 60_000,
            isDm: false,
            surface: 'text',
          },
          {
            id: 'm2',
            channelId: 'tx-private',
            guildId: 'g1',
            userId: 'u3',
            authorName: 'Ana',
            role: 'user',
            content: 'secreto privado',
            createdAt: now - 30_000,
            isDm: false,
            surface: 'text',
          },
        ],
        listEpisodes: () => [
          {
            id: 'e1',
            channelId: 'tx-general',
            guildId: 'g1',
            day: '2026-12-10',
            summary: 'Se habló del torneo del sábado',
            topics: ['torneo', 'equipo'],
            messageCount: 12,
            createdAt: now - 86_400_000,
          },
        ],
        listFacts: () => [
          {
            id: 'f1',
            subjectId: 'u1',
            text: 'El torneo es el sábado a las nueve',
            channelId: 'tx-general',
          },
          {
            id: 'f2',
            subjectId: 'u2',
            text: 'A u2 no le gusta el ruido',
            channelId: 'tx-general',
          },
          {
            id: 'f3',
            subjectId: 'u1',
            text: 'Hecho de un canal privado',
            channelId: 'tx-private',
          },
        ],
      },
      social: { canRemember: (userId: string) => userId !== 'u2' },
    });
    const guild = guildOf(manager);
    addMember(guild, 'u1', 'Juan');
    addChannel(guild, 'c1', 'sala', true, false);
    addChannel(guild, 'tx-general', 'general', true);
    addChannel(guild, 'tx-private', 'privado', false);

    const context = buildTextContext(manager, session, '¿cuándo es el torneo?');

    expect(context).toContain('hola desde general');
    expect(context).toContain('Se habló del torneo');
    expect(context).toContain('El torneo es el sábado');
    expect(context).not.toContain('secreto privado');
    expect(context).not.toContain('no le gusta el ruido');
    expect(context).not.toContain('canal privado');
    expect(context.length).toBeLessThanOrEqual(4_200);
  });

  it('no arma contexto sin humanos resolubles en la llamada', () => {
    const { manager, session } = fakeManager({
      users: [],
      memory: {
        recentGuildMessages: () => [
          {
            id: 'm1',
            channelId: 'tx-general',
            guildId: 'g1',
            userId: 'u3',
            authorName: 'Ana',
            role: 'user',
            content: 'hola desde general',
            createdAt: Date.now(),
            isDm: false,
            surface: 'text',
          },
        ],
        listEpisodes: () => [],
        listFacts: () => [],
      },
    });
    const guild = guildOf(manager);
    addChannel(guild, 'tx-general', 'general', true);

    expect(buildTextContext(manager, session, '¿qué pasó?')).toBe('');
  });

  it('cachea las fuentes y las invalida si cambia la audiencia visible', () => {
    let allowPrivate = false;
    let reads = 0;
    const now = Date.now();
    const { manager, session } = fakeManager({
      memory: {
        recentGuildMessages: () => {
          reads += 1;
          return [
            {
              id: 'm1',
              channelId: 'tx-general',
              guildId: 'g1',
              userId: 'u3',
              authorName: 'Ana',
              role: 'user',
              content: 'hola desde general',
              createdAt: now - 60_000,
              isDm: false,
              surface: 'text',
            },
          ];
        },
        listEpisodes: () => [],
        listFacts: () => [],
      },
    });
    const guild = guildOf(manager);
    addMember(guild, 'u1', 'Juan');
    addChannel(guild, 'c1', 'sala', true, false);
    addChannel(guild, 'tx-general', 'general', true);
    guild.channels.cache.set('tx-private', {
      id: 'tx-private',
      name: 'privado',
      type: ChannelType.GuildText,
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => allowPrivate }),
    });

    buildTextContext(manager, session, 'hola');
    buildTextContext(manager, session, 'hola');
    expect(reads).toBe(1);

    // Al hacerse visible un canal nuevo cambia la firma de audiencia: se relee.
    allowPrivate = true;
    buildTextContext(manager, session, 'hola');
    expect(reads).toBe(2);
  });
});
