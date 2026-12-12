export interface TextualToolCall {
  name: string;
  args: Record<string, unknown>;
  raw: string;
}

const CALL_PATTERN = /\[\[\s*([a-zA-Z_][\w-]*)\s+([\s\S]*?)\]\]/g;

function decodeValue(value: string): string {
  return value.replace(/\\(["'\\ntr])/g, (_match, char: string) => {
    if (char === 'n') return '\n';
    if (char === 't') return '\t';
    if (char === 'r') return '';
    return char;
  });
}

function parseArguments(body: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const pattern =
    /([a-zA-Z_][\w-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s]+))/g;
  for (const match of body.matchAll(pattern)) {
    const key = match[1];
    if (!key) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    args[key] = decodeValue(value);
  }
  return args;
}

function cleanText(text: string): string {
  return text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extrae llamadas a herramientas que el modelo escribió como texto en vez de
 * usar function calling, por ejemplo:
 *
 * [[send_voice_note text="Hola" userId="123" style="warm"]]
 *
 * Solo se aceptan nombres de herramientas disponibles y una sintaxis con
 * argumentos. Las directivas conocidas del chat (`[[send:...]]`, `[[voice]]`,
 * `[[poll:...]]`, etc.) no se tocan aquí.
 */
export function parseTextualToolCalls(
  text: string,
  allowed: Iterable<string>,
): { text: string; calls: TextualToolCall[] } {
  const allowedNames = new Set([...allowed].map((name) => name.toLowerCase()));
  const calls: TextualToolCall[] = [];
  if (allowedNames.size === 0) return { text, calls };

  const cleaned = text.replace(CALL_PATTERN, (raw, rawName: string, body: string) => {
    const name = rawName.toLowerCase();
    if (!allowedNames.has(name)) return raw;
    if (!body.includes('=')) return raw;
    const args = parseArguments(body);
    if (Object.keys(args).length === 0) return raw;
    calls.push({ name, args, raw });
    return '';
  });

  return { text: cleanText(cleaned), calls };
}

/**
 * Red de seguridad final: elimina cualquier directiva `[[...]]` que haya
 * quedado sin procesar. El chat nunca debe ver sintaxis interna de herramientas.
 */
export function stripResidualDirectives(text: string): string {
  const complete = text.replace(/\[\[\s*[a-zA-Z_][\w-]*(?:\s+[\s\S]*?)?\]\]/g, '');
  // También cubre el marcador cortado sin argumentos: «hola [[reply_to».
  const partial = complete.replace(/\[\[\s*[a-zA-Z_][\w-]*(?:[\s:][\s\S]*)?\]?\s*$/g, '');
  return cleanText(partial);
}
