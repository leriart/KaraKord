import type { Guild } from 'discord.js';

/** Emoji personalizado del servidor, con el mention exacto que espera Discord. */
export interface GuildEmojiInfo {
  id: string;
  name: string;
  animated: boolean;
  mention: string;
}

/**
 * Lista los emojis personalizados que el bot ya conoce. No consulta la API:
 * la caché de guilds llega con `GUILD_CREATE` y se mantiene actualizada.
 */
export function listGuildEmojis(
  guild: Guild | null | undefined,
  limit = 40,
): GuildEmojiInfo[] {
  const cache = guild?.emojis?.cache;
  if (!cache) return [];
  const emojis: GuildEmojiInfo[] = [];
  for (const emoji of cache.values()) {
    if (emoji.available === false) continue;
    const name = emoji.name?.trim();
    if (!name) continue;
    const animated = emoji.animated === true;
    emojis.push({
      id: emoji.id,
      name,
      animated,
      mention: `<${animated ? 'a' : ''}:${name}:${emoji.id}>`,
    });
    if (emojis.length >= limit) break;
  }
  return emojis;
}

/**
 * Resuelve un emoji por mention, ID o nombre. Devuelve `null` si parece un
 * emoji personalizado pero no pertenece a este servidor.
 */
export function resolveGuildEmoji(
  emojis: readonly GuildEmojiInfo[],
  raw: string,
): GuildEmojiInfo | null {
  const value = raw.trim();
  if (!value) return null;

  const mention = /^<a?:([\w]+):(\d{15,25})>$/.exec(value);
  if (mention) {
    return emojis.find((emoji) => emoji.id === mention[2]) ?? null;
  }
  if (/^\d{15,25}$/.test(value)) {
    return emojis.find((emoji) => emoji.id === value) ?? null;
  }
  return emojis.find((emoji) => emoji.name.toLowerCase() === value.toLowerCase()) ?? null;
}
