import type { Message } from 'discord.js';
import type { Metrics } from '../observability/metrics.js';
import type { Logger } from '../logger.js';

export interface ReactionResult {
  ok: boolean;
  emoji: string;
  error?: string;
}

export async function reactToMessage(
  message: Message,
  emoji: string,
  deps: { metrics?: Metrics; logger?: Logger },
): Promise<ReactionResult> {
  const safeEmoji = normalizeEmoji(emoji);
  if (!safeEmoji) return { ok: false, emoji, error: 'emoji invalido' };
  try {
    await message.react(safeEmoji);
    deps.metrics?.counter('karakord_reactions_total', { emoji: safeEmoji });
    return { ok: true, emoji: safeEmoji };
  } catch (error) {
    deps.logger?.warn({ err: error, emoji: safeEmoji }, 'No se pudo reaccionar');
    deps.metrics?.counter('karakord_reactions_failed_total', { emoji: safeEmoji });
    return { ok: false, emoji: safeEmoji, error: String(error) };
  }
}

const ALLOWED_EMOJI = /^[\p{Extended_Pictographic}\u200D\uFE0F]+$/u;

export function normalizeEmoji(emoji: string): string | null {
  const clean = emoji.trim();
  if (!clean) return null;
  if (ALLOWED_EMOJI.test(clean) && clean.length <= 16) return clean;
  // Emojis personalizados de Discord: <:nombre:id> o <a:nombre:id>
  if (/^<a?:[a-zA-Z0-9_]{2,32}:\d{15,25}>$/.test(clean)) return clean;
  return null;
}
