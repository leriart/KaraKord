import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { AudioPlayerStatus } from '@discordjs/voice';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { VoiceManager } from '../src/voice/manager.js';
import { AsyncTextQueue } from '../src/voice/stream.js';
import { VoiceTimeline } from '../src/voice/timeline.js';

const voiceMocks = vi.hoisted(() => ({
  entersState: vi.fn(async () => undefined),
  createAudioResource: vi.fn(() => ({})),
}));

vi.mock('@discordjs/voice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@discordjs/voice')>();
  return {
    ...actual,
    entersState: voiceMocks.entersState,
    createAudioResource: voiceMocks.createAudioResource,
  };
});

type ChatReply = { text: string; usage: { promptTokens: number; completionTokens: number; totalTokens: number }; latencyMs: number; model: string; streamed: boolean };

function fakeManager(options: { reply?: string } = {}): {
  manager: VoiceManager;
  session: Record<string, unknown> & { timeline: VoiceTimeline };
  clock: { synthesis: number; playbackEnded: number };
  chat: ReturnType<typeof vi.fn>;
} {
  const clock = { synthesis: 0, playbackEnded: 0 };
  const guild = {
    id: 'g1',
    name: 'Guild',
    voiceStates: { cache: new Map([['u1', { id: 'u1', channelId: 'c1' }]]) },
    members: { cache: new Map() },
    channels: {
      cache: new Map([['c1', { id: 'c1', name: 'General', isVoiceBased: () => true }]]),
    },
    roles: { everyone: {} },
  };
  const client = {
    user: { id: 'bot', username: 'KaraKord' },
    guilds: { cache: new Map([['g1', guild]]) },
  };
  const settings = {
    voice: {
      enabled: true,
      ttsEnabled: true,
      sttEnabled: false,
      maxSessionMinutes: 30,
      idleTimeoutSeconds: 120,
      bargeIn: false,
      streaming: false,
      turnQuietMs: 900,
      dmAnnounce: true,
    },
    humanity: {
      voice: {
        prosody: false,
        soundboard: false,
        music: false,
        followUsers: false,
      },
      initiative: { greetings: true },
      relationship: { enabled: false },
    },
    participation: {
      quietHours: { enabled: false, start: '23:00', end: '08:00', timezone: 'UTC' },
    },
    identity: { name: 'KaraKord', nickname: 'Kara' },
    access: {
      guildPolicy: 'all',
      guildWhitelist: [],
      dmPolicy: 'all',
      dmWhitelist: [],
      adminUsers: [],
      ownerUsers: [],
    },
    memory: { semanticRecall: false, recallTopK: 3, minConfidence: 0.2 },
    connections: { ai: { model: 'fake' } },
  };
  const chat = vi.fn(
    async (): Promise<ChatReply> => ({
      text:
        options.reply ?? '{"speak":true,"text":"La verdad es que no lo sé."}',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      latencyMs: 1,
      model: 'fake',
      streamed: false,
    }),
  );
  const memory = {
    ensureChannel: vi.fn(),
    audit: vi.fn(),
    recordMessage: vi.fn(),
    indexText: vi.fn(async () => undefined),
    listFacts: () => [],
    recentMessages: () => [],
    recentVoiceMessages: () => [],
  };
  const manager = new VoiceManager({
    client: client as never,
    brain: { chat } as never,
    memory: memory as never,
    settings: { get: () => settings } as never,
    cost: { record: () => undefined } as never,
    metrics: new Metrics(),
    logger,
    stt: { enabled: false, streamingEnabled: false } as never,
    tts: {
      enabled: true,
      synthesize: vi.fn(async () => {
        clock.synthesis = Date.now();
        return {
          path: '/tmp/voice-test.ogg',
          durationMs: 10,
          voiceMessage: true,
          provider: 'test',
          cached: false,
        };
      }),
    } as never,
    config: { stt: {}, voice: {} } as never,
  });

  const player = Object.assign(new EventEmitter(), {
    state: { status: AudioPlayerStatus.Idle },
    play: vi.fn(() => {
      setTimeout(() => {
        clock.playbackEnded = Date.now();
        player.emit(AudioPlayerStatus.Idle);
      }, 60);
    }),
    stop: vi.fn(),
  });
  const session = {
    guildId: 'g1',
    channelId: 'c1',
    connection: {},
    player,
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    bargeTimers: new Map<string, NodeJS.Timeout>(),
    activeUsers: new Set<string>(),
    processing: 0,
    transcribing: 0,
    speechQueue: Promise.resolve(),
    destroyed: false,
    listening: true,
    greetedNames: new Set<string>(),
    speechEpoch: 0,
    timeline: new VoiceTimeline(),
    turnEpoch: 0,
    dmExpectations: new Map<string, number>(),
    bargePartial: new Map<string, string>(),
    bargeVoice: new Map<string, number>(),
    bargeLevel: new Map<string, number>(),
    knownNames: new Map(),
    recentSpoken: [] as string[],
    recentChunks: [] as string[],
    turnsSinceSummary: 0,
    summarizing: false,
    speakingListener: () => undefined,
    speakingEndListener: () => undefined,
  };
  (manager as unknown as { sessions: Map<string, unknown> }).sessions.set('g1', session);
  return { manager, session, clock, chat };
}

