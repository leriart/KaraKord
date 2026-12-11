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

/** Texto en minúsculas y sin diacríticos, para casar peticiones habladas. */
function matchable(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const REPEAT_REQUEST_RE =
  /\b(?:repitelo|repiteme|repite|otra vez|de nuevo|no te oi|no te escuche|no entendi)\b/u;

/**
 * ¿La persona pidió explícitamente que se repita algo? En ese turno la
 * anti-repetición debe callarse: repetir es justo lo que se está pidiendo.
 * No cuenta «no lo repitas» porque `repitas` no es `repite`.
 */
export function asksToRepeatQuery(text: string): boolean {
  return REPEAT_REQUEST_RE.test(matchable(text));
}

/**
 * Detecta si una transcripción es el eco del último TTS del bot. Evita que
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
