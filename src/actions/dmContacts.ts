import type { Client } from 'discord.js';
import { isDmAllowed } from '../security/access.js';
import type { RuntimeSettings } from '../settings/service.js';

export interface DmContact {
  id: string;
  username: string | null;
  displayName: string | null;
  allowed: boolean;
  source: 'owner' | 'admin' | 'dm_whitelist';
}

/**
 * Personas que el owner ya autorizó para MD (o que son owner/admin). Se usan
 * para que el modelo pueda resolver un nombre a un ID sin inventarlo ni pedir
 * el ID a cada rato.
 */
export async function listDmContacts(
  client: Client,
  access: RuntimeSettings['access'],
  limit = 50,
): Promise<DmContact[]> {
  const ids = [
    ...new Set([...access.ownerUsers, ...access.adminUsers, ...access.dmWhitelist]),
  ].slice(0, Math.max(1, limit));
  const contacts: DmContact[] = [];
  for (const id of ids) {
    const cached = client.users.cache?.get?.(id);
    const user =
      cached ??
      (await client.users.fetch(id).catch(() => null));
    contacts.push({
      id,
      username: user?.username ?? null,
      displayName: user?.displayName ?? null,
      allowed: isDmAllowed(access, id),
      source: access.ownerUsers.includes(id)
        ? 'owner'
        : access.adminUsers.includes(id)
          ? 'admin'
          : 'dm_whitelist',
    });
  }
  return contacts;
}

/** Líneas compactas para el prompt; nunca se muestran tal cual en el chat. */
export function formatDmContacts(contacts: DmContact[], limit = 20): string[] {
  return contacts.slice(0, limit).map((contact) => {
    const name = contact.displayName ?? contact.username ?? contact.id;
    const handle = contact.username ? ` (@${contact.username})` : '';
    return `- ${name}${handle}: ${contact.id}${contact.allowed ? '' : ' (sin permiso actual)'}`;
  });
}