describe('VoiceManager: ventana de eco anclada a la reproducción', () => {
  it('fija lastPlaybackText y lastPlaybackAt al terminar el audio, no al sintetizar', async () => {
    const { manager, session, clock } = fakeManager();
    const text = 'La verdad es que no lo sé.';
    const startedAt = Date.now();
    const played = await manager.speakText('g1', text, 'warm');
    expect(played).toBe(true);
    expect(session.lastPlaybackText).toBe(text);
    expect(session.lastPlaybackAt as number).toBeGreaterThanOrEqual(clock.playbackEnded);
    // La síntesis ocurrió al principio; la reproducción duró ~60 ms.
    expect(clock.synthesis).toBeGreaterThanOrEqual(startedAt);
    expect((session.lastPlaybackAt as number) - clock.synthesis).toBeGreaterThanOrEqual(40);
    expect(session.playingText).toBeUndefined();
  });

  it('un turno que pide repetir no se descarta por looksRepeated', () => {
    const { manager, session } = fakeManager();
    session.recentSpoken = ['La verdad es que no lo sé.'];
    const skips = (
      manager as unknown as {
        skipsRepeatedReply: (
          session: unknown,
          query: string,
          text: string,
        ) => boolean;
      }
    ).skipsRepeatedReply.bind(manager);
    expect(skips(session, 'repítelo', 'La verdad es que no lo sé.')).toBe(false);
    expect(skips(session, '¿qué tal?', 'La verdad es que no lo sé.')).toBe(true);
  });

  it('al pedir repetir reinicia los trozos previos pero mantiene el filtro interno', () => {
    const { manager, session } = fakeManager();
    session.recentChunks = ['La respuesta completa de antes, que ya se dijo.'];
    const prepare = (
      manager as unknown as {
        prepareRepeatRequest: (session: unknown, query: string) => boolean;
      }
    ).prepareRepeatRequest.bind(manager);
    expect(prepare(session, 'otra vez, no te oí')).toBe(true);
    expect(session.recentChunks).toEqual([]);
    const enqueue = (
      manager as unknown as {
        enqueueSpeechChunk: (
          session: unknown,
          queue: AsyncTextQueue,
          chunk: string,
        ) => void;
      }
    ).enqueueSpeechChunk.bind(manager);
    const queue = new AsyncTextQueue();
    enqueue(session, queue, 'La verdad es que no lo sé.');
    enqueue(session, queue, 'la verdad es que no lo se');
    expect(session.recentChunks).toEqual(['La verdad es que no lo sé.']);
  });

  it('sin petición de repetir conserva los trozos previos', () => {
    const { manager, session } = fakeManager();
    session.recentChunks = ['La respuesta anterior.'];
    const prepare = (
      manager as unknown as {
        prepareRepeatRequest: (session: unknown, query: string) => boolean;
      }
    ).prepareRepeatRequest.bind(manager);
    expect(prepare(session, '¿qué tal?')).toBe(false);
    expect(session.recentChunks).toEqual(['La respuesta anterior.']);
  });

  it('romper el silencio no habla si el comentario repite lo último dicho', async () => {
    const { manager, session } = fakeManager();
    session.recentSpoken = ['La verdad es que no lo sé.'];
    session.timeline.recordTurn({
      speakerId: 'u1',
      speakerName: 'Ana',
      text: 'hola',
      startedAt: Date.now() - 20_000,
      endedAt: Date.now() - 15_000,
      role: 'human',
    });
    const speakText = vi.spyOn(manager, 'speakText');
    await (
      manager as unknown as {
        breakSilence: (session: unknown) => Promise<void>;
      }
    ).breakSilence(session);
    expect(speakText).not.toHaveBeenCalled();
  });

  it('romper el silencio habla y registra el texto cuando el comentario es nuevo', async () => {
    const { manager, session } = fakeManager({
      reply: '{"speak":true,"text":"Se quedaron pensando en lo del viaje."}',
    });
    session.timeline.recordTurn({
      speakerId: 'u1',
      speakerName: 'Ana',
      text: 'hola',
      startedAt: Date.now() - 20_000,
      endedAt: Date.now() - 15_000,
      role: 'human',
    });
    const speakText = vi
      .spyOn(manager, 'speakText')
      .mockResolvedValueOnce(true);
    await (
      manager as unknown as {
        breakSilence: (session: unknown) => Promise<void>;
      }
    ).breakSilence(session);
    expect(speakText).toHaveBeenCalledWith(
      'g1',
      'Se quedaron pensando en lo del viaje.',
      'warm',
      1.05,
    );
    expect(session.lastSpokenText).toBe('Se quedaron pensando en lo del viaje.');
  });
});
