import { describe, expect, it } from 'vitest';
import { buildDiscordMessages, formatHistoryStamp } from '../src/brain/context.js';

const NOW = Date.parse('2026-12-11T16:22:00Z');
const YESTERDAY = Date.parse('2026-12-10T22:08:00Z');
const OLDER = Date.parse('2026-12-07T10:00:00Z');

function historyEntry(
  id: string,
  userId: string,
  authorName: string,
  content: string,
  createdAt: number,
) {
  return {
    id,
    channelId: 'c1',
    guildId: 'g1',
    userId,
    authorName,
    role: 'user' as const,
    content,
    createdAt,
    isDm: false,
  };
}

function systemText(history: ReturnType<typeof historyEntry>[]): string {
  const messages = buildDiscordMessages({
    authorId: 'u1',
    authorName: 'Axenide',
    content: 'han pasado 27 años',
    channelId: 'c1',
    channelName: 'general',
    isDM: false,
    isMentioned: true,
    replyToBot: false,
    history,
    time: { now: NOW, timeZone: 'UTC' },
  });
  return messages.map((message) => message.content).join('\n');
}

describe('fechas del historial', () => {
  it('marca el mensaje anterior del autor con fecha y antigüedad', () => {
    const system = systemText([
      historyEntry('m1', 'u1', 'Axenide', '¿15 años?', YESTERDAY),
      historyEntry('m2', 'u2', 'Beto', 'hola', YESTERDAY + 60_000),
    ]);
    expect(system).toContain('Su mensaje anterior fue ayer 22:08');
    expect(system).toContain('hace 18 h');
  });

  it('cada mensaje humano del historial lleva su fecha', () => {
    const system = systemText([
      historyEntry('m1', 'u1', 'Axenide', '¿15 años?', YESTERDAY),
      historyEntry('m2', 'u1', 'Axenide', 'hola de nuevo', NOW - 5 * 60_000),
      historyEntry('m3', 'u2', 'Beto', 'una cosa', OLDER),
    ]);
    expect(system).toContain('ayer 22:08');
    expect(system).toContain('hoy 16:17');
    expect(system).toContain('7 dic');
  });

  it('no atribuye el mensaje anterior a otra persona', () => {
    const system = systemText([
      historyEntry('m1', 'u2', 'Beto', 'mensaje de Beto', YESTERDAY),
    ]);
    expect(system).not.toContain('Su mensaje anterior fue');
  });

  it('formatea hoy, ayer y fechas anteriores', () => {
    expect(formatHistoryStamp(NOW, NOW, 'UTC')).toBe('hoy 16:22');
    expect(formatHistoryStamp(YESTERDAY, NOW, 'UTC')).toBe('ayer 22:08');
    expect(formatHistoryStamp(OLDER, NOW, 'UTC')).toContain('dic');
  });
});
