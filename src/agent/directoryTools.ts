/**
 * Directorio de lo que el bot tiene a su alcance: servidores permitidos y sus
 * canales de texto. Sirve para que, hablando por MD o desde otro servidor, sepa
 * a dónde puede escribir en vez de decir que «no alcanza» un sitio.
 *
 * Un owner/admin ve todos los servidores permitidos. Una persona normal solo ve
 * los canales del servidor donde está hablando.
 */
import { truncate } from '../util/text.js';

interface DirectoryChannelLike {
  id: string;
  name?: string | null;
  type?: number;
  parent?: { name?: string | null } | null;
  topic?: string | null;
  isTextBased?: () => boolean;
  isVoiceBased?: () => boolean;
  isThread?: () => boolean;
  permissionsFor?: (member: unknown) => { has(flag: bigint | string): boolean } | null;
}

export interface DirectoryGuildLike {
  id: string;
  name?: string;
  memberCount?: number;
  members?: { me?: unknown };
  channels?: { cache?: { values(): Iterable<DirectoryChannelLike> } };
}

export interface DirectoryPolicy {
  /** ¿El servidor pasa la política de acceso (lista permitida)? */
  guildAllowed(guildId: string): boolean;
  /** Canal apagado o ignorado: no se lista. */
  channelBlocked(channelId: string): boolean;
}

/** Servidores donde el bot está y tiene permitido participar. */
export function listServers(input: {
  guilds: Iterable<DirectoryGuildLike>;
  policy: DirectoryPolicy;
  admin: boolean;
  currentGuildId?: string;
}): Record<string, unknown> {
  const servers = [...input.guilds]
    .filter((guild) => input.policy.guildAllowed(guild.id))
    .filter((guild) => input.admin || guild.id === input.currentGuildId)
    .slice(0, 40)
    .map((guild) => ({
      id: guild.id,
      name: guild.name ?? guild.id,
      members: guild.memberCount ?? null,
      current: guild.id === input.currentGuildId,
    }));
  return {
    servers,
    ...(servers.length === 0
      ? { hint: 'No hay servidores permitidos a tu alcance desde aquí.' }
      : { hint: 'Usa list_channels con el id del servidor para ver a qué canales puedes escribir.' }),
  };
}

function isWritableText(channel: DirectoryChannelLike, me: unknown): boolean {
  if (typeof channel.isThread === 'function' && channel.isThread()) return false;
  if (typeof channel.isVoiceBased === 'function' && channel.isVoiceBased()) return false;
  const textual =
    typeof channel.isTextBased === 'function'
      ? channel.isTextBased()
      : channel.type === 0 || channel.type === 5;
  if (!textual) return false;
  if (!me || typeof channel.permissionsFor !== 'function') return true;
  try {
    const permissions = channel.permissionsFor(me);
    return Boolean(permissions?.has('ViewChannel') && permissions.has('SendMessages'));
  } catch {
    return false;
  }
}

/** Canales de texto de un servidor donde el bot puede escribir. */
export function listChannels(input: {
  guild: DirectoryGuildLike | undefined;
  policy: DirectoryPolicy;
  query?: string;
  limit?: number;
}): Record<string, unknown> {
  const { guild } = input;
  if (!guild || !input.policy.guildAllowed(guild.id)) {
    return { error: 'servidor no disponible' };
  }
  const needle = input.query?.trim().toLowerCase();
  const limit = Math.max(1, Math.min(60, input.limit ?? 40));
  const channels = [...(guild.channels?.cache?.values() ?? [])]
    .filter((channel) => isWritableText(channel, guild.members?.me))
    .filter((channel) => !input.policy.channelBlocked(channel.id))
    .filter((channel) => !needle || (channel.name ?? '').toLowerCase().includes(needle))
    .slice(0, limit)
    .map((channel) => ({
      id: channel.id,
      name: channel.name ?? channel.id,
      category: channel.parent?.name ?? null,
      ...(channel.topic ? { topic: truncate(channel.topic, 120) } : {}),
    }));
  return {
    server: { id: guild.id, name: guild.name ?? guild.id },
    channels,
    ...(channels.length === 0
      ? { hint: 'No encontré canales de texto donde puedas escribir con ese nombre.' }
      : {}),
  };
}

/** Texto corto para confirmar una entrega hecha en otro sitio. */
export function deliveryConfirmation(input: {
  what: string;
  channelName?: string | null;
  guildName?: string | null;
  recipientName?: string | null;
  url?: string;
}): string {
  const where = input.recipientName
    ? `por privado a ${input.recipientName}`
    : input.channelName
      ? `en #${input.channelName}${input.guildName ? ` de ${input.guildName}` : ''}`
      : 'donde me pediste';
  return `Listo, ya mandé ${input.what} ${where}.${input.url ? ` ${input.url}` : ''}`;
}
