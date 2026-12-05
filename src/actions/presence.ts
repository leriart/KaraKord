import type { Guild } from 'discord.js';

interface ActivityLike {
  type: number;
  name: string;
  details?: string | null;
  state?: string | null;
}

interface MemberLike {
  id: string;
  displayName: string;
  user: { bot: boolean };
  presence?: { status?: string; activities?: ActivityLike[] } | null;
}

interface VoiceStateLike {
  channelId?: string | null;
  id: string;
  member?: MemberLike | null;
}

export interface PresenceMember {
  id: string;
  name: string;
  status: string;
  customStatus?: string;
  activities: string[];
}

export interface VoiceParticipant {
  id: string;
  name: string;
  status?: string;
  activities: string[];
}

export interface VoiceRoom {
  channelId: string;
  channelName: string;
  members: VoiceParticipant[];
}

export interface PresenceSnapshot {
  online: number;
  members: PresenceMember[];
  voice: VoiceRoom[];
  hasPresenceData: boolean;
}

function activityLabel(activity: ActivityLike): string | undefined {
  switch (activity.type) {
    case 0:
      return 'jugando a ' + activity.name + (activity.details ? ' (' + activity.details + ')' : '');
    case 1:
      return 'transmitiendo ' + activity.name;
    case 2:
      return 'escuchando ' + activity.name + (activity.details ? ' — ' + activity.details : '');
    case 3:
      return 'viendo ' + activity.name;
    case 5:
      return 'compitiendo en ' + activity.name;
    default:
      return undefined;
  }
}

function customStatusOf(member: MemberLike): string | undefined {
  const custom = member.presence?.activities?.find((activity) => activity.type === 4);
  return custom?.state?.trim() || undefined;
}

function activitiesOf(member: MemberLike): string[] {
  return (member.presence?.activities ?? [])
    .filter((activity) => activity.type !== 4)
    .map(activityLabel)
    .filter((value): value is string => Boolean(value))
    .slice(0, 3);
}

/** Foto compacta de quién está conectado y en qué anda. */
export function collectPresence(guild: Guild | null | undefined, options: { limit?: number } = {}): PresenceSnapshot {
  if (!guild) return { online: 0, members: [], voice: [], hasPresenceData: false };
  const limit = Math.max(1, Math.min(30, options.limit ?? 12));
  const memberCache = (guild as unknown as { members?: { cache?: Map<string, MemberLike> } }).members?.cache;
  const all = [...(memberCache?.values() ?? [])].filter((member) => !member.user.bot);
  const hasPresenceData = all.some((member) => Boolean(member.presence));
  const onlineMembers = all
    .filter((member) => {
      const status = member.presence?.status;
      return status !== undefined && status !== 'offline';
    })
    .sort((a, b) => {
      const order: Record<string, number> = { online: 0, idle: 1, dnd: 2 };
      return (order[a.presence?.status ?? 'online'] ?? 3) - (order[b.presence?.status ?? 'online'] ?? 3);
    })
    .slice(0, limit)
    .map((member) => ({
      id: member.id,
      name: member.displayName,
      status: member.presence?.status ?? 'offline',
      customStatus: customStatusOf(member),
      activities: activitiesOf(member),
    }));

  const rooms = new Map<string, VoiceRoom>();
  const voiceStates = (guild as unknown as { voiceStates?: { cache?: Map<string, VoiceStateLike> } }).voiceStates?.cache;
  const channelCache = (guild as unknown as { channels?: { cache?: Map<string, { name?: string }> } }).channels?.cache;
  for (const state of voiceStates?.values() ?? []) {
    if (!state.channelId) continue;
    const channel = channelCache?.get(state.channelId);
    const member = state.member ?? memberCache?.get(state.id);
    if (!member) continue;
    const room = rooms.get(state.channelId) ?? {
      channelId: state.channelId,
      channelName: channel?.name ?? state.channelId,
      members: [],
    };
    room.members.push({
      id: member.id,
      name: member.displayName,
      status: member.presence?.status,
      activities: activitiesOf(member),
    });
    rooms.set(state.channelId, room);
  }

  return {
    online: onlineMembers.length,
    members: onlineMembers,
    voice: [...rooms.values()].slice(0, 6),
    hasPresenceData,
  };
}

/** Dos o tres líneas para el prompt; sin IDs ni datos sensibles. */
export function formatPresenceContext(snapshot: PresenceSnapshot): string | undefined {
  const lines: string[] = [];
  if (snapshot.hasPresenceData) {
    const people = snapshot.members.slice(0, 8).map((member) => {
      const bits = [member.name + ' (' + member.status + ')'];
      if (member.customStatus) bits.push('«' + member.customStatus + '»');
      if (member.activities.length > 0) bits.push(member.activities.join('; '));
      return bits.join(' ');
    });
    if (people.length > 0) lines.push('Conectados ahora: ' + people.join(' | '));
  }
  if (snapshot.voice.length > 0) {
    lines.push(
      'En voz: ' +
        snapshot.voice
          .map((room) => '#' + room.channelName + ': ' + room.members.map((member) => member.name).join(', '))
          .join(' | '),
    );
  }
  return lines.length > 0 ? lines.join('\n') : undefined;
}
