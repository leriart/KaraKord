import type { Message } from 'discord.js';
import type { MessageRecord } from '../memory/store.js';
import { truncate } from '../util/text.js';

export interface MentionedUser {
  id: string;
  name: string;
}

export interface MentionAudience {
  /** El mensaje menciona a @everyone o @here. */
  mentionsEveryone: boolean;
  /** El mensaje menciona directamente al bot. */
  self: boolean;
  /** Personas mencionadas que no son el bot. */
  others: MentionedUser[];
  /** Solo hay menciones a otras personas: el mensaje no llama al bot. */
  onlyOthers: boolean;
}

function userName(mentions: Message['mentions'], id: string, fallback: string): string {
  const member = mentions.members?.get?.(id);
  const user = mentions.users?.get?.(id);
  return (
    member?.displayName ??
    user?.globalName ??
    user?.displayName ??
    user?.username ??
    fallback
  );
}

/**
 * Separa las menciones que apuntan al bot de las que apuntan a otras personas.
 * Es la señal que evita que el bot se crea destinatario de una mención ajena.
 */
export function mentionAudience(message: Message, botId?: string): MentionAudience {
  const mentions = message.mentions;
  const users = mentions?.users;
  const self = Boolean(botId && users && typeof users.has === 'function' && users.has(botId));
  const others: MentionedUser[] = [];

  if (users && typeof users.values === 'function') {
    for (const [id, user] of users) {
      if (botId && id === botId) continue;
      others.push({ id, name: userName(mentions, id, user?.username ?? id) });
    }
  }

  return {
    mentionsEveryone: Boolean(mentions?.everyone),
    self,
    others,
    onlyOthers: others.length > 0 && !self,
  };
}

/**
 * Describe a quién se menciona en el mensaje actual y qué dijo esa persona por
 * última vez. El contexto deja explícito si la mención es para el bot o para
 * otra persona: así el modelo no responde como si lo hubieran llamado cuando
 * en realidad hablaban con alguien más.
 */
export function describeMentions(
  message: Message,
  recent: MessageRecord[],
  options: { botId?: string } = {},
): string | undefined {
  const lines: string[] = [];
  const audience = mentionAudience(message, options.botId);
  if (audience.mentionsEveryone) lines.push('Menciona a @everyone/@here.');

  for (const target of audience.others) {
    const last = [...recent]
      .reverse()
      .find((entry) => entry.userId === target.id && entry.role === 'user');
    const qualifier = options.botId ? '; NO eres tú, es otra persona' : '';
    lines.push(
      `Menciona a ${target.name} (${target.id})${qualifier}.` +
        (last ? ` Su último mensaje fue: «${truncate(last.content, 180)}»` : ''),
    );
    if (lines.length >= 7) break;
  }

  if (audience.self) {
    lines.push(
      audience.others.length > 0
        ? 'También te menciona a ti directamente.'
        : 'Te menciona a ti directamente.',
    );
  }

  const roles = message.mentions?.roles;
  if (roles && typeof roles.values === 'function') {
    for (const [id, role] of roles) {
      lines.push(`Menciona el rol ${role.name ?? id} (${id}).`);
      if (lines.length >= 10) break;
    }
  }

  if (options.botId && audience.onlyOthers) {
    lines.push(
      'Las menciones de este mensaje no van dirigidas a ti. No respondas como si te hubieran llamado ni te metas en la conversación entre esas personas.',
    );
  } else if (options.botId && audience.self && audience.others.length > 0) {
    lines.push(
      'El autor te menciona a ti y también a otras personas: responde solo la parte que te corresponde y no secuestres la conversación.',
    );
  }

  return lines.length > 0 ? lines.join('\n') : undefined;
}

/**
 * Detecta peticiones del estilo «mándale un audio a Héctor» o «envíale una nota
 * de voz». Sirve para exigir un destinatario real en send_voice_note y evitar
 * que el bot publique el audio en el canal diciendo que ya se lo mandó.
 */
export function requestsVoiceNoteForOther(text?: string): boolean {
  const clean = text?.trim();
  if (!clean) return false;
  return (
    /\b(?:m[aá]ndale|env[ií]ale|p[aá]sale|mandarle|enviarle|pasarle)\b[^.!?\n]{0,90}\b(?:audio|nota(?:\s+de\s+voz)?|voz)\b/iu.test(
      clean,
    ) ||
    /\b(?:manda|env[ií]a|pasa|manda|env[ií]ame|m[aá]ndame)\b[^.!?\n]{0,90}\b(?:audio|nota(?:\s+de\s+voz)?)\b[^.!?\n]{0,40}\b(?:a|para)\s+(?:<@!?\d+>|@?[A-ZÁÉÍÓÚÑÜ][\p{L}-]{2,})/iu.test(
      clean,
    )
  );
}
