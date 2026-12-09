import { afterEach, describe, expect, it } from 'vitest';
import { ChannelType, type Client, type Message } from 'discord.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { CatchUpService } from '../src/human/catchUp.js';
import { logger } from '../src/logger.js';
import { Metrics } from '../src/observability/metrics.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

describe('catch-up tras reinicio', () => {
  it('recupera una mención sin responder y respeta el máximo', async () => {
    env = createTestEnv();
    env.settings.update({
      humanity: {
        attention: {
          catchUp: true,
          catchUpWindowHours: 24,
          catchUpMaxMessages: 50,
          catchUpMaxActions: 1,
        },
      },
    });
    const now = Date.now();
    env.social.touchAttention('channel-1', now - 3_600_000);
    const mentioned = {
      id: 'm-1',
      channelId: 'channel-1',
      guildId: 'guild-1',
      content: '<@bot> ¿sigues ahí?',
      createdTimestamp: now - 1_800_000,
      author: { id: 'user-1', username: 'Alex', bot: false },
      mentions: { users: new Map([['bot', { id: 'bot' }]]) },
      system: false,
      reference: null,
    };
    const channel = {
      id: 'channel-1',
      type: ChannelType.GuildText,
      messages: {
        fetch: async () => new Map([['m-1', mentioned]]),
      },
    };
    const guild = {
      id: 'guild-1',
      channels: { cache: new Map([['channel-1', channel]]) },
    };
    const client = {
      user: { id: 'bot' },
      guilds: { cache: new Map([['guild-1', guild]]) },
    } as unknown as Client;
    const processed: string[] = [];
    const service = new CatchUpService({
      client,
      social: env.social,
      settings: env.settings,
      logger,
      metrics: new Metrics(),
      botId: 'bot',
      botNames: ['KaraKord'],
      processMessage: async (message) => {
        processed.push((message as Message).id);
      },
    });
    const report = await service.run(now);
    expect(report.actions).toBe(1);
    expect(processed).toEqual(['m-1']);
    expect(env.social.getAttention('channel-1')?.lastBackfillAt).toBe(now);
  });

  it('no actúa si no hay atención previa', async () => {
    env = createTestEnv();
    env.settings.update({ humanity: { attention: { catchUp: true } } });
    const client = {
      guilds: { cache: new Map() },
      user: { id: 'bot' },
    } as unknown as Client;
    const service = new CatchUpService({
      client,
      social: env.social,
      settings: env.settings,
      logger,
      metrics: new Metrics(),
      botId: 'bot',
      processMessage: async () => undefined,
    });
    const report = await service.run();
    expect(report.actions).toBe(0);
  });

  it('usa client.user.id cuando no hay botId configurado', async () => {
    env = createTestEnv();
    env.settings.update({
      humanity: {
        attention: {
          catchUp: true,
          catchUpWindowHours: 24,
          catchUpMaxMessages: 50,
          catchUpMaxActions: 1,
        },
      },
    });
    const now = Date.now();
    env.social.touchAttention('channel-1', now - 3_600_000);
    const mentioned = {
      id: 'm-1',
      channelId: 'channel-1',
      guildId: 'guild-1',
      content: '<@bot-9> ¿sigues ahí?',
      createdTimestamp: now - 1_800_000,
      author: { id: 'user-1', username: 'Alex', bot: false },
      mentions: { users: new Map([['bot-9', { id: 'bot-9' }]]) },
      system: false,
      reference: null,
    };
    const channel = {
      id: 'channel-1',
      type: ChannelType.GuildText,
      messages: {
        fetch: async () => new Map([['m-1', mentioned]]),
      },
    };
    const guild = {
      id: 'guild-1',
      channels: { cache: new Map([['channel-1', channel]]) },
    };
    const client = {
      user: { id: 'bot-9' },
      guilds: { cache: new Map([['guild-1', guild]]) },
    } as unknown as Client;
    const processed: string[] = [];
    const service = new CatchUpService({
      client,
      social: env.social,
      settings: env.settings,
      logger,
      metrics: new Metrics(),
      // En index.ts se normaliza un DISCORD_CLIENT_ID vacío a undefined para
      // que el servicio resuelva client.user.id en tiempo de ejecución.
      botId: undefined,
      botNames: ['KaraKord'],
      processMessage: async (message) => {
        processed.push((message as Message).id);
      },
    });
    const report = await service.run(now);
    expect(report.actions).toBe(1);
    expect(processed).toEqual(['m-1']);
  });
});
