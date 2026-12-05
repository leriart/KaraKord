export interface StyleProfile {
  messages: number;
  avgWords: number;
  emojiRate: number;
  questionRate: number;
  exclamationRate: number;
  lowercase: boolean;
  slangRate: number;
}

const SLANG = /\b(?:jaja(?:ja)*|jeje|xd+|xq|q\b|porfa|bro|güey|wey|nene|tío|tio|chido|padre|sale|va|nel|simón|simon)\b/i;

export function analyzeStyle(texts: string[]): StyleProfile | null {
  const clean = texts.map((text) => text.trim()).filter((text) => text.length > 0);
  if (clean.length < 2) return null;
  let words = 0;
  let emojis = 0;
  let questions = 0;
  let exclamations = 0;
  let lowercase = 0;
  let slang = 0;
  for (const text of clean) {
    words += text.split(/\s+/).filter(Boolean).length;
    emojis += (text.match(/\p{Extended_Pictographic}/gu) ?? []).length;
    if (/[?¿]/.test(text)) questions += 1;
    if (/[!¡]/.test(text)) exclamations += 1;
    if (/^[a-záéíóúüñ]/.test(text)) lowercase += 1;
    if (SLANG.test(text)) slang += 1;
  }
  return {
    messages: clean.length,
    avgWords: words / clean.length,
    emojiRate: emojis / clean.length,
    questionRate: questions / clean.length,
    exclamationRate: exclamations / clean.length,
    lowercase: lowercase / clean.length >= 0.6,
    slangRate: slang / clean.length,
  };
}

/** Frase compacta para el prompt; sin datos identificables. */
export function formatStyle(profile: StyleProfile | null): string | undefined {
  if (!profile) return undefined;
  const length =
    profile.avgWords <= 5 ? 'mensajes muy cortos' : profile.avgWords <= 12 ? 'mensajes cortos' : 'mensajes largos';
  const bits = [length];
  if (profile.lowercase) bits.push('suele escribir en minúsculas');
  if (profile.emojiRate >= 0.4) bits.push('usa emojis con frecuencia');
  else if (profile.emojiRate > 0) bits.push('usa algún emoji');
  if (profile.slangRate >= 0.4) bits.push('registro informal y coloquial');
  else if (profile.slangRate > 0) bits.push('algún toque informal');
  if (profile.questionRate >= 0.5) bits.push('hace muchas preguntas');
  if (profile.exclamationRate >= 0.5) bits.push('usa exclamaciones');
  return bits.join(', ');
}
