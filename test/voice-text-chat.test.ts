import { ChannelType, Routes, type Message } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import type { ChatRequest } from '../src/brain/types.js';
import { logger } from '../src/logger.js';
import { Metrics } from '../src/observability/metrics.js';
import { VoiceManager } from '../src/voice/manager.js';
import { VoiceTimeline } from '../src/voice/timeline.js';

interface HarnessOptions {
  canRemember?: boolean;
  ttsEnabled?: boolean;
  authorInVoice?: boolean;
  withSend?: boolean;
  restFails?: boolean;
}

/**
 * Doble mínimo de una llamada: sesión ya instalada, guild con el autor en el
 * VC y un mensaje escrito en el chat de ese mismo canal de voz.
 */
function makeHarness(options: HarnessOptions = {}) {
  const canRemember = options.canRemember ?? true;
  const ttsEnabled = options.ttsEnabled ?? true;
  const authorInVoice = options.authorInVoice ?? true;
  const withSend = options.withSend ?? true;
  const send = vi.fn(async () => ({ id: 'sent' }));
  const restPost = options.restFails
    ? vi.fn(async () => {
        throw new Error('rest caído');
      })
    : vi.fn(async () => ({ id: 'rest' }));

  const author = {
    id: 'u1',
    username: 'juan',
    globalName: 'Juan',
    bot: false,
  };
  const member = { id: 'u1', displayName: 'Juan', user: author };
  const voiceChannel = { id: 'c1', name: 'sala', type: ChannelType.GuildVoice };
  const guild = {
    id: 'g1',
    name: 'Guild',
    voiceStates: {
      cache: new Map<string, unknown>(
        authorInVoice ? [['u1', { id: 'u1', channelId: 'c1', member }]] : [],
      ),
    },
    members: { cache: new Map<string, unknown>([['u1', member]]) },
    channels: { cache: new Map<string, unknown>([['c1', voiceChannel]]) },
  };
  const channel = {
    id: 'c1',
    name: 'sala',
    type: ChannelType.GuildVoice,
    ...(withSend ? { send } : {}),
  };

  const makeMessage = (
    content = 'hola desde el chat',
    id = 'm1',
    channelId = 'c1',
  ): Message =>
    ({
      id,
      content,
      channelId,
      guildId: 'g1',
      createdTimestamp: Date.now(),
      system: false,
      author,
      member,
      channel,
      attachments: new Map(),
      inGuild: () => true,
      guild,
    }) as unknown as Message;

  const timeline = new VoiceTimeline();
  const session = {
    guildId: 'g1',
    channelId: 'c1',
    startedAt: Date.now(),
    callId: 'vc:g1:test',
    callParticipants: new Map<string, string>(),
    destroyed: false,
    processing: 0,
    transcribing: 0,
    activeUsers: new Set<string>(),
    listening: true,
    speechEpoch: 0,
    turnEpoch: 0,
    timeline,
    dmExpectations: new Map<string, number>(),
    knownNames: new Map(),
    bargeTimers: new Map(),
    bargePartial: new Map(),
    bargeVoice: new Map(),
    bargeLevel: new Map(),
    recentSpoken: [] as string[],
    recentChunks: [] as string[],
    turnsSinceSummary: 0,
    summarizing: false,
    speechQueue: Promise.resolve(),
    textTurnQueue: Promise.resolve(),
    player: { state: { status: 'idle' } },
    connection: {
      receiver: { speaking: { off: vi.fn() } },
      destroy: vi.fn(),
    },
  };

  const brainReply = (text: string) => ({
    text,
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    latencyMs: 1,
    model: 'fake',
    streamed: false,
    toolCalls: [],
  });
  const brain = {
    chat: vi.fn(async (_request: ChatRequest) => brainReply('Hola desde el chat')),
    stream: vi.fn(),
  };
  const memory = {
    ensureChannel: vi.fn(),
    audit: vi.fn(),
    upsertVoiceCall: vi.fn(),
    finishVoiceCall: vi.fn(),
    messagesSince: vi.fn(() => []),
    recordMessage: vi.fn(() => true),
    indexText: vi.fn(async () => undefined),
    recentMessages: vi.fn(() => []),
    recentGuildMessages: vi.fn(() => []),
    listChannels: vi.fn(() => []),
    listEpisodes: vi.fn(() => []),
    listFacts: vi.fn(() => []),
    listVoiceCalls: vi.fn(() => []),
    searchVoiceCalls: vi.fn(() => []),
    listVoiceCallMessages: vi.fn(() => []),
    searchChannelMessages: vi.fn(() => []),
    recentDmMessages: vi.fn(() => []),
    listGlobalFacts: vi.fn(() => []),
    searchLegacyNotes: vi.fn(() => []),
    getChannel: vi.fn(() => undefined),
  };
  const social = {
    canRemember: vi.fn(() => canRemember),
    canRememberGlobally: vi.fn(() => canRemember),
    getProfileForContext: vi.fn(() => null),
    getRelationshipForContext: vi.fn(() => null),
    listOpenCommitments: vi.fn(() => []),
    listJokes: vi.fn(() => []),
  };
  const settings = {
    get: () => ({
      voice: {
        enabled: true,
        ttsEnabled,
        dmAnnounce: true,
        maxSessionMinutes: 30,
        idleTimeoutSeconds: 120,
        bargeIn: false,
        streaming: false,
        turnQuietMs: 900,
        prosody: false,
      },
      agent: { enabled: false, maxSteps: 3, maxMessagesPerRun: 1 },
      identity: { name: 'KaraKord', language: 'es', tone: 'natural' },
      participation: { quietHours: { timezone: 'UTC' } },
      access: {
        guildPolicy: 'all',
        guildWhitelist: [],
        dmPolicy: 'all',
        dmWhitelist: [],
        adminUsers: [],
        ownerUsers: [],
      },
      humanity: {
        disclosure: { honestWhenAsked: true, discloseProactively: false, message: 'Soy un bot.' },
        voice: { prosody: false },
      },
      behavior: { paused: false },
      memory: { semanticRecall: false, recallTopK: 3, minConfidence: 0.5 },
    }),
  };
  const cost = { record: vi.fn() };

  const manager = new VoiceManager({
    client: {
      user: { id: 'bot', username: 'KaraKord' },
      guilds: { cache: new Map([['g1', guild]]) },
      rest: { post: restPost },
    } as never,
    brain: brain as never,
    memory: memory as never,
    social: social as never,
    settings: settings as never,
    cost: cost as never,
    metrics: new Metrics(),
    logger,
    stt: { enabled: false } as never,
    tts: { enabled: ttsEnabled } as never,
    config: { karakord: { timezone: 'UTC' } } as never,
  });
  (manager as unknown as { sessions: Map<string, unknown> }).sessions.set('g1', session);

  return {
    manager,
    session,
    timeline,
    guild,
    brain,
    memory,
    social,
    cost,
    send,
    restPost,
    makeMessage,
    brainReply,
  };
}

