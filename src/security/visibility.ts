import { PermissionFlagsBits } from 'discord.js';

/**
 * Regla de visibilidad entre canales de un mismo servidor.
 *
 * Un canal B es «visible desde» el canal actual A si toda persona que puede ver
 * A puede ver también B. Comparar conjuntos de miembros sería caro y frágil;
 * la aproximación segura es: B es visible desde A si B === A o si el rol
 * `@everyone` del servidor tiene `ViewChannel` en B. Un canal privado (o uno
 * cuyo permiso no se puede resolver) queda fuera.
 *
 * El cálculo se hace en una función pura con una vista mínima del canal para
 * poder probarlo sin Discord; el adaptador de discord.js vive al final.
 */

export interface ChannelVisibility {
  id: string;
  /** `true` solo si `@everyone` puede ver el canal. `undefined` = desconocido. */
  viewableByEveryone?: boolean;
}

export function isChannelVisibleFrom(
  currentChannelId: string,
  channel: ChannelVisibility,
): boolean {
  // El canal actual siempre cuenta como visible: el turno ya ocurre en él.
  if (channel.id === currentChannelId) return true;
  return channel.viewableByEveryone === true;
}

/**
 * Conjunto de canales desde los que se puede citar contenido en el canal
 * actual. Siempre incluye el canal actual; `excludeChannelIds` permite dejar
 * fuera canales con política `off` en la base.
 */
export function collectVisibleChannelIds(
  currentChannelId: string,
  channels: Iterable<ChannelVisibility>,
  options: { excludeChannelIds?: ReadonlySet<string> } = {},
): Set<string> {
  const visible = new Set<string>([currentChannelId]);
  for (const channel of channels) {
    if (channel.id === currentChannelId) continue;
    if (options.excludeChannelIds?.has(channel.id)) continue;
    if (channel.viewableByEveryone === true) visible.add(channel.id);
  }
  return visible;
}

// ------------------------------------------------------------ adaptador Discord

export interface ChannelPermissionLike {
  has(flag: bigint): boolean;
}

export interface GuildChannelLike {
  id: string;
  isTextBased?(): boolean;
  permissionsFor?(role: unknown): ChannelPermissionLike | null;
}

export interface GuildVisibilityLike {
  id: string;
  channels: { cache: ReadonlyMap<string, GuildChannelLike> };
  roles?: { everyone?: unknown };
}

export interface ChannelPolicySource {
  listChannels(limit?: number, guildId?: string): ReadonlyArray<{ id: string; policy: string }>;
}

const VISIBILITY_CACHE_TTL_MS = 60_000;
const VISIBILITY_CACHE_MAX_ENTRIES = 200;

interface VisibilityCacheEntry {
  computedAt: number;
  ids: Set<string>;
}

// La clave es el objeto guild (no su id) para que pruebas y reconexiones no
// reutilicen un cálculo de otro objeto con el mismo id. Sin timers sueltos:
// las entradas caducan al consultarse y el tamaño se acota al insertar.
const everyoneVisibleCache = new Map<object, VisibilityCacheEntry>();

/** Vacía la caché de visibilidad. Útil en pruebas o al cambiar permisos. */
export function clearVisibilityCache(): void {
  everyoneVisibleCache.clear();
}

function everyoneCanView(channel: GuildChannelLike, everyone: unknown): boolean {
  if (everyone === undefined || typeof channel.permissionsFor !== 'function') return false;
  try {
    // Si el permiso no se puede resolver, el canal NO es visible.
    return channel.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel) === true;
  } catch {
    return false;
  }
}

function channelsViewableByEveryone(
  guild: GuildVisibilityLike,
  now: number,
): Set<string> {
  const cached = everyoneVisibleCache.get(guild);
  if (cached && now - cached.computedAt < VISIBILITY_CACHE_TTL_MS) return cached.ids;

  const ids = new Set<string>();
  const everyone = guild.roles?.everyone;
  for (const channel of guild.channels.cache.values()) {
    if (!channel?.id) continue;
    if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) continue;
    if (everyoneCanView(channel, everyone)) ids.add(channel.id);
  }

  everyoneVisibleCache.set(guild, { computedAt: now, ids });
  while (everyoneVisibleCache.size > VISIBILITY_CACHE_MAX_ENTRIES) {
    const oldest = everyoneVisibleCache.keys().next().value;
    if (oldest === undefined) break;
    everyoneVisibleCache.delete(oldest);
  }
  return ids;
}

/**
 * Canales del guild desde los que el canal actual puede citar contenido.
 * Si el guild no está resoluble en caché, devuelve solo el canal actual.
 */
export function guildVisibleChannelIds(
  guild: GuildVisibilityLike | null | undefined,
  currentChannelId: string,
  options: { excludeChannelIds?: ReadonlySet<string>; now?: number } = {},
): Set<string> {
  const visible = new Set<string>([currentChannelId]);
  if (!guild) return visible;
  const now = options.now ?? Date.now();
  for (const id of channelsViewableByEveryone(guild, now)) {
    if (options.excludeChannelIds?.has(id)) continue;
    visible.add(id);
  }
  return visible;
}

/** Canales con política `off` en la base, para excluirlos de la visibilidad. */
export function offPolicyChannelIds(
  memory: ChannelPolicySource,
  guildId: string,
  limit = 10_000,
): Set<string> {
  return new Set(
    memory
      .listChannels(limit, guildId)
      .filter((channel) => channel.policy === 'off')
      .map((channel) => channel.id),
  );
}
