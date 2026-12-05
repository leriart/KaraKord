import type { MemoryStore } from './store.js';

export interface AuthorContextOptions {
  now?: number;
  windowDays?: number;
  maxChannels?: number;
}

function truncate(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

/**
 * Continuidad del autor en otros canales del mismo servidor: qué se habló y
 * cuándo, sin mezclar canales privados ni otros servidores. Sirve para que el
 * bot recuerde el hilo de una persona aunque cambie de canal.
 */
export function buildAuthorContext(
  memory: MemoryStore,
  userId: string,
  guildId: string,
  currentChannelId: string | undefined,
  options: AuthorContextOptions = {},
): string | undefined {
  const now = options.now ?? Date.now();
  const windowDays = options.windowDays ?? 7;
  const since = now - windowDays * 24 * 60 * 60 * 1_000;
  const channels = memory
    .channelsForUser(userId, guildId, since, (options.maxChannels ?? 3) + 1)
    .filter((entry) => entry.channelId !== currentChannelId)
    .slice(0, options.maxChannels ?? 3);

  const lines: string[] = [];
  for (const entry of channels) {
    const [episode] = memory.listEpisodes({ channelId: entry.channelId, limit: 1 });
    if (!episode || episode.createdAt < since) continue;
    const name = memory.getChannel(entry.channelId)?.name ?? entry.channelId;
    lines.push(
      '- #' + name + ' (' + episode.day + '): ' + truncate(episode.summary, 180),
    );
  }
  if (lines.length === 0) return undefined;
  return [
    'Continuidad del autor en otros canales de este servidor (privado; úsala solo si viene al caso, no la enumeres):',
    ...lines,
  ].join('\n');
}
