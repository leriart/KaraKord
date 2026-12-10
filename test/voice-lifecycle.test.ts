import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioPlayerStatus } from '@discordjs/voice';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import {
  VoiceManager,
  isLateVoiceTranscript,
  panoramaDirectMessages,
  transcriptLogPreview,
  voiceInQuietHours,
} from '../src/voice/manager.js';

const voiceMocks = vi.hoisted(() => ({
  joinVoiceChannel: vi.fn(),
  entersState: vi.fn(async () => undefined),
  createAudioResource: vi.fn(() => ({})),
  connections: [] as Array<{
    receiver: { speaking: EventEmitter; subscribe: ReturnType<typeof vi.fn> };
    subscribe: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    handlers: Map<string, () => void>;
  }>,
}));

vi.mock('@discordjs/voice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@discordjs/voice')>();
  return {
    ...actual,
    joinVoiceChannel: voiceMocks.joinVoiceChannel,
    entersState: voiceMocks.entersState,
    createAudioResource: voiceMocks.createAudioResource,
  };
});

function makeConnection() {
  const handlers = new Map<string, () => void>();
  const connection = {
    receiver: { speaking: new EventEmitter(), subscribe: vi.fn() },
    subscribe: vi.fn(),
    destroy: vi.fn(),
    on: vi.fn((event: string, handler: () => void) => {
      handlers.set(event, handler);
      return connection;
    }),
    handlers,
  };
  voiceMocks.connections.push(connection);
  return connection;
}

interface FakeSettings {
  access?: Record<string, unknown>;
  autoJoin?: boolean;
  quietHours?: Record<string, unknown>;
  voice?: Record<string, unknown>;
  social?: Record<string, unknown>;
}

function fakeManager(options: FakeSettings = {}) {
  const guild = {
    id: 'g1',
    name: 'Guild',
    voiceAdapterCreator: {},
    voiceStates: { cache: new Map() },
    members: { cache: new Map() },
    channels: {
      cache: new Map([
        ['c1', { id: 'c1', name: 'General', isVoiceBased: () => true }],
      ]),
    },
    roles: { everyone: {} },
  };
  const client = {
    user: { id: 'bot', username: 'KaraKord' },
    guilds: { cache: new Map([['g1', guild]]) },
  };
  const baseAccess = {
    guildPolicy: 'all',
    guildWhitelist: [],
    dmPolicy: 'all',
    dmWhitelist: [],
    adminUsers: [],
    ownerUsers: [],
  };
  const settings = {
    voice: {
      enabled: true,
      ttsEnabled: false,
      sttEnabled: false,
      maxSessionMinutes: 30,
      idleTimeoutSeconds: 120,
      bargeIn: false,
      streaming: false,
      turnQuietMs: 900,
      dmAnnounce: true,
      ...options.voice,
    },
    humanity: {
      voice: {
        prosody: false,
        soundboard: false,
        music: false,
        followUsers: false,
        autoJoin: options.autoJoin ?? false,
      },
      initiative: { greetings: true },
      relationship: { enabled: false },
    },
    participation: {
      quietHours: options.quietHours ?? {
        enabled: false,
        start: '23:00',
        end: '08:00',
        timezone: 'UTC',
      },
    },
    identity: { name: 'KaraKord', nickname: 'Kara' },
    access: options.access ?? baseAccess,
    memory: { semanticRecall: false, recallTopK: 3, minConfidence: 0.2 },
  };
  const memory = {
    ensureChannel: vi.fn(),
    audit: vi.fn(),
    messagesSince: () => [],
    listFacts: () => [],
    recentMessages: () => [],
    recentGuildMessages: () => [],
    recordMessage: vi.fn(),
    indexText: vi.fn(async () => undefined),
    saveFacts: vi.fn(async () => undefined),
  };
  const manager = new VoiceManager({
    client: client as never,
    brain: {} as never,
    memory: memory as never,
    settings: { get: () => settings } as never,
    cost: { record: () => undefined } as never,
    metrics: new Metrics(),
    logger,
    stt: { enabled: false, streamingEnabled: false } as never,
    tts: { enabled: false } as never,
    config: { stt: {}, voice: {} } as never,
    social: options.social as never,
  });
  return { manager, guild, memory, settings };
}

function fakeSession(guildId = 'g1', channelId = 'c1') {
  const player = Object.assign(new EventEmitter(), {
    state: { status: AudioPlayerStatus.Idle },
    play: vi.fn(),
    stop: vi.fn(),
  });
  const connection = makeConnection();
  return {
    guildId,
    channelId,
    connection,
    player,
    startedAt: Date.now(),
    lastActivityAt: Date.now(),
    bargeTimers: new Map<string, NodeJS.Timeout>(),
    activeUsers: new Set<string>(),
    processing: 0,
    transcribing: 0,
    speechQueue: Promise.resolve(),
    destroyed: false,
    listening: false,
    greetedNames: new Set<string>(),
    speechEpoch: 0,
    timeline: {},
    turnEpoch: 0,
    dmExpectations: new Map<string, number>(),
    bargePartial: new Map<string, string>(),
    bargeVoice: new Map<string, number>(),
    knownNames: new Map(),
    speakingListener: () => undefined,
    speakingEndListener: () => undefined,
  };
}

beforeEach(() => {
  voiceMocks.joinVoiceChannel.mockReset();
  voiceMocks.joinVoiceChannel.mockImplementation(() => makeConnection());
  voiceMocks.entersState.mockReset();
  voiceMocks.entersState.mockImplementation(async () => undefined);
  voiceMocks.connections.length = 0;
});