describe('VoiceManager: chat de texto dentro de la llamada', () => {
  it('responde en voz y publica el texto a una persona presente en el VC', async () => {
    const h = makeHarness();
    const speak = vi.spyOn(h.manager, 'speakText').mockResolvedValue(true);

    const handled = await h.manager.handleTextMessage(h.makeMessage());

    expect(handled).toBe(true);
    expect(h.memory.recordMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'm1',
        channelId: 'c1',
        role: 'user',
        surface: 'voice',
        content: '[chat] hola desde el chat',
        createdAt: expect.any(Number),
      }),
    );
    expect(h.brain.chat).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledWith('g1', 'Hola desde el chat', 'warm');
    expect(h.send).toHaveBeenCalledWith({
      content: 'Hola desde el chat',
      allowedMentions: { parse: [] },
    });
    const turns = h.timeline.recentTurns(10);
    expect(turns.some((turn) => turn.kind === 'text' && turn.addressed === true)).toBe(true);
    expect(turns.some((turn) => turn.role === 'bot')).toBe(true);
    expect(h.memory.recordMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'assistant', surface: 'voice' }),
    );
  });

  it('ignora el mensaje de alguien que no está en el VC', async () => {
    const h = makeHarness({ authorInVoice: false });
    const speak = vi.spyOn(h.manager, 'speakText').mockResolvedValue(true);

    const handled = await h.manager.handleTextMessage(h.makeMessage());

    expect(handled).toBe(false);
    expect(h.memory.recordMessage).not.toHaveBeenCalled();
    expect(h.brain.chat).not.toHaveBeenCalled();
    expect(speak).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it('ignora un mensaje en otro canal que el VC de la sesión', async () => {
    const h = makeHarness();
    const speak = vi.spyOn(h.manager, 'speakText').mockResolvedValue(true);

    const handled = await h.manager.handleTextMessage(h.makeMessage('hola', 'm2', 'c2'));

    expect(handled).toBe(false);
    expect(h.brain.chat).not.toHaveBeenCalled();
    expect(speak).not.toHaveBeenCalled();
  });

  it('sin TTS publica el texto y no lanza', async () => {
    const h = makeHarness({ ttsEnabled: false });
    const speak = vi.spyOn(h.manager, 'speakText').mockResolvedValue(true);

    await expect(h.manager.handleTextMessage(h.makeMessage())).resolves.toBe(true);

    expect(speak).not.toHaveBeenCalled();
    expect(h.send).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Hola desde el chat' }),
    );
    expect(h.memory.recordMessage).toHaveBeenCalled();
  });

  it('procesa dos mensajes seguidos en orden, sin solaparse', async () => {
    const h = makeHarness();
    const events: string[] = [];
    let releaseFirst: (() => void) | undefined;
    h.brain.chat.mockImplementation(async (request: { messages: Array<{ content: string }> }) => {
      const last = request.messages[request.messages.length - 1]?.content ?? '';
      const label = last.includes('uno') ? 'uno' : 'dos';
      events.push(`start:${label}`);
      if (label === 'uno') {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      events.push(`end:${label}`);
      return h.brainReply(label === 'uno' ? 'primera' : 'segunda');
    });
    const speak = vi.spyOn(h.manager, 'speakText').mockResolvedValue(true);

    const first = h.manager.handleTextMessage(h.makeMessage('mensaje uno', 'm1'));
    const second = h.manager.handleTextMessage(h.makeMessage('mensaje dos', 'm2'));
    await vi.waitFor(() => expect(events).toEqual(['start:uno']));
    releaseFirst?.();
    await Promise.all([first, second]);

    expect(events).toEqual(['start:uno', 'end:uno', 'start:dos', 'end:dos']);
    expect(speak.mock.calls.map((call) => call[1])).toEqual(['primera', 'segunda']);
  });

  it('sin consentimiento contesta, pero no guarda mensaje ni respuesta', async () => {
    const h = makeHarness({ canRemember: false });
    const speak = vi.spyOn(h.manager, 'speakText').mockResolvedValue(true);

    const handled = await h.manager.handleTextMessage(h.makeMessage());

    expect(handled).toBe(true);
    expect(h.memory.recordMessage).not.toHaveBeenCalled();
    expect(h.memory.indexText).not.toHaveBeenCalled();
    expect(speak).toHaveBeenCalledWith('g1', 'Hola desde el chat', 'warm');
    expect(h.send).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Hola desde el chat' }),
    );
  });

  it('sale del VC después de publicar el texto si la respuesta trae [[leave]]', async () => {
    const h = makeHarness();
    h.brain.chat.mockResolvedValue(h.brainReply('Listo, me voy. [[leave]]'));
    const speak = vi.spyOn(h.manager, 'speakText').mockResolvedValue(true);
    const leave = vi.spyOn(h.manager, 'leave').mockResolvedValue(true);

    const handled = await h.manager.handleTextMessage(h.makeMessage());

    expect(handled).toBe(true);
    expect(speak).toHaveBeenCalledWith('g1', 'Listo, me voy.', 'warm');
    expect(h.send).toHaveBeenCalledWith({
      content: 'Listo, me voy.',
      allowedMentions: { parse: [] },
    });
    expect(leave).toHaveBeenCalledWith('g1');
  });

  it('publica por REST cuando el canal de voz no expone send', async () => {
    const h = makeHarness({ withSend: false });
    vi.spyOn(h.manager, 'speakText').mockResolvedValue(true);

    const handled = await h.manager.handleTextMessage(h.makeMessage());

    expect(handled).toBe(true);
    expect(h.restPost).toHaveBeenCalledWith(Routes.channelMessages('c1'), {
      body: { content: 'Hola desde el chat', allowed_mentions: { parse: [] } },
    });
  });

  it('si send y REST fallan, la voz sigue y el turno no lanza', async () => {
    const h = makeHarness({ withSend: false, restFails: true });
    const speak = vi.spyOn(h.manager, 'speakText').mockResolvedValue(true);

    await expect(h.manager.handleTextMessage(h.makeMessage())).resolves.toBe(true);

    expect(h.restPost).toHaveBeenCalled();
    expect(speak).toHaveBeenCalledWith('g1', 'Hola desde el chat', 'warm');
  });
});
