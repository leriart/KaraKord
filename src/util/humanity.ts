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
