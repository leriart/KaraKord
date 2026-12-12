import { createHash } from 'node:crypto';

export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'a', 'en', 'y', 'o',
  'u', 'que', 'qué', 'es', 'son', 'fue', 'ser', 'esta', 'está', 'este', 'esto', 'estos', 'estas',
  'por', 'para', 'con', 'sin', 'se', 'su', 'sus', 'mi', 'mis', 'tu', 'tus', 'me', 'te', 'nos',
  'le', 'les', 'lo', 'ya', 'muy', 'mas', 'más', 'pero', 'si', 'sí', 'no', 'como', 'cómo',
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'and', 'or', 'is', 'are', 'was', 'were', 'it',
  'this', 'that', 'for', 'with', 'my', 'your', 'i', 'you', 'we', 'they', 'he', 'she', 'be',
  'hola', 'oye', 'pues', 'nada', 'algo', 'todo', 'aqui', 'aquí', 'alli', 'allí', 'cuando',
  'quien', 'quién', 'donde', 'dónde', 'porque', 'porqué', 'tambien', 'también', 'solo', 'sólo',
]);

export function tokenize(text: string): string[] {
  return normalize(text)
    .split(/[^a-z0-9ñ]+/u)
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

export function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

export function truncate(text: string, max: number, suffix = '…'): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - suffix.length)).trimEnd() + suffix;
}

/**
 * Divide un mensaje de Discord sin romper bloques de codigo si es posible.
 * Discord limita a 2000 caracteres; usamos un margen configurable.
 */
export function splitParagraphs(content: string, max = 1_900): string[] {
  const clean = content.replace(/\r\n/g, '\n').trim();
  if (clean.length === 0) return [];
  const paragraphs = clean.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  if (paragraphs.length <= 1) return splitMessage(clean, max);
  const chunks: string[] = [];
  for (const paragraph of paragraphs) chunks.push(...splitMessage(paragraph, max));
  if (chunks.length <= 3) return chunks;
  const head = chunks.slice(0, 2);
  const tail = chunks.slice(2).join('\n\n');
  return [...head, ...splitMessage(tail, max)];
}

export function splitMessage(content: string, max = 1_900): string[] {
  const clean = content.replace(/\r\n/g, '\n').trim();
  if (clean.length === 0) return [];
  if (clean.length <= max) return [clean];

  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = -1;
    const paragraph = window.lastIndexOf('\n\n');
    if (paragraph > max * 0.4) cut = paragraph + 2;
    if (cut < 0) {
      const newline = window.lastIndexOf('\n');
      if (newline > max * 0.5) cut = newline + 1;
    }
    if (cut < 0) {
      const space = window.lastIndexOf(' ');
      if (space > max * 0.5) cut = space + 1;
    }
    if (cut < 0) cut = max;
    const piece = rest.slice(0, cut).trim();
    if (piece) chunks.push(piece);
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/**
 * Si el modelo se quedó sin tokens, el texto termina a mitad de frase («¿Quedó
 * como»). Se recorta a la última frase completa para no publicar un cabo suelto.
 */
export function trimIncompleteEnding(text: string, minLength = 60): string {
  const clean = String(text ?? '').trimEnd();
  if (clean.length < minLength) return clean;
  if (/[.!?…"'»)\]]$/.test(clean)) return clean;
  const cut = Math.max(
    clean.lastIndexOf('. '),
    clean.lastIndexOf('? '),
    clean.lastIndexOf('! '),
    clean.lastIndexOf('… '),
  );
  return cut > 30 ? clean.slice(0, cut + 1).trimEnd() : clean;
}


/**
 * Introduce una errata de vez en cuando: cambia dos letras de una palabra y
 * devuelve la palabra correcta para corregirla con un asterisco. Nunca toca
 * URLs, menciones, código ni palabras cortas.
 */
export function maybeTypo(
  text: string,
  options: { chance?: number; rng?: () => number; minLength?: number; force?: boolean } = {},
): { text: string; corrected?: string } {
  // En tests, siempre determinista: una errata aleatoria rompe aserciones.
  if (process.env.VITEST && !options.force) return { text };
  const chance = options.chance ?? 0.015;
  const rng = options.rng ?? Math.random;
  if (text.length < (options.minLength ?? 40)) return { text };
  if (rng() >= chance) return { text };

  const candidates: Array<{ word: string; index: number }> = [];
  const pattern = /[a-záéíóúñü]{5,}/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const index = match.index;
    const before = index > 0 ? text[index - 1] : '';
    if (before && /[/:@#&=._-]/.test(before)) continue;
    if (text.slice(index + match[0].length, index + match[0].length + 1) === '@') continue;
    candidates.push({ word: match[0], index });
  }
  if (candidates.length === 0) return { text };

  const target = candidates[Math.floor(rng() * candidates.length)];
  if (!target) return { text };
  const word = target.word;
  const at = 1 + Math.floor(rng() * (word.length - 2));
  const typo = word.slice(0, at) + word[at + 1] + word[at] + word.slice(at + 2);
  return {
    text: text.slice(0, target.index) + typo + text.slice(target.index + word.length),
    corrected: word,
  };
}

export function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function jaccard(a: string, b: string): number {
  const setA = new Set(tokenize(a));
  const setB = new Set(tokenize(b));
  if (setA.size === 0 && setB.size === 0) return 1;
  let intersection = 0;
  for (const token of setA) if (setB.has(token)) intersection += 1;
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Quita del inicio de una respuesta los párrafos que repiten literalmente el
 * mensaje anterior del bot. Evita que el modelo se copie a sí mismo al abrir.
 */
export function stripRepeatedPrefix(text: string, previous?: string | null): string {
  const prev = previous?.replace(/\s+/g, ' ').trim() ?? '';
  if (prev.length < 20) return text;
  const parts = text.split(/\n{2,}|\n/);
  let start = 0;
  while (start < parts.length) {
    const normalized = parts[start].replace(/\s+/g, ' ').trim();
    if (!normalized) {
      start += 1;
      continue;
    }
    if (normalized === prev || jaccard(normalized, prev) >= 0.6) {
      start += 1;
      continue;
    }
    if (normalized.startsWith(prev)) {
      parts[start] = normalized.slice(prev.length).replace(/^[\s,;:.¡!¿?-]+/, '').trim();
      if (!parts[start]) start += 1;
    }
    break;
  }
  return parts.slice(start).join('\n').trim();
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~>#|]/g, ' ')
    .replace(/<@!?\d+>/g, ' ')
    .replace(/<@&\d+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripEmojis(text: string): string {
  return text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ');
}

export function analyzeLanguage(text: string): 'es' | 'en' {
  const normalized = normalize(text);
  const english = /\b(the|and|you|what|how|why|where|when|is|are|my|your|thanks|please|hello)\b/g;
  const spanish = /\b(el|la|que|como|porque|cuando|donde|gracias|hola|mi|tu|eres|estas)\b/g;
  const en = (normalized.match(english) ?? []).length;
  const es = (normalized.match(spanish) ?? []).length;
  return en > es ? 'en' : 'es';
}

export function formatDuration(ms: number): string {
  if (ms < 1_000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

export function parseCsv(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}
