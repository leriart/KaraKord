import { ChannelType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { looksLikeVoiceToolRequest, VoiceManager } from '../src/voice/manager.js';
import { VoiceTimeline } from '../src/voice/timeline.js';

function fakeManager(
  options: {
    brain?: unknown;
    judgeBrain?: unknown;
    access?: Record<string, unknown>;
    users?: string[];
    memory?: Record<string, unknown>;
    social?: unknown;
  } = {},
): {
  manager: VoiceManager;
  session: {
    guildId: string;
    channelId: string;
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
    voiceStates: {
      cache: new Map(users.map((id) => [id, { id, channelId: 'c1' }])),
    },
    members: { cache: new Map() },
    channels: { cache: new Map() },
  };
  const client = {
    user: { id: 'bot', username: 'KaraKord' },
    guilds: { cache: new Map([['g1', guild]]) },
  };
  const manager = new VoiceManager({
    client: client as never,
    brain: (options.brain ?? {}) as never,
    judgeBrain: options.judgeBrain as never,
    memory: { listFacts: () => [], listChannels: () => [], ...options.memory } as never,
    social: options.social as never,
    settings: {
      get: () => ({
        voice: { dmAnnounce: true, ttsEnabled: true },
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
    destroyed: false,
    timeline: new VoiceTimeline(),
    dmExpectations: new Map<string, number>(),
    knownNames: new Map(),
    bargeTimers: new Map(),
    transcribing: 0,
    turnEpoch: 0,
  };
  (manager as unknown as { sessions: Map<string, unknown> }).sessions.set('g1', session);
  return { manager, session };
}

describe('VoiceManager: puente de MD y expectativa', () => {
  it('detecta los turnos que pueden necesitar herramientas', () => {
    expect(looksLikeVoiceToolRequest('busca el precio del dólar')).toBe(true);
    expect(looksLikeVoiceToolRequest('mándame un sticker')).toBe(true);
    expect(looksLikeVoiceToolRequest('https://example.com')).toBe(true);
    expect(looksLikeVoiceToolRequest('¿cómo estás?')).toBe(false);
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
