import { afterEach, describe, expect, it } from 'vitest';
import type { Guild } from 'discord.js';
import { buildGuildContext, clearGuildContextCache } from '../src/memory/guildContext.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => {
  env?.cleanup();
  clearGuildContextCache();
});

describe('contexto por servidor', () => {
  it('solo incluye el resumen del canal actual, no el de otros canales privados', () => {
    env = createTestEnv();
    env.memory.saveEpisode({
      channelId: 'channel-public',
      guildId: 'guild-1',
      day: '2026-01-01',
      summary: 'Resumen del canal público',
      topics: [],
      messageCount: 10,
    });
    env.memory.saveEpisode({
      channelId: 'channel-private',
      guildId: 'guild-1',
      day: '2026-01-01',
      summary: 'SECRETO de un canal privado',
      topics: [],
      messageCount: 10,
    });
    const guild = {
      id: 'guild-1',
      name: 'Test Guild',
      memberCount: 2,
      description: null,
      channels: {
        cache: new Map([
          ['channel-public', { type: 0, name: 'general', topic: 'charla' }],
          ['channel-private', { type: 0, name: 'privado', topic: null }],
        ]),
      },
      roles: { cache: new Map() },
    } as unknown as Guild;
    const context = buildGuildContext(guild, {
      memory: env.memory,
      channelId: 'channel-public',
    });
    expect(context).toContain('Resumen del canal público');
    expect(context).not.toContain('SECRETO de un canal privado');
  });
});
