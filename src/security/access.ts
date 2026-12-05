import type { RuntimeSettings } from '../settings/service.js';

export interface AccessContext {
  isDM: boolean;
  guildId?: string;
  userId: string;
}

export interface AccessDecision {
  allowed: boolean;
  reason: string;
}

export function isOwner(access: RuntimeSettings['access'], userId: string): boolean {
  return access.ownerUsers.includes(userId);
}

export function isAdmin(access: RuntimeSettings['access'], userId: string): boolean {
  return isOwner(access, userId) || access.adminUsers.includes(userId);
}

export function isGuildAllowed(access: RuntimeSettings['access'], guildId: string | undefined): boolean {
  if (!guildId) return false;
  if (access.guildPolicy === 'all') return true;
  return access.guildWhitelist.includes(guildId);
}

export function isDmAllowed(access: RuntimeSettings['access'], userId: string): boolean {
  if (isAdmin(access, userId)) return true;
  if (access.dmPolicy === 'all') return true;
  if (access.dmPolicy === 'off') return false;
  return access.dmWhitelist.includes(userId);
}

export function checkAccess(settings: RuntimeSettings, context: AccessContext): AccessDecision {
  const access = settings.access;
  if (context.isDM) {
    return isDmAllowed(access, context.userId)
      ? { allowed: true, reason: 'DM autorizado' }
      : { allowed: false, reason: 'usuario fuera de la whitelist de DM' };
  }
  return isGuildAllowed(access, context.guildId)
    ? { allowed: true, reason: 'guild autorizado' }
    : { allowed: false, reason: 'guild fuera de la whitelist' };
}

export function summarizeAccess(settings: RuntimeSettings): {
  guildPolicy: string;
  guilds: number;
  dmPolicy: string;
  dmUsers: number;
  admins: number;
  owners: number;
} {
  return {
    guildPolicy: settings.access.guildPolicy,
    guilds: settings.access.guildWhitelist.length,
    dmPolicy: settings.access.dmPolicy,
    dmUsers: settings.access.dmWhitelist.length,
    admins: settings.access.adminUsers.length,
    owners: settings.access.ownerUsers.length,
  };
}
