/**
 * Etiquetas de audio de ElevenLabs (v3/v4). Marcan cómo se dice, no qué se
 * dice: risas, susurros, suspiros. El modelo las interpreta; los modelos
 * viejos las leerían en voz alta, así que ahí se quitan antes de sintetizar.
 *
 * Solo se tocan corchetes que corresponden a una etiqueta conocida: un texto
 * con "[entre corchetes]" normal se queda como está.
 */

/** Etiquetas documentadas por ElevenLabs (voz y efectos). */
const VOICE_TAGS = new Set([
  'laughs',
  'laughs harder',
  'starts laughing',
  'laughing',
  'wheezing',
  'whispers',
  'whispering',
  'sighs',
  'exhales',
  'sarcastic',
  'curious',
  'excited',
  'crying',
  'snorts',
  'mischievously',
  'shouting',
  'sings',
  'woo',
  'happy',
  'sad',
  // Comprobado con la API: el modelo no lo lee en voz alta, lo usa de dirección.
  'angry',
]);

/** Lo que Neisa escribe en español, traducido a la etiqueta que entiende el modelo. */
const ALIASES: Record<string, string> = {
  risa: 'laughs',
  risas: 'laughs',
  rie: 'laughs',
  ríe: 'laughs',
  riendo: 'laughing',
  carcajada: 'laughs',
  'carcajadas': 'laughs',
  'se ríe': 'laughs',
  'se rie': 'laughs',
  sonrie: 'happy',
  sonríe: 'happy',
  suspiro: 'sighs',
  suspira: 'sighs',
  suspirando: 'sighs',
  resopla: 'exhales',
  exhala: 'exhales',
  susurro: 'whispers',
  susurra: 'whispers',
  susurrando: 'whispering',
  llora: 'crying',
  llorando: 'crying',
  llanto: 'crying',
  grito: 'shouting',
  grita: 'shouting',
  gritando: 'shouting',
  emocionada: 'excited',
  emocionado: 'excited',
  emocionada_de: 'excited',
  sarcastica: 'sarcastic',
  sarcástica: 'sarcastic',
  curiosa: 'curious',
  curioso: 'curious',
  traviesa: 'mischievously',
  travieso: 'mischievously',
  burla: 'sarcastic',
  enojada: 'angry',
  enojado: 'angry',
  enojo: 'angry',
  molesta: 'angry',
  molesto: 'angry',
  furiosa: 'angry',
  furioso: 'angry',
  feliz: 'happy',
  triste: 'sad',
  canta: 'sings',
  tararea: 'sings',
  resoplido: 'snorts',
};

const TAG_PATTERN = /\[([^[\]\n]{1,40})\]/g;

function canonical(inner: string): string | null {
  const key = inner.trim().toLowerCase();
  if (VOICE_TAGS.has(key)) return key;
  return ALIASES[key] ?? null;
}

/** Traduce las etiquetas al inglés canónico y deja el resto del texto igual. */
export function normalizeAudioTags(text: string): string {
  return text.replace(TAG_PATTERN, (whole, inner: string) => {
    const tag = canonical(inner);
    return tag ? `[${tag}]` : whole;
  });
}

/** Quita las etiquetas de audio: para texto que se lee en el chat, no en voz. */
export function stripAudioTags(text: string): string {
  const without = text.replace(TAG_PATTERN, (whole, inner: string) =>
    canonical(inner) ? ' ' : whole,
  );
  return without.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.;!?])/g, '$1').trim();
}

/** ¿Este modelo de ElevenLabs entiende etiquetas de audio? */
export function supportsAudioTags(model: string): boolean {
  return /^eleven_v(3|4)(_turbo)?$/i.test(model.trim());
}
