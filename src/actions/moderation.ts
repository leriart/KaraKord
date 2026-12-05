export interface ModerationVerdict {
  spam: boolean;
  reason?: string;
}

const INVITE = /(?:discord\.(?:gg|com\/invite)\/|discord\.me\/)[a-zA-Z0-9-]+/gi;
const PHISHING = /(?:free\s+nitro|discord\s+gift|dlscord|steamcommunity\.com\/gift|airdrop)/i;
const EVERYONE = /@(?:everyone|here)/i;

/**
 * Moderacion conservadora. Solo marca spam evidente; no borra opiniones,
 * discusiones ni mensajes con enlaces normales.
 */
export function inspectMessage(content: string, mentionCount = 0): ModerationVerdict {
  const invites = content.match(INVITE)?.length ?? 0;
  if (invites >= 3) return { spam: true, reason: `${invites} invitaciones en un mensaje` };
  if (PHISHING.test(content) && /https?:\/\//i.test(content)) {
    return { spam: true, reason: 'posible phishing' };
  }
  if (mentionCount >= 10) return { spam: true, reason: `${mentionCount} menciones` };
  if (EVERYONE.test(content) && content.length > 500) {
    return { spam: true, reason: '@everyone en mensaje largo' };
  }
  if (/(.)\1{60,}/.test(content)) return { spam: true, reason: 'caracteres repetidos' };
  return { spam: false };
}
