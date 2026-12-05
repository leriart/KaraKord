export type FeedbackOutcome = 'replied' | 'reacted' | 'ignored' | 'positive' | 'negative';

export interface RelationshipDelta {
  warmth: number;
  familiarity: number;
  trust: number;
}

/**
 * Interpreta una interacción como señal social. No pretende medir emociones
 * reales: solo ajusta la familiaridad y la calidez de forma conservadora.
 */
export function relationshipDelta(outcome: FeedbackOutcome): RelationshipDelta {
  switch (outcome) {
    case 'replied':
      return { warmth: 0.02, familiarity: 0.03, trust: 0.01 };
    case 'reacted':
      return { warmth: 0.015, familiarity: 0.01, trust: 0.005 };
    case 'positive':
      return { warmth: 0.04, familiarity: 0.02, trust: 0.02 };
    case 'negative':
      return { warmth: -0.08, familiarity: 0.0, trust: -0.05 };
    case 'ignored':
    default:
      return { warmth: -0.005, familiarity: 0.0, trust: 0.0 };
  }
}

/** Un mensaje del autor después de una respuesta del bot se considera continuación. */
export function inferReplyOutcome(input: {
  now: number;
  lastBotAt?: number;
  lastBotAuthorId?: string;
  authorId: string;
  maxAgeMs?: number;
}): FeedbackOutcome | null {
  if (!input.lastBotAt) return null;
  const age = input.now - input.lastBotAt;
  if (age < 0 || age > (input.maxAgeMs ?? 30 * 60_000)) return null;
  if (input.lastBotAuthorId && input.lastBotAuthorId === input.authorId) return null;
  return 'replied';
}

/** Una reacción del autor a un mensaje del bot es una señal positiva débil. */
export function inferReactionOutcome(input: {
  reactionAuthorId: string;
  botId?: string;
  messageAuthorId: string;
  emoji: string;
}): FeedbackOutcome | null {
  if (!input.botId || input.reactionAuthorId === input.botId) return null;
  if (input.messageAuthorId !== input.botId) return null;
  const negative = /^(👎|💩|🤮|😡|🤬|❌)$/u.test(input.emoji.trim());
  return negative ? 'negative' : 'reacted';
}
