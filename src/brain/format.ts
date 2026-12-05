export interface ResponseEnvelope {
  text: string;
  voice: boolean;
  mention: boolean;
  mentions: string[];
}

/** Extrae el campo text aunque el modelo haya dejado comillas sin escapar. */
function looseText(trimmed: string): string | null {
  const match = /"text"\s*:\s*"/.exec(trimmed);
  if (!match) return null;
  let index = match.index + match[0].length;
  let out = '';
  while (index < trimmed.length) {
    const char = trimmed[index];
    if (char === '\\') {
      const next = trimmed[index + 1];
      if (next === 'n') out += '\n';
      else if (next === 't') out += '\t';
      else if (next === 'r') continue;
      else if (next === '"') out += '"';
      else if (next === '\\') out += '\\';
      else if (next !== undefined) out += next;
      index += 2;
      continue;
    }
    if (char === '"') {
      const rest = trimmed.slice(index + 1).trimStart();
      // Si lo que sigue es el cierre del objeto, esta comilla cierra el texto.
      if (rest.startsWith(',') || rest.startsWith('}') || rest.startsWith(']')) break;
      out += '"';
      index += 1;
      continue;
    }
    out += char;
    index += 1;
  }
  const text = out.trim();
  return text.length > 0 ? text : null;
}

function looseBoolean(trimmed: string, key: string): boolean {
  return new RegExp('"' + key + '"\\s*:\\s*true').test(trimmed);
}

function looseMentions(trimmed: string): string[] {
  const match = /"mentions"\s*:\s*\[([^\]]*)\]/.exec(trimmed);
  if (!match?.[1]) return [];
  return [...match[1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]).slice(0, 5);
}

/** Formato de respuesta del modelo: JSON con texto y decisión de voz. */
export function parseResponseEnvelope(raw: string): ResponseEnvelope | null {
  const trimmed = raw
    .trim()
    .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
    .replace(/\x60\x60\x60$/i, '')
    .trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const candidate = trimmed.slice(start, end + 1);
  try {
    const value = JSON.parse(candidate) as Record<string, unknown>;
    const text =
      typeof value.text === 'string'
        ? value.text
        : typeof value.message === 'string'
          ? value.message
          : null;
    if (text === null) return null;
    const mentions = Array.isArray(value.mentions)
      ? value.mentions.filter((entry): entry is string => typeof entry === 'string').slice(0, 5)
      : [];
    return { text, voice: value.voice === true, mention: value.mention === true, mentions };
  } catch {
    // Reparación para JSON inválido por comillas sin escapar dentro de "text".
    const text = looseText(candidate);
    if (!text) return null;
    return {
      text,
      voice: looseBoolean(candidate, 'voice'),
      mention: looseBoolean(candidate, 'mention'),
      mentions: looseMentions(candidate),
    };
  }
}

/** true si el texto parece el sobre JSON crudo del modelo. */
export function looksLikeRawEnvelope(text: string): boolean {
  return /"text"\s*:/.test(text) && /"voice"\s*:/.test(text);
}