describe('VoiceManager: un join por guild', () => {
  it('dos joins concurrentes comparten una sola conexión', async () => {
    const { manager, guild } = fakeManager();
    const [first, second] = await Promise.all([
      manager.join(guild as never, 'c1'),
      manager.join(guild as never, 'c1'),
    ]);
    expect(voiceMocks.joinVoiceChannel).toHaveBeenCalledTimes(1);
    expect(first?.channelId).toBe('c1');
    expect(second?.channelId).toBe('c1');
    expect(manager.isConnected('g1')).toBe(true);
    await manager.leaveAll();
  });

  it('un callback de una sesión vieja no tumba la sesión nueva', async () => {
    const { manager } = fakeManager();
    const oldSession = fakeSession();
    const newSession = fakeSession();
    const sessions = (manager as unknown as {
      sessions: Map<string, unknown>;
      leaveSession: (session: unknown) => Promise<boolean>;
    }).sessions;
    sessions.set('g1', newSession);
    const left = await (
      manager as unknown as { leaveSession: (session: unknown) => Promise<boolean> }
    ).leaveSession(oldSession);
    expect(left).toBe(false);
    expect(oldSession.connection.destroy).toHaveBeenCalled();
    expect(newSession.connection.destroy).not.toHaveBeenCalled();
    expect(sessions.get('g1')).toBe(newSession);
  });

  it('rechaza el join en un guild fuera de la allowlist', async () => {
    const { manager, guild } = fakeManager({
      access: {
        guildPolicy: 'whitelist',
        guildWhitelist: ['otro'],
        dmPolicy: 'all',
        dmWhitelist: [],
        adminUsers: [],
        ownerUsers: [],
      },
    });
    await expect(manager.join(guild as never, 'c1')).rejects.toThrow(/no esta autorizado/);
    expect(voiceMocks.joinVoiceChannel).not.toHaveBeenCalled();
  });

  it('el auto-join no entra en horario silencioso', async () => {
    const { manager, guild } = fakeManager({
      autoJoin: true,
      quietHours: { enabled: true, start: '00:00', end: '23:59', timezone: 'UTC' },
      social: { canProactive: () => true },
    });
    const join = vi.spyOn(manager, 'join');
    await (
      manager as unknown as {
        maybeAutoJoin: (
          guildId: string,
          oldState: Record<string, unknown>,
          newState: Record<string, unknown>,
        ) => Promise<void>;
      }
    ).maybeAutoJoin('g1', { guild: { id: 'g1' }, channelId: null, id: 'u1' }, {
      guild: { id: 'g1' },
      channelId: 'c1',
      id: 'u1',
      member: { id: 'u1', user: { bot: false } },
    });
    expect(join).not.toHaveBeenCalled();
    expect(voiceMocks.joinVoiceChannel).not.toHaveBeenCalled();
    expect(guild.channels.cache.has('c1')).toBe(true);
  });
});

describe('políticas puras de voz', () => {
  it('detecta el horario silencioso', () => {
    const quiet = { enabled: true, start: '23:00', end: '08:00', timezone: 'UTC' };
    expect(voiceInQuietHours(quiet, new Date('2026-01-01T23:30:00Z'))).toBe(true);
    expect(voiceInQuietHours(quiet, new Date('2026-01-01T03:00:00Z'))).toBe(true);
    expect(voiceInQuietHours(quiet, new Date('2026-01-01T12:00:00Z'))).toBe(false);
    expect(voiceInQuietHours({ ...quiet, enabled: false }, new Date('2026-01-01T23:30:00Z'))).toBe(
      false,
    );
  });

  it('solo descarta transcripciones realmente tardías según si van dirigidas', () => {
    const endedAt = 1_000;
    // Turno no dirigido: el comentario espontáneo pierde el momento a los 8 s.
    expect(isLateVoiceTranscript(endedAt, endedAt + 8_000, false)).toBe(false);
    expect(isLateVoiceTranscript(endedAt, endedAt + 8_500, false)).toBe(true);
    // Turno dirigido al bot: conserva un margen amplio para el STT por lotes.
    expect(isLateVoiceTranscript(endedAt, endedAt + 8_500, true)).toBe(false);
    expect(isLateVoiceTranscript(endedAt, endedAt + 44_000, true)).toBe(false);
    expect(isLateVoiceTranscript(endedAt, endedAt + 45_500, true)).toBe(true);
    expect(isLateVoiceTranscript(endedAt, Number.NaN)).toBe(false);
  });

  it('oculta los MD del panorama cuando hay más de un humano', () => {
    expect(panoramaDirectMessages(1, 4)).toBe(4);
    expect(panoramaDirectMessages(2, 4)).toBe(0);
    expect(panoramaDirectMessages(0, 3)).toBe(3);
  });

  it('el rescate VAD tolera no tener transcripción en vivo', () => {
    expect(transcriptLogPreview(null)).toBeUndefined();
    expect(transcriptLogPreview(undefined)).toBeUndefined();
    expect(transcriptLogPreview({ text: '  hola  ' })).toBe('hola');
  });
});

describe('VoiceManager: reproducción en llamada', () => {
  it('al vencer el timeout limpia listeners y detiene el audio', async () => {
    const { manager } = fakeManager();
    const session = fakeSession();
    const play = (
      manager as unknown as {
        playResourceAndWait: (
          session: unknown,
          path: string,
          durationMs: number,
          timeoutMs?: number,
        ) => Promise<void>;
      }
    ).playResourceAndWait.bind(manager);
    await expect(play(session, '/tmp/audio.ogg', 0, 5)).rejects.toThrow(/excedio/);
    expect(session.player.stop).toHaveBeenCalledWith(true);
    expect(session.player.listenerCount(AudioPlayerStatus.Idle)).toBe(0);
    expect(session.player.listenerCount('error')).toBe(0);
  });
});
