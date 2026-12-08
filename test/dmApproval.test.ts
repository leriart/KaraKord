import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from 'discord.js';
import { handleDmApprovalReply, parseDmApprovalReply } from '../src/handlers/dmApproval.js';
import { logger } from '../src/logger.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

function fakeMessage(content: string) {
  const replies: string[] = [];
  const message = {
    inGuild: () => false,
    author: { id: 'owner-1' },
    content,
    reference: undefined,
    reply: async (payload: { content: string }) => {
      replies.push(payload.content);
      return {};
    },
  } as unknown as Message;
  return { message, replies };
}

function fakeClient() {
  const sent: Array<{ userId: string; content: string }> = [];
  const client = {
    user: { id: 'bot' },
    users: {
      fetch: async (id: string) => ({
        id,
        username: 'Alex',
        displayName: 'Alex',
        globalName: 'Alex',
        send: async (payload: { content: string }) => {
          sent.push({ userId: id, content: payload.content });
          return { id: 'dm-' + sent.length, channelId: 'dm-channel' };
        },
      }),
    },
  };
  return { client, sent };
}

describe('aprobaciones de MD', () => {
  it('interpreta sí, dale, ok y no', () => {
    expect(parseDmApprovalReply('sí')).toBe('approve');
    expect(parseDmApprovalReply('Sí, dale')).toBe('approve');
    expect(parseDmApprovalReply('dale 1234abcd')).toBe('approve');
    expect(parseDmApprovalReply('ok')).toBe('approve');
    expect(parseDmApprovalReply('no')).toBe('deny');
    expect(parseDmApprovalReply('Nel, mejor no')).toBe('deny');
    expect(parseDmApprovalReply('hola')).toBe(null);
  });

  it('envía el MD solo después de aprobar', async () => {
    env = createTestEnv();
    const approval = env.memory.createDmApproval({
      targetUserId: 'u1',
      targetName: 'Alex',
      content: 'Hola Alex, ¿cómo estás?',
    });
    const { client, sent } = fakeClient();
    const { message, replies } = fakeMessage('sí');
    const handled = await handleDmApprovalReply(
      message,
      { client: client as never, memory: env.memory, logger },
      ['owner-1'],
    );
    expect(handled).toBe(true);
    expect(sent).toEqual([{ userId: 'u1', content: 'Hola Alex, ¿cómo estás?' }]);
    expect(env.memory.getDmApproval(approval.id)?.status).toBe('sent');
    expect(replies[0]).toContain('ya le escribí a Alex');
  });

  it('deniega sin enviar nada', async () => {
    env = createTestEnv();
    const approval = env.memory.createDmApproval({
      targetUserId: 'u2',
      targetName: 'Bea',
      content: 'Hola Bea',
    });
    const { client, sent } = fakeClient();
    const { message, replies } = fakeMessage('no');
    const handled = await handleDmApprovalReply(
      message,
      { client: client as never, memory: env.memory, logger },
      ['owner-1'],
    );
    expect(handled).toBe(true);
    expect(sent).toHaveLength(0);
    expect(env.memory.getDmApproval(approval.id)?.status).toBe('denied');
    expect(replies[0]).toContain('no le escribo');
  });

  it('no aprueba por un "ok" dentro de otra frase sin referencia', async () => {
    env = createTestEnv();
    const approval = env.memory.createDmApproval({
      targetUserId: 'u3',
      targetName: 'Carla',
      content: 'Hola Carla',
    });
    const { client, sent } = fakeClient();
    const { message } = fakeMessage('ok, gracias por avisar');
    const handled = await handleDmApprovalReply(
      message,
      { client: client as never, memory: env.memory, logger },
      ['owner-1'],
    );
    expect(handled).toBe(false);
    expect(sent).toHaveLength(0);
    expect(env.memory.getDmApproval(approval.id)?.status).toBe('pending');
  });
});
