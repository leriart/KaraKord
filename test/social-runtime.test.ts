import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from 'discord.js';
import { createSocialRuntime } from '../src/handlers/socialRuntime.js';
import { logger } from '../src/logger.js';
import type { Metrics } from '../src/observability/metrics.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

function build(options: {
  client?: Client;
  onEditedMessage?: (message: unknown, event: unknown) => Promise<void>;
} = {}) {
  env = createTestEnv();
  const metrics = {
    counter: () => undefined,
  } as unknown as Metrics;
  const client =
    options.client ??
    ({
      user: { id: 'bot' },
      channels: { fetch: async () => null },
      guilds: { cache: new Map() },
    } as unknown as Client);
  const runtime = createSocialRuntime({
    client,
    memory: env.memory,
    social: env.social,
    settings: env.settings,
    logger,
    metrics,
    botId: 'bot',
    ...(options.onEditedMessage
      ? { onEditedMessage: options.onEditedMessage as never }
      : {}),
  });
  return runtime;
}

describe('social runtime', () => {
  it('registra feedback cuando alguien reacciona a un mensaje del bot', async () => {
    const runtime = build();
    await runtime.sink.onReaction?.({
      action: 'add',
      messageId: 'bot-msg',
      channelId: 'channel-1',
      guildId: 'guild-1',
      messageAuthorId: 'bot',
      messageAuthorIsBot: true,
      userId: 'user-1',
      emoji: '🔥',
      at: Date.now(),
      wasPartial: false,
    });
    expect(env.social.feedbackFor('channel-1').some((entry) => entry.outcome === 'reacted')).toBe(true);
    expect(env.social.getRelationship('user-1', 'guild-1')?.interactions).toBe(1);
  });

  it('borra de la memoria un mensaje eliminado', async () => {
    const runtime = build();
    env.memory.recordMessage({
      id: 'to-delete',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: 'user-1',
      role: 'user',
      content: 'mensaje',
    });
    await runtime.sink.onMessageDeleted?.({
      messageId: 'to-delete',
      channelId: 'channel-1',
      guildId: 'guild-1',
      deletedAt: Date.now(),
      wasPartial: false,
    });
    expect(env.memory.recentMessages('channel-1')).toHaveLength(0);
  });

  it('no reprocesa una edición si el mensaje ya está reclamado', async () => {
    const fetched: string[] = [];
    let processed = 0;
    const client = {
      user: { id: 'bot' },
      channels: {
        fetch: async (id: string) => {
          fetched.push(id);
          return { messages: { fetch: async () => ({ id: 'm1' }) } };
        },
      },
      guilds: { cache: new Map() },
    } as unknown as Client;
    const runtime = build({
      client,
      onEditedMessage: async () => {
        processed += 1;
      },
    });
    env.memory.claimMessage('m1', 'channel-1', 'reply');
    await runtime.sink.onMessageEdited?.({
      messageId: 'm1',
      channelId: 'channel-1',
      guildId: 'guild-1',
      authorId: 'user-1',
      authorIsBot: false,
      newContent: 'oye, ¿y el plan?',
      editedAt: Date.now(),
      wasPartial: false,
      addsQuestion: true,
      addsMention: false,
      mentionsBot: true,
      oldContentAvailable: true,
    } as never);
    expect(processed).toBe(0);
    expect(fetched).toHaveLength(0);

    env.memory.releaseClaim('m1');
    await runtime.sink.onMessageEdited?.({
      messageId: 'm1',
      channelId: 'channel-1',
      guildId: 'guild-1',
      authorId: 'user-1',
      authorIsBot: false,
      newContent: 'oye, ¿y el plan?',
      editedAt: Date.now(),
      wasPartial: false,
      addsQuestion: true,
      addsMention: false,
      mentionsBot: true,
      oldContentAvailable: true,
    } as never);
    expect(processed).toBe(1);
    expect(fetched).toEqual(['channel-1']);
  });

  it('rastrea typing y emite la bienvenida', async () => {
    const runtime = build();
    const now = Date.now();
    await runtime.sink.onTyping?.({
      userId: 'user-1',
      channelId: 'channel-1',
      startedAt: now,
    });
    expect(runtime.typing.isTyping('user-1', 'channel-1', now + 1_000)).toBe(true);
    expect(runtime.typing.isTyping('user-1', 'channel-1', now + 20_000)).toBe(false);
    await runtime.sink.onMemberJoin?.({
      guildId: 'guild-1',
      userId: 'user-2',
      displayName: 'Nuevo',
      at: now,
      wasPartial: false,
    });
    expect(env.social.listEvents({ guildId: 'guild-1', kind: 'member.join' })).toHaveLength(1);
  });
});
