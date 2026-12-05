export type ConversationMood = 'playful' | 'warm' | 'tense' | 'serious' | 'neutral';

const PATTERNS: Record<Exclude<ConversationMood, 'neutral'>, RegExp> = {
  playful:
    /\b(?:jaja(?:ja)*|jeje|xd+|lol|bro|wey|güey|nene|crack|chido|genial)\b|\p{Extended_Pictographic}/iu,
  warm:
    /\b(?:gracias|te quiero|abrazo|abraz|buenas|feliz|cariño|orgullo|bien hecho|cuídate|te extraño)\b/iu,
  tense:
    /\b(?:idiota|estúpido|estupido|pendejo|mierda|puta|callate|cállate|odio|pelea|insulto|basura|fraude)\b/iu,
  serious:
    /\b(?:ayuda|problema|trabajo|explica|explicame|explícame|por qué|porque|serio|importante|urgente|salud|dinero)\b/iu,
};

/** Clima aproximado de la conversación; heurística barata, sin modelo extra. */
export function detectConversationMood(texts: string[]): ConversationMood {
  const clean = texts.filter((text) => text.trim().length > 0).slice(-10);
  if (clean.length === 0) return 'neutral';
  const counts: Record<Exclude<ConversationMood, 'neutral'>, number> = {
    playful: 0,
    warm: 0,
    tense: 0,
    serious: 0,
  };
  for (const text of clean) {
    for (const [mood, pattern] of Object.entries(PATTERNS) as Array<
      [Exclude<ConversationMood, 'neutral'>, RegExp]
    >) {
      if (pattern.test(text)) counts[mood] += 1;
    }
  }
  const ranked = (Object.entries(counts) as Array<[Exclude<ConversationMood, 'neutral'>, number]>).sort(
    (a, b) => b[1] - a[1],
  );
  const [top, score] = ranked[0] ?? ['playful', 0];
  if (score === 0) return 'neutral';
  if (top === 'tense' && score < 2) return 'neutral';
  return top;
}

export function formatMood(mood: ConversationMood): string | undefined {
  switch (mood) {
    case 'playful':
      return 'distendido y con bromas';
    case 'warm':
      return 'cercano y amable';
    case 'tense':
      return 'tenso o con roces; baja el tono y no provoques';
    case 'serious':
      return 'serio o centrado en un problema; evita chistes';
    default:
      return undefined;
  }
}
