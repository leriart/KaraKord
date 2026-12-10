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

  it('dos aprobaciones concurrentes envían un solo MD', async () => {
    env = createTestEnv();
    const approval = env.memory.createDmApproval({
      targetUserId: 'u4',
      targetName: 'Dani',
      content: 'Hola Dani',
    });
    const { client, sent } = fakeClient();
    const first = fakeMessage('sí');
    const second = fakeMessage('sí');
    const deps = { client: client as never, memory: env.memory, logger };
    await Promise.all([
      handleDmApprovalReply(first.message, deps, ['owner-1']),
      handleDmApprovalReply(second.message, deps, ['owner-1']),
    ]);
    expect(sent).toHaveLength(1);
    expect(env.memory.getDmApproval(approval.id)?.status).toBe('sent');
  });

  it('el compare-and-set de la solicitud solo lo gana una aprobación', () => {
    env = createTestEnv();
    const approval = env.memory.createDmApproval({
      targetUserId: 'u5',
      targetName: 'Eva',
      content: 'Hola Eva',
    });
    expect(env.memory.claimDmApproval(approval.id)).toBe(true);
    expect(env.memory.claimDmApproval(approval.id)).toBe(false);
    expect(env.memory.getDmApproval(approval.id)?.status).toBe('sending');
    // La reserva es larga: un envío real nunca dura 2 minutos, así que otro
    // aprobador no puede reclamar y reenviar mientras sigue en curso.
    env.db
      .prepare('UPDATE dm_approvals SET resolved_at = ? WHERE id = ?')
      .run(Date.now() - 2 * 60_000, approval.id);
    expect(env.memory.claimDmApproval(approval.id)).toBe(false);
    // Pasado el lease de 10 min se asume un proceso muerto y se puede recuperar.
    env.db
      .prepare('UPDATE dm_approvals SET resolved_at = ? WHERE id = ?')
      .run(Date.now() - 11 * 60_000, approval.id);
    expect(env.memory.claimDmApproval(approval.id)).toBe(true);
    expect(env.memory.finalizeDmApproval(approval.id, 'sent', 'owner-1')).toBe(true);
    expect(env.memory.getDmApproval(approval.id)?.status).toBe('sent');
  });

  it('negar mientras se envía no cancela ni finge: deja constancia honesta', async () => {
    env = createTestEnv();
    const approval = env.memory.createDmApproval({
      targetUserId: 'u6',
      targetName: 'Flor',
      content: 'Hola Flor',
    });
    expect(env.memory.claimDmApproval(approval.id)).toBe(true);
    const { client, sent } = fakeClient();
    const { message, replies } = fakeMessage(`no ${approval.id}`);
    const handled = await handleDmApprovalReply(
      message,
      { client: client as never, memory: env.memory, logger },
      ['owner-1'],
    );
    expect(handled).toBe(true);
    expect(sent).toHaveLength(0);
    const stored = env.memory.getDmApproval(approval.id);
    expect(stored?.status).toBe('sending');
    expect(stored?.error).toContain('no se pudo detener');
    expect(replies[0]).toContain('ya se estaba enviando');
    // El envío en curso puede terminar y conserva la nota de la negativa.
    expect(env.memory.finalizeDmApproval(approval.id, 'sent', 'owner-1')).toBe(true);
    expect(env.memory.getDmApproval(approval.id)?.error).toContain('no se pudo detener');
  });
});
