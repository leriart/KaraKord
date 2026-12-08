import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from 'discord.js';
import { FakeBrain } from './helpers/fakeBrain.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { createInitiativeRuntime } from '../src/human/initiativeRuntime.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

function buildClient(sent: Array<Record<string, unknown>>) {
  const channel = {
    id: 'channel-1',
    send: async (payload: Record<string, unknown>) => {
      sent.push(payload);
      return { id: `sent-${sent.length}` };
    },
  };
  const guild = {
    id: 'guild-1',
    systemChannelId: 'channel-1',
    channels: { cache: new Map([['channel-1', channel]]) },
    soundboardSounds: { cache: new Map() },
  };
  const client = {
    user: { id: 'bot' },
    guilds: { cache: new Map([['guild-1', guild]]) },
    channels: { fetch: async () => channel },
    users: {
      fetch: async () => ({
        send: async (payload: Record<string, unknown>) => {
          sent.push(payload);
          return { id: `dm-${sent.length}` };
        },
      }),
    },
  };
  return client as unknown as Client;
}

describe('runtime de iniciativa', () => {
  it('envía un seguimiento de un compromiso vencido a su canal', async () => {
    env = createTestEnv();
    const now = Date.now();
    env.social.upsertProfile({
      userId: 'user-1',
      guildId: 'guild-1',
      proactiveConsent: true,
      memoryConsent: true,
      dmConsent: false,
    });
    env.social.addCommitment({
      userId: 'user-1',
      guildId: 'guild-1',
      channelId: 'channel-1',
      description: 'el examen de álgebra',
      dueAt: now - 60_000,
      followUpAt: now - 60_000,
    });
    env.settings.update({
      humanity: {
        initiative: {
          enabled: true,
          followUps: true,
          maxPerDay: 2,
          cooldownMs: 0,
          dmEnabled: false,
        },
      },
    });
    const sent: Array<Record<string, unknown>> = [];
    const brain = new FakeBrain('¿Cómo te fue con el examen?');
    const cost = new CostService(env.memory, env.settings, new Metrics());
    const runtime = createInitiativeRuntime({
      client: buildClient(sent),
      social: env.social,
      memory: env.memory,
      settings: env.settings,
      brain,
      cost,
      logger,
      metrics: new Metrics(),
    });
    await runtime.runGuild('guild-1');
    expect(sent).toHaveLength(1);
    expect(String(sent[0]?.content)).toContain('examen');
    expect(
      env.social
        .initiativesSince(now - 10_000, 'guild-1')
        .some((entry) => entry.kind === 'follow_up' && entry.status === 'sent'),
    ).toBe(true);
  });

  it('retoma el compromiso en su canal aunque no haya consentimiento proactivo', async () => {
    env = createTestEnv();
    env.social.upsertProfile({
      userId: 'user-1',
      guildId: 'guild-1',
      proactiveConsent: false,
      memoryConsent: true,
    });
    env.social.addCommitment({
      userId: 'user-1',
      guildId: 'guild-1',
      channelId: 'channel-1',
      description: 'algo pendiente',
      followUpAt: Date.now() - 60_000,
    });
    env.settings.update({
      humanity: { initiative: { enabled: true, followUps: true, maxPerDay: 2, cooldownMs: 0 } },
    });
    const sent: Array<Record<string, unknown>> = [];
    const runtime = createInitiativeRuntime({
      client: buildClient(sent),
      social: env.social,
      memory: env.memory,
      settings: env.settings,
      brain: new FakeBrain('no debería'),
      cost: new CostService(env.memory, env.settings, new Metrics()),
      logger,
      metrics: new Metrics(),
    });
    await runtime.runGuild('guild-1');
    expect(sent).toHaveLength(1);
  });

  it('no manda el compromiso por DM sin dmConsent', async () => {
    env = createTestEnv();
    env.social.upsertProfile({
      userId: 'user-1',
      guildId: 'guild-1',
      proactiveConsent: true,
      dmConsent: false,
      memoryConsent: true,
    });
    env.social.addCommitment({
      userId: 'user-1',
      guildId: 'guild-1',
      description: 'algo pendiente',
      followUpAt: Date.now() - 60_000,
    });
    env.settings.update({
      humanity: { initiative: { enabled: true, followUps: true, maxPerDay: 2, cooldownMs: 0 } },
    });
    const sent: Array<Record<string, unknown>> = [];
    const runtime = createInitiativeRuntime({
      client: buildClient(sent),
      social: env.social,
      memory: env.memory,
      settings: env.settings,
      brain: new FakeBrain('no debería'),
      cost: new CostService(env.memory, env.settings, new Metrics()),
      logger,
      metrics: new Metrics(),
    });
    await runtime.runGuild('guild-1');
    expect(sent).toHaveLength(0);
  });
});
