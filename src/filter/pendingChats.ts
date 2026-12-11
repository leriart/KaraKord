/**
 * Decide a qué chat vale la pena volver en un pulso de iniciativa.
 *
 * Antes se tomaba el primer canal con actividad en las últimas 2 h, sin mirar
 * si el bot ya había contestado ni si alguien le había hablado a él. Aquí cada
 * chat recibe un puntaje según lo que de verdad queda pendiente y se elige el
 * mejor; si ninguno llega al mínimo, no se vuelve a ninguno.
 */

export interface PendingMessage {
  id: string;
  userId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: number;
  replyToId?: string;
}

export interface PendingChannelInput {
  channelId: string;
  messages: PendingMessage[];
}

export interface PendingIdentity {
  /** Id del bot en Discord. */
  botId?: string;
  /** Nombres con los que la gente lo llama. */
  names: string[];
}

export interface PendingScore {
  channelId: string;
  userId: string;
  score: number;
  reasons: string[];
}

const MINUTE = 60_000;
const MIN_SCORE = 3;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function addressesBot(message: PendingMessage, identity: PendingIdentity, botMessageIds: Set<string>): boolean {
  if (message.replyToId && botMessageIds.has(message.replyToId)) return true;
  if (identity.botId && message.content.includes(`<@${identity.botId}>`)) return true;
  if (identity.botId && message.content.includes(`<@!${identity.botId}>`)) return true;
  const names = identity.names.map((name) => name.trim()).filter((name) => name.length >= 3);
  if (names.length === 0) return false;
  const pattern = new RegExp(`(?:^|[^\\p{L}])(?:${names.map(escapeRegex).join('|')})(?:$|[^\\p{L}])`, 'iu');
  return pattern.test(message.content);
}

function isQuestion(text: string): boolean {
  return /[?¿]/.test(text);
}

/** Puntaje de un chat; 0 o negativo significa que no hay nada pendiente. */
export function scorePendingChat(
  input: PendingChannelInput,
  identity: PendingIdentity,
  now = Date.now(),
): PendingScore | null {
  const { messages } = input;
  if (messages.length === 0) return null;
  const last = messages[messages.length - 1];
  if (!last) return null;
  const reasons: string[] = [];
  let score = 0;

  const ageMin = (now - last.createdAt) / MINUTE;
  // Un chat demasiado fresco se deja en paz; uno demasiado viejo ya se enfrió.
  if (ageMin < 4) return null;
  if (ageMin > 180) return null;

  const botMessageIds = new Set(messages.filter((m) => m.role === 'assistant').map((m) => m.id));
  const lastBotIndex = messages.map((m) => m.role).lastIndexOf('assistant');
  const after = lastBotIndex === -1 ? messages : messages.slice(lastBotIndex + 1);
  const humansAfter = after.filter((m) => m.role === 'user');

  if (last.role === 'assistant') {
    // El bot habló al final: solo es pendiente si hizo una pregunta y pasó
    // un rato razonable. Si no, insistir es hablar solo.
    if (isQuestion(last.content) && ageMin >= 20) {
      score += 1;
      reasons.push('su última pregunta sigue sin respuesta');
    } else {
      return null;
    }
  } else {
    const directed = humansAfter.filter((m) => addressesBot(m, identity, botMessageIds));
    if (directed.length > 0) {
      score += 6;
      reasons.push('alguien le habló a ella y no contestó');
    }
    const questions = humansAfter.filter((m) => isQuestion(m.content));
    if (questions.length > 0) {
      score += 2;
      reasons.push('hay una pregunta sin responder');
    }
    if (humansAfter.length >= 3) {
      score += 1;
      reasons.push('varios mensajes seguidos sin respuesta suya');
    }
    // Frescura: lo reciente pesa más que lo de hace horas.
    if (ageMin <= 30) score += 2;
    else if (ageMin <= 90) score += 1;
  }

  // Un chat donde el bot ya habló mucho últimamente no necesita más.
  const recentBot = messages.filter((m) => m.role === 'assistant' && now - m.createdAt < 30 * MINUTE).length;
  if (recentBot >= 3) {
    score -= 3;
    reasons.push('ya habló mucho en este chat');
  }

  // Charla entre otras personas: no es asunto del bot.
  const humans = new Set(humansAfter.map((m) => m.userId));
  const anyDirected = humansAfter.some((m) => addressesBot(m, identity, botMessageIds));
  if (humans.size >= 2 && !anyDirected) {
    score -= 3;
    reasons.push('hablan entre ellos');
  }

  const author = [...messages].reverse().find((m) => m.role === 'user');
  if (!author) return null;
  return { channelId: input.channelId, userId: author.userId, score, reasons };
}

/** Elige el chat con más pendiente, o null si ninguno lo merece. */
export function pickPendingChat(
  channels: PendingChannelInput[],
  identity: PendingIdentity,
  now = Date.now(),
  minScore = MIN_SCORE,
): PendingScore | null {
  let best: PendingScore | null = null;
  for (const channel of channels) {
    const result = scorePendingChat(channel, identity, now);
    if (!result || result.score < minScore) continue;
    if (!best || result.score > best.score) best = result;
  }
  return best;
}
