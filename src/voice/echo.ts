function normalize(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/**
 * Detecta si una transcripción es el eco del último TTS de Asistente. Evita que
 * el bot se escuche a sí mismo cuando alguien tiene el altavoz alto.
 */
export function isLikelyEcho(
  transcript: string,
  lastSpoken: string | undefined,
  ageMs: number,
  maxAgeMs = 2_500,
): boolean {
  if (!lastSpoken || ageMs < 0 || ageMs > maxAgeMs) return false;
  const heard = normalize(transcript);
  const spoken = normalize(lastSpoken);
  if (heard.length < 3 || spoken.length < 3) return false;
  const spokenSet = new Set(spoken);
  let overlap = 0;
  for (const word of heard) if (spokenSet.has(word)) overlap += 1;
  return overlap / Math.min(heard.length, spoken.length) >= 0.75;
}
