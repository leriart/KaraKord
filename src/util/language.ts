export type Language = 'es' | 'en';

const ENGLISH = new Set([
  'the','and','you','your','yours','what','how','why','where','when','who','which','is','are','was',
  'were','my','me','i','we','they','he','she','it','this','that','these','those','thanks','thank',
  'please','hello','hi','hey','yes','no','not',"don't",'do','does','did','can','could','would',
  'should','will','with','for','from','about','there','here','have','has','had','just','like','know',
  'think','want','need','make','good','bad','really','very','much','some','any','all','one','two',
  'today','tomorrow','yesterday','because','but','so','if','then','than','also','too','only','more',
]);

const SPANISH = new Set([
  'el','la','los','las','un','una','unos','unas','y','o','pero','que','como','porque','cuando',
  'donde','quien','cual','es','son','era','eran','mi','mis','tu','tus','yo','nosotros','ellos',
  'ella','el','esto','eso','estos','esos','gracias','hola','buenas','si','no','muy','mucho','poco',
  'para','por','con','sin','sobre','entre','hasta','desde','hay','tiene','tienes','tengo','hacer',
  'hace','hoy','mañana','ayer','tambien','también','solo','sólo','mas','más','pero','aunque',
  'bueno','malo','bien','mal','verdad','claro','dale','vale','pues','entonces','ahora','luego',
]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, ' ')
    .replace(/[^a-záéíóúüñç'\s]/gi, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 0);
}

/** Puntaje simple y determinista: positivo = inglés, negativo = español. */
export function languageScore(text: string): number {
  const list = words(text);
  let score = 0;
  for (const word of list) {
    if (ENGLISH.has(word)) score += 1;
    if (SPANISH.has(word)) score -= 1;
  }
  // Señales fuertes del español que no dependen de stopwords.
  if (/[¿¡ñáéíóúü]/i.test(text)) score -= 2;
  return score;
}

export function detectLanguage(text: string, fallback: Language = 'es'): Language {
  const clean = text.trim();
  if (clean.length < 3) return fallback;
  const score = languageScore(clean);
  if (score >= 2) return 'en';
  if (score <= -2) return 'es';
  return fallback;
}

/**
 * Idioma dominante del canal: pondera los mensajes recientes y da prioridad al
 * mensaje actual cuando trae una señal clara. Ignora mensajes muy cortos.
 */
export function channelLanguage(
  history: Array<{ content: string; role?: string }>,
  current: string,
  fallback: Language = 'es',
): Language {
  const currentScore = languageScore(current);
  if (Math.abs(currentScore) >= 3 && current.trim().split(/\s+/).length >= 3) {
    return currentScore > 0 ? 'en' : 'es';
  }
  let score = currentScore * 2;
  let samples = 0;
  for (const entry of history.slice(-16)) {
    const text = entry.content?.trim() ?? '';
    if (text.length < 8 || text.split(/\s+/).length < 2) continue;
    const weight = entry.role === 'assistant' ? 0.5 : 1;
    const entryScore = languageScore(text);
    if (Math.abs(entryScore) < 1) continue;
    score += entryScore * weight;
    samples += weight;
  }
  if (samples === 0) return fallback;
  if (score > 2) return 'en';
  if (score < -2) return 'es';
  return fallback;
}

/**
 * Voz TTS para una respuesta. Solo cambia a la voz inglesa cuando el propio
 * texto es claramente inglés; el idioma dominante del canal no basta.
 */
export function ttsVoiceForText(
  text: string,
  fallback: Language,
  provider: string,
): string | undefined {
  return detectLanguage(text, fallback) === 'en' && provider === 'edge'
    ? 'en-US-AriaNeural'
    : undefined;
}
