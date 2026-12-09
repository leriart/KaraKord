import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'discord.js';
import { FakeBrain } from './helpers/fakeBrain.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { createInitiativeRuntime } from '../src/human/initiativeRuntime.js';

let env: TestEnv;
afterEach(() => {
  vi.useRealTimers();
  env?.cleanup();
});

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
          return { id: `dm-${sent.length}`, channelId: 'dm-channel-1' };
        },
      }),
    },
  };
  return client as unknown as Client;
}

function buildRuntime(
  env: TestEnv,
  sent: Array<Record<string, unknown>>,
  reply = 'Hola, ¿cómo va todo?',
) {
  return createInitiativeRuntime({
    client: buildClient(sent),
    social: env.social,
    memory: env.memory,
    settings: env.settings,
    brain: new FakeBrain(reply),
    cost: new CostService(env.memory, env.settings, new Metrics()),
    logger,
    metrics: new Metrics(),
  });
}

function welcomeEvent(userId = 'user-2') {
  return {
    guildId: 'guild-1',
    guildName: 'Guild',
    userId,
    displayName: 'Ana',
    at: Date.now(),
    wasPartial: false,
  };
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

  it('no manda un DM de iniciativa con dmPolicy en off', async () => {
    env = createTestEnv({ KARAKORD_DM_POLICY: 'off' });
    const now = Date.now();
    env.social.upsertProfile({
      userId: 'user-1',
      guildId: 'guild-1',
      proactiveConsent: true,
      dmConsent: true,
      memoryConsent: true,
    });
    env.social.addCommitment({
      userId: 'user-1',
      guildId: 'guild-1',
      description: 'algo pendiente',
      followUpAt: now - 60_000,
    });
    env.settings.update({
      humanity: {
        initiative: { enabled: true, followUps: true, dmEnabled: true, maxPerDay: 2, cooldownMs: 0 },
      },
    });
    const sent: Array<Record<string, unknown>> = [];
    await buildRuntime(env, sent).runGuild('guild-1');

    expect(sent).toHaveLength(0);
    expect(
      env.social
        .initiativesSince(now - 10_000, 'guild-1')
        .filter((entry) => entry.status === 'sent'),
    ).toHaveLength(0);
  });

  it('manda el DM de iniciativa si la whitelist autoriza al usuario', async () => {
    env = createTestEnv({
      KARAKORD_DM_POLICY: 'whitelist',
      KARAKORD_DM_WHITELIST: 'user-1',
    });
    const now = Date.now();
    env.social.upsertProfile({
      userId: 'user-1',
      guildId: 'guild-1',
      proactiveConsent: true,
      dmConsent: true,
      memoryConsent: true,
    });
    env.social.addCommitment({
      userId: 'user-1',
      guildId: 'guild-1',
      description: 'algo pendiente',
      followUpAt: now - 60_000,
    });
    env.settings.update({
      humanity: {
        initiative: { enabled: true, followUps: true, dmEnabled: true, maxPerDay: 2, cooldownMs: 0 },
      },
    });
    const sent: Array<Record<string, unknown>> = [];
    await buildRuntime(env, sent).runGuild('guild-1');

    expect(sent).toHaveLength(1);
    expect(
      env.social
        .initiativesSince(now - 10_000, 'guild-1')
        .some((entry) => entry.status === 'sent'),
    ).toBe(true);
  });

  it('permite el DM de un owner aunque dmPolicy esté en off', async () => {
    env = createTestEnv({
      KARAKORD_DM_POLICY: 'off',
      KARAKORD_OWNER_IDS: 'user-1',
    });
    const now = Date.now();
    env.social.upsertProfile({
      userId: 'user-1',
      guildId: 'guild-1',
      proactiveConsent: true,
      dmConsent: true,
      memoryConsent: true,
    });
    env.social.addCommitment({
      userId: 'user-1',
      guildId: 'guild-1',
      description: 'algo pendiente',
      followUpAt: now - 60_000,
    });
    env.settings.update({
      humanity: {
        initiative: { enabled: true, followUps: true, dmEnabled: true, maxPerDay: 2, cooldownMs: 0 },
      },
    });
    const sent: Array<Record<string, unknown>> = [];
    await buildRuntime(env, sent).runGuild('guild-1');

    expect(sent).toHaveLength(1);
  });

  it('la bienvenida respeta humanity.enabled', async () => {
    env = createTestEnv();
    env.settings.update({
      humanity: {
        enabled: false,
        initiative: { enabled: true, welcome: true },
      },
    });
    const sent: Array<Record<string, unknown>> = [];
    const ok = await buildRuntime(env, sent).welcome(welcomeEvent());

    expect(ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('la bienvenida no publica en un guild fuera de la allowlist', async () => {
    env = createTestEnv();
    env.settings.update({
      humanity: { initiative: { enabled: true, welcome: true } },
      access: { guildPolicy: 'whitelist', guildWhitelist: ['otro-guild'] },
    });
    const sent: Array<Record<string, unknown>> = [];
    const ok = await buildRuntime(env, sent).welcome(welcomeEvent());

    expect(ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('la bienvenida no publica en un canal con policy off', async () => {
    env = createTestEnv();
    env.memory.ensureChannel('channel-1', 'guild-1', 'general');
    env.memory.setChannelPolicy('channel-1', 'off');
    env.settings.update({
      humanity: { initiative: { enabled: true, welcome: true } },
    });
    const sent: Array<Record<string, unknown>> = [];
    const ok = await buildRuntime(env, sent).welcome(welcomeEvent());

    expect(ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('la iniciativa clásica no publica en un canal con policy off', async () => {
    env = createTestEnv();
    const now = Date.now();
    env.memory.ensureChannel('channel-1', 'guild-1', 'general');
    env.memory.setChannelPolicy('channel-1', 'off');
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
      followUpAt: now - 60_000,
    });
    env.settings.update({
      humanity: {
        initiative: { enabled: true, followUps: true, maxPerDay: 2, cooldownMs: 0 },
      },
    });
    const sent: Array<Record<string, unknown>> = [];
    await buildRuntime(env, sent).runGuild('guild-1');

    expect(sent).toHaveLength(0);
    expect(
      env.social
        .initiativesSince(now - 10_000, 'guild-1')
        .filter((entry) => entry.status === 'sent'),
    ).toHaveLength(0);
  });

  it('runGuild ignora un guild fuera de la allowlist', async () => {
    env = createTestEnv();
    const now = Date.now();
    env.social.upsertProfile({
      userId: 'user-1',
      guildId: 'guild-1',
      proactiveConsent: true,
      memoryConsent: true,
    });
    env.social.addCommitment({
      userId: 'user-1',
      guildId: 'guild-1',
      channelId: 'channel-1',
      description: 'algo pendiente',
      followUpAt: now - 60_000,
    });
    env.settings.update({
      humanity: { initiative: { enabled: true, followUps: true, maxPerDay: 2, cooldownMs: 0 } },
      access: { guildPolicy: 'whitelist', guildWhitelist: ['otro-guild'] },
    });
    const sent: Array<Record<string, unknown>> = [];
    await buildRuntime(env, sent).runGuild('guild-1');

    expect(sent).toHaveLength(0);
  });

  it('quietRespect apagado permite iniciativa dentro de horas silenciosas', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    env = createTestEnv();
    env.social.upsertProfile({
      userId: 'user-1',
      guildId: 'guild-1',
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
      participation: {
        quietHours: { enabled: true, start: '00:00', end: '23:59', timezone: 'UTC' },
      },
      humanity: {
        attention: { quietRespect: false },
        initiative: { enabled: true, followUps: true, maxPerDay: 2, cooldownMs: 0 },
      },
    });
    const sent: Array<Record<string, unknown>> = [];
    await buildRuntime(env, sent).runGuild('guild-1');

    expect(sent).toHaveLength(1);
  });

  it('quietRespect encendido bloquea la iniciativa en horas silenciosas', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    env = createTestEnv();
    env.social.upsertProfile({
      userId: 'user-1',
      guildId: 'guild-1',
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
      participation: {
        quietHours: { enabled: true, start: '00:00', end: '23:59', timezone: 'UTC' },
      },
      humanity: {
        attention: { quietRespect: true },
        initiative: { enabled: true, followUps: true, maxPerDay: 2, cooldownMs: 0 },
      },
    });
    const sent: Array<Record<string, unknown>> = [];
    await buildRuntime(env, sent).runGuild('guild-1');

    expect(sent).toHaveLength(0);
  });
});
