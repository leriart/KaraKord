import { describe, expect, it } from 'vitest';
import {
  inferReactionOutcome,
  inferReplyOutcome,
  relationshipDelta,
} from '../src/human/feedback.js';

describe('feedback social', () => {
  it('detecta continuación del autor tras una respuesta reciente', () => {
    expect(
      inferReplyOutcome({
        now: 10_000,
        lastBotAt: 9_000,
        lastBotAuthorId: 'bot',
        authorId: 'user',
      }),
    ).toBe('replied');
  });

  it('ignora mensajes viejos o del propio bot', () => {
    expect(
      inferReplyOutcome({ now: 100_000_000, lastBotAt: 1_000, authorId: 'user' }),
    ).toBeNull();
    expect(
      inferReplyOutcome({ now: 10_000, lastBotAt: 9_000, lastBotAuthorId: 'bot', authorId: 'bot' }),
    ).toBeNull();
  });

  it('clasifica reacciones negativas y positivas', () => {
    expect(
      inferReactionOutcome({
        reactionAuthorId: 'user',
        botId: 'bot',
        messageAuthorId: 'bot',
        emoji: '🔥',
      }),
    ).toBe('reacted');
    expect(
      inferReactionOutcome({
        reactionAuthorId: 'user',
        botId: 'bot',
        messageAuthorId: 'bot',
        emoji: '👎',
      }),
    ).toBe('negative');
  });

  it('ajusta la relación de forma acotada', () => {
    expect(relationshipDelta('replied').warmth).toBeGreaterThan(0);
    expect(relationshipDelta('negative').warmth).toBeLessThan(0);
    expect(relationshipDelta('ignored').familiarity).toBe(0);
  });
});
