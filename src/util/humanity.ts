import { escapeRegExp, normalize } from './text.js';

const FILLER_OPENERS = new Set([
  'claro',
  'por supuesto',
  'entendido',
  'perfecto',
  'de acuerdo',
  'listo',
  'vale',
  'ok',
  'okay',
]);

const ASSISTANT_OPENERS: RegExp[] = [
  /^(?:como (?:un |una )?(?:asistente|ia|inteligencia artificial|modelo de lenguaje))[,.:;]?\s+/iu,
];

function openingWord(text: string): string | undefined {
  const first = normalize(text)
    .replace(/^[«"“'¡¿\s]+/, '')
    .split(/[\s,.:;!?…]+/)
    .filter(Boolean)[0];
  return first && FILLER_OPENERS.has(first) ? first : undefined;
}

/**
 * Detecta mensajes que no son una respuesta, sino una explicación de por qué
 * el bot no responde. Una persona simplemente se calla; nunca narra su propio
 * silencio ni el juicio interno de participación.
 */
const META_SILENCE_WHOLE =
  /^(?:no hay nada que (?:responder|decir|aportar)|no me (?:menciona|mencionan|busca|buscan|habla|hablan|est[aá] mencionando)|no es para m[ií]|no va dirigido a m[ií]|es un saludo|el mensaje es un saludo|me mantengo al margen|no voy a responder|no tengo nada que aportar|no aporta nada|no intervengo|no es una conversaci[oó]n conmigo|no me incumbe|no me corresponde responder)\b/iu;

const META_SILENCE_SENTENCE =
  /^(?:no hay nada que (?:responder|decir|aportar)|no me (?:menciona|mencionan|busca|buscan|habla|hablan)|es un saludo|el mensaje es un saludo|no voy a responder|me mantengo al margen|no tengo nada que aportar|no intervengo|no me corresponde responder|no es una conversaci[oó]n conmigo)\b/iu;

/**
 * Quita frases en las que el bot explica por qué no responde. Una persona
 * simplemente se calla; el juicio interno de participación nunca se publica.
 * Si queda contenido válido, se conserva; si todo era una explicación de
 * silencio, el resultado queda vacío.
 */
export function stripMetaSilence(text: string): string {
  const clean = text.trim();
  if (!clean) return '';
  const wholeSentences = clean.split(/(?<=[.!?…])\s+/u).filter(Boolean);
  if (
    wholeSentences.length === 1 &&
    clean.length <= 200 &&
    META_SILENCE_WHOLE.test(clean)
  ) {
    return '';
  }

  const keptLines: string[] = [];
  for (const line of clean.split(/\n+/)) {
    const sentences = line.split(/(?<=[.!?…])\s+/u);
    const kept = sentences
      .map((sentence) => sentence.trim())
      .filter((sentence) => sentence.length > 0 && !META_SILENCE_SENTENCE.test(sentence));
    if (kept.length > 0) keptLines.push(kept.join(' ').trim());
  }
  return keptLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Quita marcadores internos de herramientas que algunos modelos filtran como
 * texto (por ejemplo `<|DSML|>` o bloques `invoke/parameter`). Nunca deben
 * llegar al chat: parecen basura y delatan el andamiaje.
 */
export function stripToolMarkers(text: string): string {
  let out = text;
  // Elimina el bloque completo de llamada, incluido su contenido, antes de
  // limpiar los marcadores sueltos que hayan quedado.
  out = out.replace(/<\|[^<>]*calls[^<>]*>[\s\S]*?<\/\|[^<>]*calls[^<>]*>/gi, ' ');
  out = out.replace(/<\|?[^<>]*(?:DSML|function_calls|tool_calls|invoke|parameter)[^<>]*\|?>/gi, ' ');
  out = out.replace(/<\|[^<>|]*\|>/g, ' ');
  out = out.replace(/\bDSML\b/gi, ' ');
  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Quita etiquetas internas que nunca deben verse en el chat: el prefijo
 * `[KaraKord]` de los avisos al owner, la fórmula "Necesito tu permiso:" y la
 * línea "Motivo: …" que la acompaña. Si la etiqueta no está, no toca nada.
 */
export function stripInternalTags(text: string): string {
  const clean = text.trim();
  if (!/^\[KaraKord\]/i.test(clean)) return clean;
  let out = clean.replace(/^\s*\[KaraKord\]\s*/i, '');
  out = out.replace(/^\s*Necesito tu permiso:\s*/i, '');
  out = out.replace(/^\s*Motivo:\s.*$/gim, '');
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

export function isMetaSilence(text: string): boolean {
  return text.trim().length > 0 && stripMetaSilence(text).trim().length === 0;
}

/**
 * Pule una respuesta ya generada para que no suene a asistente ni repita
 * muletillas. Es deliberadamente conservador: solo quita fórmulas claras y
 * deja intacto el contenido.
 */
export function humanizeReplyText(
  text: string,
  options: {
    authorName?: string;
    previousBotText?: string;
  } = {},
): string {
  let result = text.trim();
  if (!result) return result;

  for (const pattern of ASSISTANT_OPENERS) {
    result = result.replace(pattern, '').trim();
  }

  const previous = options.previousBotText?.trim();
  if (previous && result) {
    const previousOpener = openingWord(previous);
    const currentOpener = openingWord(result);
    if (previousOpener && currentOpener && previousOpener === currentOpener) {
      result = result
        .replace(new RegExp(`^[«"“'¡¿\\s]*${escapeRegExp(currentOpener)}\\b[,.!¡?¿—–-]*\\s*`, 'iu'), '')
        .trim();
    }
  }

  const author = options.authorName?.trim();
  if (author && previous && result) {
    const normalizedAuthor = normalize(author);
    const previousHasAuthor = new RegExp(
      `(?:^|[^a-z0-9])${escapeRegExp(normalizedAuthor)}(?:[^a-z0-9]|$)`,
      'i',
    ).test(normalize(previous));
    const startsWithAuthor = new RegExp(
      `^[«"“'¡¿\\s]*${escapeRegExp(author)}\\s*[,:]\\s*`,
      'iu',
    ).test(result);
    if (previousHasAuthor && startsWithAuthor) {
      result = result.replace(
        new RegExp(`^[«"“'¡¿\\s]*${escapeRegExp(author)}\\s*[,:]\\s*`, 'iu'),
        '',
      ).trim();
    }
  }

  return result;
}
