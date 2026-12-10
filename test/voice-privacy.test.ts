import { describe, expect, it, vi } from 'vitest';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { memoryRevocationRequested } from '../src/memory/consent.js';
import { VoiceManager, voiceTurnAllowedInMemory } from '../src/voice/manager.js';
import { VoiceTimeline } from '../src/voice/timeline.js';

function allowAll() {
  return {
    guildPolicy: 'all',
    guildWhitelist: [],
    dmPolicy: 'all',
    dmWhitelist: [],
    adminUsers: [],
    ownerUsers: [],
  };
}

function buildManager(options: {
  social?: Record<string, unknown>;
  memory?: Record<string, unknown>;
} = {}) {
  const memory: Record<string, ReturnType<typeof vi.fn>> = {
    setUserNotes: vi.fn(),
    listFacts: vi.fn(() => []),
    deleteFact: vi.fn(),
    recentMessages: vi.fn(() => []),
    recentGuildMessages: vi.fn(() => []),
    listChannels: vi.fn(() => []),
    recordMessage: vi.fn(),
    indexText: vi.fn(async () => undefined),
    saveFacts: vi.fn(async () => undefined),
    deleteMessage: vi.fn(),
    audit: vi.fn(),
    listGlobalFacts: vi.fn(() => []),
    getChannel: vi.fn(() => null),
    getMood: vi.fn(),
    ...(options.memory as Record<string, ReturnType<typeof vi.fn>> | undefined),
  };
  const manager = new VoiceManager({
    client: { user: { id: 'bot' }, guilds: { cache: new Map() } } as never,
    brain: {} as never,
    memory: memory as never,
    settings: {
      get: () => ({
        identity: { name: 'KaraKord' },
        humanity: { voice: { autoJoin: false } },
        participation: { quietHours: { enabled: false } },
        access: allowAll(),
        voice: { enabled: true, ttsEnabled: false, sttEnabled: false },
      }),
    } as never,
    cost: { record: () => undefined } as never,
    metrics: new Metrics(),
    logger,
    stt: { enabled: false } as never,
    tts: { enabled: false } as never,
    config: {} as never,
    social: options.social as never,
  });
  return { manager, memory };
}

