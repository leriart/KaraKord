import { jaccard, normalize, tokenize } from './text.js';

/**
 * Motivo por el que no conviene mandar otro DM casi igual, o null si el
 * mensaje es nuevo. Evita el doble saludo: dos turnos seguidos acaban
 * presentándose dos veces con la misma persona.
 */
export function repeatedDmReason(
  lastBot: { content?: string | null; createdAt: number } | undefined,
  text: string,
  now = Date.now(),
  windowMs = 45 * 60_000,
  threshold = 0.5,
): string | null {
  if (!lastBot) return null;
  if (now - lastBot.createdAt > windowMs) return null;
  const previous = normalize(lastBot.content ?? '');
  const next = normalize(text);
  if (!previous || !next) return null;

  const similarity = jaccard(previous, next);
  // Contención: cuánto del mensaje más corto ya estaba dicho. Sirve cuando el
  // segundo saludo añade frases y el Jaccard se queda corto.
  const setA = new Set(tokenize(previous));
  const setB = new Set(tokenize(next));
  let shared = 0;
  for (const token of setA) if (setB.has(token)) shared += 1;
  const containment = shared / Math.max(1, Math.min(setA.size, setB.size));

  const bothIntroduce = /\bsoy neisa\b/.test(previous) && /\bsoy neisa\b/.test(next);
  const repeated =
    similarity >= threshold ||
    containment >= 0.7 ||
    (bothIntroduce && similarity >= 0.25);
  if (!repeated) return null;
  return 'ya le escribiste algo muy parecido hace menos de una hora; no repitas el mensaje ni el saludo';
}

/**
 * Motivo para no escribirle otra vez por MD a alguien que aún no respondió al
 * último mensaje del bot (en las últimas 24 h), o null si se puede escribir.
 * `transcript` va en orden cronológico.
 */
export function unansweredDmReason(
  transcript: Array<{ role: string; createdAt: number }>,
  now = Date.now(),
  windowMs = 24 * 3_600_000,
): string | null {
  const lastBot = [...transcript].reverse().find((message) => message.role === 'assistant');
  if (!lastBot || now - lastBot.createdAt >= windowMs) return null;
  const answered = transcript.some(
    (message) => message.role === 'user' && message.createdAt > lastBot.createdAt,
  );
  return answered
    ? null
    : 'ya le escribiste por MD y todavía no te responde; espera su respuesta antes de insistir';
}

/**
 * Motivo para no volver a presentarse por MD con alguien a quien el bot ya se
 * presentó (en cualquier mensaje reciente, no solo en el último), o null.
 * `transcript` va en orden cronológico.
 */
export function alreadyIntroducedReason(
  transcript: Array<{ role: string; content?: string | null; createdAt: number }>,
  text: string,
  now = Date.now(),
  windowMs = 7 * 24 * 3_600_000,
): string | null {
  const intro = /\b(?:soy|me llamo)\s+neisa\b|\bme presento\b/i;
  if (!intro.test(normalize(text)) && !intro.test(text)) return null;
  const previous = transcript.find(
    (message) =>
      message.role === 'assistant' &&
      now - message.createdAt < windowMs &&
      (intro.test(message.content ?? '') || intro.test(normalize(message.content ?? ''))),
  );
  return previous
    ? 'ya te presentaste con esta persona por MD; no vuelvas a presentarte ni a saludar como si fuera la primera vez'
    : null;
}
