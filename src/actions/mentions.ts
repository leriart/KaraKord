import type { Message } from 'discord.js';
import type { MessageRecord } from '../memory/store.js';
import { truncate } from '../util/text.js';

/**
 * Describe a quién se menciona en el mensaje actual y qué dijo esa persona por
 * última vez. Así el modelo entiende menciones como "@Alex" sin depender de
 * IDs sueltos y puede seguir el hilo correcto.
 */
export function describeMentions(message: Message, recent: MessageRecord[]): string | undefined {
  const lines: string[] = [];
  const mentions = message.mentions;
  if (mentions?.everyone) lines.push('Menciona a @everyone/@here.');

  const users = mentions?.users;
  if (users && typeof users.values === 'function') {
    for (const [id, user] of users) {
      const member = mentions.members?.get?.(id);
      const name =
        member?.displayName ??
        user.globalName ??
        user.displayName ??
        user.username ??
        id;
      const last = [...recent].reverse().find((entry) => entry.userId === id && entry.role === 'user');
      lines.push(
        `Menciona a ${name} (${id})${last ? `; su último mensaje fue: «${truncate(last.content, 180)}»` : ''}.`,
      );
      if (lines.length >= 7) break;
    }
  }

  const roles = mentions?.roles;
  if (roles && typeof roles.values === 'function') {
    for (const [id, role] of roles) {
      lines.push(`Menciona el rol ${role.name ?? id} (${id}).`);
      if (lines.length >= 10) break;
    }
  }

  return lines.length > 0 ? lines.join('\n') : undefined;
}
