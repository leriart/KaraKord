import { describe, expect, it } from 'vitest';
import { pickPendingChat, scorePendingChat, type PendingMessage } from '../src/filter/pendingChats.js';

const NOW = 1_800_000_000_000;
const min = (n: number) => NOW - n * 60_000;
const identity = { botId: '999', names: ['Neisa'] };

function msg(id: string, role: 'user' | 'assistant', content: string, minutesAgo: number, userId = 'u1', replyToId?: string): PendingMessage {
  return { id, role, content, userId, createdAt: min(minutesAgo), ...(replyToId ? { replyToId } : {}) };
}

describe('chats pendientes', () => {
  it('prioriza a quien le habló por su nombre y no recibió respuesta', () => {
    const chat = { channelId: 'a', messages: [msg('1', 'user', 'Neisa, ¿me ayudas con algo?', 12)] };
    const result = scorePendingChat(chat, identity, NOW);
    expect(result?.score).toBeGreaterThanOrEqual(3);
    expect(result?.reasons.join(' ')).toContain('le habló');
  });

  it('detecta una respuesta a un mensaje suyo', () => {
    const chat = {
      channelId: 'a',
      messages: [msg('b1', 'assistant', 'Qué tal el día', 40), msg('2', 'user', 'pues bien', 10, 'u1', 'b1')],
    };
    expect(scorePendingChat(chat, identity, NOW)?.score).toBeGreaterThanOrEqual(3);
  });

  it('no vuelve a un chat donde ella habló al final sin preguntar', () => {
    const chat = { channelId: 'a', messages: [msg('1', 'user', 'hola', 50), msg('2', 'assistant', 'hola, qué onda', 30)] };
    expect(scorePendingChat(chat, identity, NOW)).toBeNull();
  });

  it('deja en paz un chat demasiado fresco o ya frío', () => {
    expect(scorePendingChat({ channelId: 'a', messages: [msg('1', 'user', 'Neisa?', 1)] }, identity, NOW)).toBeNull();
    expect(scorePendingChat({ channelId: 'a', messages: [msg('1', 'user', 'Neisa?', 400)] }, identity, NOW)).toBeNull();
  });

  it('descuenta la charla entre otras personas', () => {
    const chat = {
      channelId: 'a',
      messages: [msg('1', 'user', 'jaja qué loco', 20, 'u1'), msg('2', 'user', 'sí, ¿viste?', 15, 'u2')],
    };
    expect(pickPendingChat([chat], identity, NOW)).toBeNull();
  });

  it('elige el chat con más pendiente y devuelve null si ninguno llega', () => {
    const quiet = { channelId: 'q', messages: [msg('1', 'user', 'jaja', 20)] };
    const asked = { channelId: 'p', messages: [msg('2', 'user', 'Neisa, ¿qué opinas?', 15, 'u9')] };
    expect(pickPendingChat([quiet, asked], identity, NOW)?.channelId).toBe('p');
    expect(pickPendingChat([quiet], identity, NOW)).toBeNull();
  });

  it('penaliza si ya habló mucho hace poco', () => {
    const chat = {
      channelId: 'a',
      messages: [
        msg('b1', 'assistant', 'uno', 28), msg('b2', 'assistant', 'dos', 27), msg('b3', 'assistant', 'tres', 26),
        msg('1', 'user', 'Neisa, ¿y tú?', 8),
      ],
    };
    const result = scorePendingChat(chat, identity, NOW);
    expect(result?.reasons.join(' ')).toContain('habló mucho');
  });
});
