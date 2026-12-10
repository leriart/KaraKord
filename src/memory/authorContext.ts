import type { MemoryStore } from './store.js';

export interface AuthorContextOptions {
  now?: number;
  windowDays?: number;
  maxChannels?: number;
  /**
   * Canales del mismo servidor desde los que se puede citar contenido en el
   * canal actual, con el mismo criterio que `buildPersonalContext`. Si no se
   * pasa, el valor por defecto es el seguro: solo el canal actual (que aquí se
   * excluye porque este bloque es de «otros canales») y el contenido sin canal
   * atribuible, así que en la práctica no se cita nada.
   */
  visibleChannelIds?: ReadonlySet<string> | readonly string[];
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
  const rawVisible = options.visibleChannelIds;
  const visibleChannels: ReadonlySet<string> | undefined =
    rawVisible === undefined
      ? undefined
      : rawVisible instanceof Set
        ? rawVisible
        : new Set(rawVisible as readonly string[]);
  // Sin conjunto explícito solo entraría el canal actual, que este bloque
  // excluye a propósito: es preferible callar antes que citar un canal que la
  // gente del canal actual no puede ver.
  const channelVisible = (channelId: string): boolean => {
    if (channelId === currentChannelId) return false;
    if (!visibleChannels) return false;
    return visibleChannels.has(channelId);
  };
  const channels = memory
    .channelsForUser(userId, guildId, since, (options.maxChannels ?? 3) + 1)
    .filter((entry) => channelVisible(entry.channelId))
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
