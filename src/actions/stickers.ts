import type { Guild } from 'discord.js';

/**
 * Catálogo de stickers del servidor.
 *
 * Discord no incluye los stickers del guild en todos los payloads, así que si
 * la caché está vacía se pide una vez y se reintenta con un intervalo amplio.
 * El agente y el juez comparten este catálogo para elegir IDs reales.
 */

export interface GuildStickerInfo {
  id: string;
  name: string;
}

const fetchAttempts = new Map<string, number>();
const RETRY_AFTER_MS = 5 * 60_000;

export async function listGuildStickers(
  guild: Guild | null | undefined,
): Promise<GuildStickerInfo[]> {
  const cache = guild?.stickers?.cache;
  if (!guild || !cache) return [];
  if (cache.size === 0) {
    const last = fetchAttempts.get(guild.id) ?? 0;
    if (Date.now() - last >= RETRY_AFTER_MS) {
      fetchAttempts.set(guild.id, Date.now());
      await guild.stickers.fetch().catch(() => undefined);
    }
  }
  return [...cache.values()]
    .filter((sticker) => sticker.available !== false)
    .map((sticker) => ({ id: sticker.id, name: sticker.name }));
}

/**
 * Busca un sticker por ID o por nombre. Devuelve `null` si no hay coincidencia;
 * el llamador decide si puede usar un sticker genérico.
 */
export function findGuildSticker(
  stickers: readonly GuildStickerInfo[],
  input: { id?: string; query?: string },
): GuildStickerInfo | null {
  if (stickers.length === 0) return null;

  if (input.id) {
    const byId = stickers.find((sticker) => sticker.id === input.id);
    if (byId) return byId;
  }

  const needle = input.query?.trim().toLowerCase();
  if (!needle) return null;
  const exact = stickers.find((sticker) => sticker.name.toLowerCase().includes(needle));
  if (exact) return exact;

  const words = needle.split(/\s+/).filter((word) => word.length >= 3);
  if (words.length === 0) return null;
  return (
    stickers.find((sticker) => {
      const name = sticker.name.toLowerCase();
      return words.some((word) => name.includes(word));
    }) ?? null
  );
}
