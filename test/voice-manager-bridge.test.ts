import { describe, expect, it } from 'vitest';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { VoiceManager } from '../src/voice/manager.js';
import { VoiceTimeline } from '../src/voice/timeline.js';

function fakeManager(): {
  manager: VoiceManager;
  session: {
    guildId: string;
    channelId: string;
    destroyed: boolean;
    timeline: VoiceTimeline;
    dmExpectations: Map<string, number>;
  };
} {
  const guild = {
    id: 'g1',
    name: 'Guild',
    voiceStates: {
      cache: new Map([
        ['u1', { id: 'u1', channelId: 'c1' }],
      ]),
    },
    members: { cache: new Map() },
    channels: { cache: new Map() },
  };
  const client = {
    user: { id: 'bot', username: 'Asistente' },
    guilds: { cache: new Map([['g1', guild]]) },
  };
  const manager = new VoiceManager({
    client: client as never,
    brain: {} as never,
    memory: {} as never,
    settings: {
      get: () => ({ voice: { dmAnnounce: true, ttsEnabled: true } }),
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
  };
  (manager as unknown as { sessions: Map<string, unknown> }).sessions.set('g1', session);
  return { manager, session };
}

describe('VoiceManager: puente de MD y expectativa', () => {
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
