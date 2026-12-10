import { describe, expect, it } from 'vitest';
import { handleMessageCreate } from '../src/handlers/messageCreate.js';
import type { VoiceLinePort } from '../src/human/personaVoice.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { createFakeMessage } from './helpers/fakeDiscord.js';
import { FakeBrain } from './helpers/fakeBrain.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';

function depsWith(env: TestEnv, replies: string[], say: VoiceLinePort['say']) {
  const client = {
    user: { id: '999999999999999999', username: 'Kara' },
    guilds: { cache: new Map() },
    channels: { cache: new Map(), fetch: async () => null },
    users: { fetch: async () => null },
  };
  const brain = new FakeBrain('{"reply":"hola","react":null,"score":0.9}');
  const metrics = new Metrics();
  const cost = new CostService(env.memory, env.settings, metrics);
  return {
    client,
    brain,
    judgeBrain: brain,
    memory: env.memory,
    social: env.social,
    settings: env.settings,
    cost,
    metrics,
    responder: { respond: async () => ({ replied: false }) },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    config: env.config,
    reminders: {
      schedule: () => ({ id: 'reminder-1', at: Date.UTC(2026, 11, 11, 9, 0), description: 'mañana a las 9' }),
    },
    voiceLine: { say },
  } as never;
}

describe('avisos con voz propia', () => {
  it('el acuse de un recordatorio lo redacta la persona y conserva la hora', async () => {
    const env = createTestEnv();
    const replies: string[] = [];
    const asked: unknown[] = [];
    const deps = depsWith(env, replies, async (request) => {
      asked.push(request);
      return 'Va, mañana te doy lata con eso.';
    });
    const fake = createFakeMessage({
      content: 'recuérdame mañana a las 9 comprar pan',
      id: '111111111111111112',
      authorId: '222222222222222222',
    });
    fake.message.reply = (async (payload: { content: string } | string) => {
      replies.push(typeof payload === 'string' ? payload : payload.content);
      return fake.message;
    }) as never;
    await handleMessageCreate(fake.message, deps);
    expect(replies[0]).toContain('mañana te doy lata');
    expect(replies[0]).toMatch(/<t:\d+:R>/);
    expect(asked[0]).toMatchObject({ channelId: fake.message.channelId });
    env.cleanup();
  });
});