describe('consentimiento de memoria en voz', () => {
  it('detecta las mismas revocaciones que el flujo de texto', () => {
    for (const text of [
      'no me guardes esto',
      'no quiero que me recuerdes',
      'no hace falta que me memorices',
      'olvídame',
      'olvida lo que sabes de mí',
      'borra mis datos',
      'forget everything',
    ]) {
      expect(memoryRevocationRequested(text), text).toBe(true);
    }
    for (const text of [
      '',
      'guardá esto para después',
      'no te olvides de comprar pan',
      'me olvidé las llaves',
      'borra la pizarra',
      'olvídalo',
      'olvida eso, no importa',
    ]) {
      expect(memoryRevocationRequested(text), text).toBe(false);
    }
  });

  it('retira el consentimiento sin borrar lo ya guardado', () => {
    const social = {
      deleteProfile: vi.fn(),
      upsertProfile: vi.fn(),
    };
    const { manager, memory } = buildManager({ social });
    const session = { guildId: 'g1', channelId: 'c1' };
    (
      manager as unknown as {
        revokeVoiceMemory: (session: unknown, userId: string) => void;
      }
    ).revokeVoiceMemory(session, 'u1');

    expect(social.upsertProfile).toHaveBeenCalledWith({
      userId: 'u1',
      guildId: 'g1',
      memoryConsent: false,
    });
    expect(social.deleteProfile).not.toHaveBeenCalled();
    expect(memory.deleteFact).not.toHaveBeenCalled();
    expect(memory.deleteMessage).not.toHaveBeenCalled();
    expect(memory.audit).toHaveBeenCalled();
  });

  it('no persiste un turno revocado o sin consentimiento', () => {
    expect(voiceTurnAllowedInMemory({ revoked: false, canRemember: true })).toBe(true);
    expect(voiceTurnAllowedInMemory({ revoked: true, canRemember: true })).toBe(false);
    expect(voiceTurnAllowedInMemory({ revoked: false, canRemember: false })).toBe(false);
  });

  it('no inyecta hechos ni perfil de quien no consintió en el contexto de llamada', () => {
    const social = {
      canRemember: vi.fn(() => false),
      getProfileForContext: vi.fn(() => ({
        interests: ['su hobby privado'],
      })),
    };
    const { manager, memory } = buildManager({ social });
    memory.listFacts = vi.fn(() => [
      { id: 'f1', subjectId: 'u1', text: 'dato privado de u1' },
    ]);
    const guild = {
      name: 'Guild',
      voiceStates: {
        cache: new Map([['u1', { id: 'u1', channelId: 'c1' }]]),
      },
      members: {
        cache: new Map([
          ['u1', { id: 'u1', displayName: 'Ana', user: { username: 'Ana', bot: false } }],
        ]),
      },
      channels: { cache: new Map([['c1', { id: 'c1', name: 'Voz' }]]) },
    };
    const session = {
      guildId: 'g1',
      channelId: 'c1',
      knownNames: new Map(),
      timeline: { activeSpeakers: () => [] },
    };
    const context = (
      manager as unknown as {
        buildCallContext: (session: unknown, guild: unknown, speakerId: string) => string;
      }
    ).buildCallContext(session, guild, 'u1');
    expect(context).not.toContain('dato privado de u1');
    expect(context).not.toContain('su hobby privado');

    social.canRemember.mockReturnValue(true);
    memory.listFacts = vi.fn(() => [
      { id: 'f1', subjectId: 'u1', text: 'dato privado de u1' },
    ]);
    const allowed = (
      manager as unknown as {
        buildCallContext: (session: unknown, guild: unknown, speakerId: string) => string;
      }
    ).buildCallContext(session, guild, 'u1');
    expect(allowed).toContain('dato privado de u1');
  });

  it('solo inyecta canales de texto que todos los presentes pueden ver', () => {
    const { manager, memory } = buildManager();
    const everyone = { id: 'everyone' };
    const canView = { has: (flag: bigint) => flag === PermissionFlagsBits.ViewChannel };
    const cannotView = { has: () => false };
    memory.recentGuildMessages = vi.fn(() => [
      {
        id: 'msg-public',
        channelId: 'visible',
        userId: 'u1',
        role: 'user',
        content: 'mensaje visible',
      },
      {
        id: 'msg-private',
        channelId: 'private',
        userId: 'u2',
        role: 'user',
        content: 'secreto de canal privado',
      },
      {
        id: 'msg-unresolved',
        channelId: 'fantasma',
        userId: 'u2',
        role: 'user',
        content: 'canal sin resolver',
      },
    ]);
    const guild = {
      id: 'g1',
      roles: { everyone },
      voiceStates: {
        cache: new Map([
          ['u1', { id: 'u1', channelId: 'c1', member: { id: 'u1', user: { bot: false } } }],
          ['u2', { id: 'u2', channelId: 'c1', member: { id: 'u2', user: { bot: false } } }],
        ]),
      },
      members: { cache: new Map() },
      channels: {
        cache: new Map<string, unknown>([
          [
            'visible',
            {
              id: 'visible',
              type: ChannelType.GuildText,
              name: 'visible',
              permissionsFor: () => canView,
            },
          ],
          [
            'private',
            {
              id: 'private',
              type: ChannelType.GuildText,
              name: 'private',
              permissionsFor: (member: { id: string }) =>
                member.id === 'u2' ? cannotView : canView,
            },
          ],
        ]),
      },
    };
    const deps = (manager as unknown as { deps: { client: { guilds: { cache: Map<string, unknown> } } } })
      .deps;
    deps.client.guilds.cache.set('g1', guild);
    const session = { guildId: 'g1', channelId: 'c1' };
    const context = (
      manager as unknown as {
        buildTextChannelsContext: (session: unknown) => string;
      }
    ).buildTextChannelsContext(session);
    expect(context).toContain('mensaje visible');
    expect(context).not.toContain('secreto de canal privado');
    expect(context).not.toContain('canal sin resolver');
  });

  it('con una sola persona usa los canales de texto que esa persona ve', () => {
    const { manager, memory } = buildManager();
    memory.listChannels = vi.fn(() => [{ id: 'off-topic', policy: 'off' }]);
    const canView = { has: (flag: bigint) => flag === PermissionFlagsBits.ViewChannel };
    const cannotView = { has: () => false };
    const guild = {
      id: 'g1',
      roles: { everyone: { id: 'everyone' } },
      voiceStates: {
        cache: new Map([
          ['u1', { id: 'u1', channelId: 'c1', member: { id: 'u1', user: { bot: false } } }],
        ]),
      },
      members: { cache: new Map() },
      channels: {
        cache: new Map<string, unknown>([
          ['solo-ana', { id: 'solo-ana', isTextBased: () => true, permissionsFor: () => canView }],
          ['ajeno', { id: 'ajeno', isTextBased: () => true, permissionsFor: () => cannotView }],
          ['off-topic', { id: 'off-topic', isTextBased: () => true, permissionsFor: () => canView }],
        ]),
      },
    };
    const deps = (
      manager as unknown as { deps: { client: { guilds: { cache: Map<string, unknown> } } } }
    ).deps;
    deps.client.guilds.cache.set('g1', guild);
    const session = { guildId: 'g1', channelId: 'c1' };
    const visible = (
      manager as unknown as {
        textChannelsVisibleToPresentHumans: (
          session: unknown,
          guild: unknown,
          humans: unknown[],
        ) => Set<string> | undefined;
      }
    ).textChannelsVisibleToPresentHumans(session, guild, [{ id: 'u1', user: { bot: false } }]);
    expect(visible?.has('c1')).toBe(true);
    expect(visible?.has('solo-ana')).toBe(true);
    expect(visible?.has('ajeno')).toBe(false);
    expect(visible?.has('off-topic')).toBe(false);
  });

  describe('persistencia real del turno', () => {
    function voiceSession() {
      const recordTurn = vi.fn();
      return {
        session: { guildId: 'g1', channelId: 'c1', timeline: { recordTurn } },
        recordTurn,
      };
    }
    const turn = (query: string) => ({
      turnId: 'voice_user_u1_1000',
      userId: 'u1',
      authorName: 'Ana',
      query,
      text: query,
      startedAt: 0,
      endedAt: 1_000,
      addressed: true,
      kind: 'statement',
    });

    it('con consentimiento guarda, indexa y extrae hechos', () => {
      const social = { canRemember: vi.fn(() => true) };
      const { manager, memory } = buildManager({ social });
      const { session, recordTurn } = voiceSession();
      const result = (
        manager as unknown as {
          persistVoiceTurn: (session: unknown, turn: unknown) => {
            canRemember: boolean;
            memoryRevoked: boolean;
          };
        }
      ).persistVoiceTurn(session, turn('me llamo Ana'));

      expect(result).toEqual({ canRemember: true, memoryRevoked: false });
      expect(recordTurn).toHaveBeenCalledTimes(1);
      expect(memory.recordMessage).toHaveBeenCalledTimes(1);
      expect(memory.indexText).toHaveBeenCalledWith(
        'message',
        'voice_user_u1_1000',
        '[voz] me llamo Ana',
      );
      expect(memory.saveFacts).toHaveBeenCalled();
    });

    it('sin consentimiento no guarda ni extrae hechos', () => {
      const social = { canRemember: vi.fn(() => false) };
      const { manager, memory } = buildManager({ social });
      const { session, recordTurn } = voiceSession();
      const result = (
        manager as unknown as {
          persistVoiceTurn: (session: unknown, turn: unknown) => {
            canRemember: boolean;
            memoryRevoked: boolean;
          };
        }
      ).persistVoiceTurn(session, turn('me llamo Ana'));

      expect(result).toEqual({ canRemember: false, memoryRevoked: false });
      // La timeline de la llamada sí se mantiene para seguir el contexto.
      expect(recordTurn).toHaveBeenCalledTimes(1);
      expect(memory.recordMessage).not.toHaveBeenCalled();
      expect(memory.indexText).not.toHaveBeenCalled();
      expect(memory.saveFacts).not.toHaveBeenCalled();
    });

    it('la revocación retira el consentimiento y no guarda el turno', () => {
      const social = { canRemember: vi.fn(() => true), upsertProfile: vi.fn() };
      const { manager, memory } = buildManager({ social });
      const { session, recordTurn } = voiceSession();
      const result = (
        manager as unknown as {
          persistVoiceTurn: (session: unknown, turn: unknown) => {
            canRemember: boolean;
            memoryRevoked: boolean;
          };
        }
      ).persistVoiceTurn(session, turn('no me guardes esto'));

      expect(result).toEqual({ canRemember: false, memoryRevoked: true });
      expect(social.upsertProfile).toHaveBeenCalledWith({
        userId: 'u1',
        guildId: 'g1',
        memoryConsent: false,
      });
      expect(recordTurn).not.toHaveBeenCalled();
      expect(memory.recordMessage).not.toHaveBeenCalled();
      expect(memory.indexText).not.toHaveBeenCalled();
      expect(memory.saveFacts).not.toHaveBeenCalled();
    });
  });

  it('no muestra MD en el panorama si se pide cero', () => {
    const timeline = new VoiceTimeline();
    timeline.recordDirectMessage({
      messageId: 'dm1',
      userId: 'u1',
      content: 'contenido privado',
      at: Date.now(),
    });
    const panorama = timeline.describePanorama({ maxDirectMessages: 0 });
    expect(panorama).not.toContain('contenido privado');
  });
});
