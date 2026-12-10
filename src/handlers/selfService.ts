import { AttachmentBuilder, type Message } from 'discord.js';
import type { HandlerDeps } from './messageCreate.js';
import { PREDICATE_LABEL } from '../memory/facts.js';
import { clearGuildContextCache } from '../memory/guildContext.js';
import type { UserProfile } from '../memory/social.js';
import { truncate } from '../util/text.js';

export type SelfServiceKind = 'show' | 'forget' | 'export' | 'optout' | 'optin';

type HandlerSettings = ReturnType<HandlerDeps['settings']['get']>;

const SHOW_PATTERNS = [
  /\bqu[eé]\s+(?:sabes|recuerdas|tienes\s+guardado)\s+(?:de|sobre)\s+m[ií](?![\p{L}\p{N}_])/iu,
  /\bwhat\s+do\s+you\s+know\s+about\s+me\b/iu,
];

const EXPORT_PATTERNS = [
  /\b(?:exporta|exportar|dame|descarga|descargar)\s+(?:todos\s+)?mis\s+datos\b/iu,
  /\bexport\s+my\s+data\b/iu,
];

const FORGET_PATTERNS = [
  /\bolv[ií]dame\b/iu,
  /\bolv[ií]da(?:te)?\s+(?:de\s+m[ií](?![\p{L}\p{N}_])|todo\s+(?:de|sobre)\s+m[ií](?![\p{L}\p{N}_]))/iu,
  /\bborra(?:r)?\s+(?:todo\s+)?(?:lo\s+que\s+sabes\s+de\s+m[ií]|mis\s+datos)(?![\p{L}\p{N}_])/iu,
  /\bforget\s+me\b/iu,
];

const PRIVATE = '(?:por\\s+(?:el\\s+)?(?:privado|md|dm)|al\\s+(?:privado|md|dm))';

// Las frases de consentimiento exigen hablar del privado o cerrar el mensaje,
// para no confundir «¿puedes escribirme un poema?» o «puedes recordarme mañana
// la cita» con un cambio de permisos.
const OPTOUT_PATTERNS = [
  new RegExp(`\\bno\\s+me\\s+(?:escribas|hables)\\s+(?:m[aá]s\\s+)?${PRIVATE}`, 'iu'),
  /\bno\s+me\s+mandes\s+(?:m[aá]s\s+)?(?:md|dm|mensajes?\s+directos?|privados?)\b/iu,
  /\bno\s+me\s+hables\s+por\s+iniciativa\b/iu,
  /\bdeja\s+de\s+escribirme\s*[.!]*$/iu,
  new RegExp(`\\bdeja\\s+de\\s+escribirme\\s+${PRIVATE}`, 'iu'),
];

const OPTIN_PATTERNS = [
  new RegExp(`\\bpuedes\\s+(?:volver\\s+a\\s+)?escribirme\\s+${PRIVATE}`, 'iu'),
  /\b(?:s[ií]\s+)?puedes\s+mandarme\s+(?:md|dm|mensajes?\s+directos?|privados?)\b/iu,
  /\b(?:ya\s+|s[ií]\s+)?puedes\s+(?:volver\s+a\s+)?(?:recordarme|guardar\s+(?:cosas|datos)\s+(?:de|sobre)\s+m[ií])\s*[.!]*$/iu,
];

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

/**
 * Detecta una petición de autoservicio de privacidad. Es una función pura:
 * no decide si el mensaje va dirigido al bot, eso lo hace el handler con
 * `isDM`/`isMentioned`.
 */
export function detectSelfServiceRequest(text: string): SelfServiceKind | null {
  const clean = text.trim();
  if (!clean) return null;
  if (matchesAny(clean, EXPORT_PATTERNS)) return 'export';
  if (matchesAny(clean, FORGET_PATTERNS)) return 'forget';
  if (matchesAny(clean, OPTOUT_PATTERNS)) return 'optout';
  if (matchesAny(clean, OPTIN_PATTERNS)) return 'optin';
  if (matchesAny(clean, SHOW_PATTERNS)) return 'show';
  return null;
}

/**
 * Borra lo que ya estaba guardado de la persona con un ámbito coherente:
 *
 * - Pedido en un SERVIDOR (`isDM: false`): solo ese servidor. Mensajes de todos
 *   sus canales (sin tope), hechos de esos canales y los globales aprendidos
 *   allí, perfil, relación, compromisos, bromas, feedback, iniciativa, estado
 *   humano y resúmenes de los canales donde participó. No toca otros servidores
 *   ni los MD.
 * - Pedido por MD (`isDM: true`): todo, en todas partes. Ese es el «olvídame»
 *   global.
 *
 * Después deja el consentimiento explícito en `false`, porque el perfil se
 * eliminó y el valor por defecto volvería a permitir memoria.
 */
export function purgeUserMemory(
  deps: HandlerDeps,
  options: { userId: string; guildId?: string; isDM: boolean; channelId: string },
): void {
  const guildKey = options.isDM ? '' : (options.guildId ?? '');
  const globalScope = options.isDM || !guildKey;
  deps.memory.deleteUserData(
    options.userId,
    globalScope ? {} : { guildId: guildKey },
  );
  if (deps.social) {
    deps.social.upsertProfile({
      userId: options.userId,
      guildId: guildKey,
      memoryConsent: false,
    });
  }
  deps.bonds?.purgeUser(options.userId, globalScope ? undefined : guildKey);
  // Las notas (`users.notes`) son globales: un olvido de servidor no las toca.
  if (globalScope) deps.memory.setUserNotes(options.userId, '');
  // El dossier del guild se cachea 5 minutos y podría seguir citando a la
  // persona; se invalida en todos los ámbitos para no servir datos borrados.
  clearGuildContextCache();
}

function factLabel(fact: { predicate: string; object: string; text?: string }): string {
  if (fact.text && fact.text.trim()) return fact.text.trim();
  const label = PREDICATE_LABEL[fact.predicate as keyof typeof PREDICATE_LABEL] ?? fact.predicate;
  return `${label}: ${fact.object}`;
}

function profileLines(profile: UserProfile | null): string[] {
  if (!profile) return [];
  const lines: string[] = [];
  if (profile.birthday) lines.push(`Cumpleaños: ${profile.birthday}`);
  if (profile.pronouns) lines.push(`Pronombres: ${profile.pronouns}`);
  if (profile.language) lines.push(`Idioma: ${profile.language}`);
  if (profile.interests.length > 0) lines.push(`Intereses: ${profile.interests.join(', ')}`);
  if (profile.dislikes.length > 0) lines.push(`Disgustos: ${profile.dislikes.join(', ')}`);
  if (profile.boundaries) lines.push(`Límites: ${profile.boundaries}`);
  if (profile.communicationStyle) lines.push(`Estilo: ${profile.communicationStyle}`);
  if (profile.notes) lines.push(`Notas: ${profile.notes}`);
  return lines;
}

interface CollectedMemory {
  facts: ReturnType<HandlerDeps['memory']['listFacts']>;
  globalFacts: ReturnType<HandlerDeps['memory']['listGlobalFacts']>;
  profile: UserProfile | null;
  commitments: NonNullable<ReturnType<NonNullable<HandlerDeps['social']>['listOpenCommitments']>>;
}

function collectMemory(
  deps: HandlerDeps,
  message: Message,
  isDM: boolean,
  guildId: string | undefined,
): CollectedMemory {
  const userId = message.author.id;
  const guildKey = isDM ? '' : (guildId ?? '');
  const facts = deps.memory.listFacts({
    userId,
    ...(isDM ? { channelId: message.channelId } : { guildId }),
    limit: 50,
  });
  const globalFacts = deps.memory.listGlobalFacts(userId, 40);
  const profile = deps.social?.getProfileForContext(userId, guildKey) ?? null;
  const commitments =
    deps.social?.listOpenCommitments({
      userId,
      ...(isDM ? { allGuilds: true } : { guildId: guildKey }),
      limit: 20,
    }) ?? [];
  return { facts, globalFacts, profile, commitments };
}

function detailText(memory: CollectedMemory): string {
  const sections: string[] = [];
  const localIds = new Set(memory.facts.map((fact) => fact.id));
  const globalOnly = memory.globalFacts.filter((fact) => !localIds.has(fact.id));

  const factLines = [...memory.facts, ...globalOnly].map((fact) => `- ${factLabel(fact)}`);
  if (factLines.length > 0) {
    sections.push(`Hechos:\n${factLines.join('\n')}`);
  }

  const profile = profileLines(memory.profile);
  if (profile.length > 0) {
    sections.push(`Perfil:\n${profile.map((line) => `- ${line}`).join('\n')}`);
  }

  if (memory.commitments.length > 0) {
    const lines = memory.commitments.map((commitment) => {
      const when = commitment.dueAt ?? commitment.followUpAt;
      const date = when ? ` (${new Date(when).toISOString().slice(0, 10)})` : '';
      return `- ${commitment.description}${date}`;
    });
    sections.push(`Compromisos abiertos:\n${lines.join('\n')}`);
  }

  if (sections.length === 0) return 'No tengo nada guardado sobre ti.';
  return truncate(`Esto es lo que tengo sobre ti:\n\n${sections.join('\n\n')}`, 1_800);
}

function summaryText(memory: CollectedMemory): string {
  const localIds = new Set(memory.facts.map((fact) => fact.id));
  const factCount = memory.facts.length + memory.globalFacts.filter((fact) => !localIds.has(fact.id)).length;
  const profile = memory.profile;
  const profileBits = profile
    ? [
        profile.birthday,
        profile.pronouns,
        profile.language,
        profile.interests.length > 0 ? 'intereses' : '',
        profile.dislikes.length > 0 ? 'disgustos' : '',
        profile.boundaries ? 'límites' : '',
        profile.communicationStyle ? 'estilo' : '',
        profile.notes ? 'notas' : '',
      ].filter(Boolean).length
    : 0;

  const parts: string[] = [];
  if (factCount > 0) parts.push(`${factCount} hecho${factCount === 1 ? '' : 's'}`);
  if (profileBits > 0) parts.push('tu perfil');
  if (memory.commitments.length > 0) {
    parts.push(`${memory.commitments.length} compromiso${memory.commitments.length === 1 ? '' : 's'}`);
  }

  if (parts.length === 0) return 'No tengo casi nada guardado sobre ti.';
  return `Tengo ${parts.join(', ')} guardado${parts.length === 1 ? '' : 's'} sobre ti.`;
}

function consentPatch(kind: 'optout' | 'optin', text: string): {
  dmConsent?: boolean;
  proactiveConsent?: boolean;
  memoryConsent?: boolean;
} {
  if (kind === 'optout') {
    if (/\biniciativa\b/iu.test(text)) return { proactiveConsent: false };
    if (/\bdeja\s+de\s+escribirme\b/iu.test(text)) {
      return { dmConsent: false, proactiveConsent: false };
    }
    return { dmConsent: false };
  }
  if (/\b(?:recordarme|guardar)\b/iu.test(text)) return { memoryConsent: true };
  return { dmConsent: true, proactiveConsent: true };
}

async function trySendDm(
  message: Message,
  payload: string | { content: string; files?: AttachmentBuilder[] },
): Promise<boolean> {
  const author = message.author as unknown as {
    send?: (value: unknown) => Promise<unknown>;
  };
  if (typeof author.send !== 'function') return false;
  try {
    await author.send({
      ...(typeof payload === 'string' ? { content: payload } : payload),
      allowedMentions: { parse: [] },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ejecuta una acción de autoservicio de privacidad y responde en tono natural.
 * Devuelve siempre `true`: el handler ya decidió que la petición va dirigida
 * al bot.
 */
export async function handleSelfService(
  message: Message,
  deps: HandlerDeps,
  _settings: HandlerSettings,
  kind: SelfServiceKind,
): Promise<boolean> {
  const userId = message.author.id;
  const isDM = !message.inGuild();
  const guildId = message.guildId ?? undefined;
  const memory = collectMemory(deps, message, isDM, guildId);

  switch (kind) {
    case 'show': {
      const detail = detailText(memory);
      const summary = summaryText(memory);
      if (isDM) {
        await message.reply({ content: detail, allowedMentions: { parse: [] } });
      } else {
        const sent = await trySendDm(message, detail);
        await message.reply({
          content: sent
            ? `${summary} El detalle completo te lo dejé por privado.`
            : `${summary} No pude mandarte el detalle por privado; si quieres, escríbeme por MD.`,
          allowedMentions: { parse: [] },
        });
      }
      break;
    }
    case 'export': {
      const data = {
        exportedAt: new Date().toISOString(),
        userId,
        guildId: guildId ?? null,
        isDm: isDM,
        facts: memory.facts,
        globalFacts: memory.globalFacts,
        profile: memory.profile,
        commitments: memory.commitments,
      };
      const file = new AttachmentBuilder(
        Buffer.from(JSON.stringify(data, null, 2), 'utf8'),
        { name: 'mis-datos.json' },
      );
      if (isDM) {
        await message.reply({
          content: 'Ahí tienes todo lo que guardo sobre ti.',
          files: [file],
          allowedMentions: { parse: [] },
        });
      } else {
        const sent = await trySendDm(message, {
          content: 'Tus datos, como pediste.',
          files: [file],
        });
        await message.reply({
          content: sent
            ? 'Te mandé tus datos por privado.'
            : 'No pude mandarte los datos por privado; revisa que puedas recibir MD.',
          allowedMentions: { parse: [] },
        });
      }
      break;
    }
    case 'forget': {
      purgeUserMemory(deps, {
        userId,
        guildId,
        isDM,
        channelId: message.channelId,
      });
      await message.reply({
        content: isDM
          ? 'Listo, borré todo lo que tenía guardado sobre ti: mensajes, hechos, perfil y resúmenes, aquí y en todos los servidores.'
          : 'Listo, borré lo que tenía guardado sobre ti en este servidor: mensajes de todos sus canales, hechos, perfil y resúmenes. Tus conversaciones privadas y lo de otros servidores siguen intactos; si quieres borrarlo todo, pídemelo por MD.',
        allowedMentions: { parse: [] },
      });
      break;
    }
    case 'optout':
    case 'optin': {
      const patch = consentPatch(kind, message.content);
      if (deps.social) {
        deps.social.upsertProfile({
          userId,
          guildId: isDM ? '' : (guildId ?? ''),
          ...patch,
        });
      }
      const reply =
        kind === 'optout'
          ? patch.proactiveConsent === false && patch.dmConsent === undefined
            ? 'Listo, no tomaré la iniciativa contigo.'
            : 'Listo, no te escribiré por privado.'
          : patch.memoryConsent === true
            ? 'Listo, volveré a recordar lo que me cuentes.'
            : 'Listo, te escribiré por privado cuando venga al caso.';
      await message.reply({ content: reply, allowedMentions: { parse: [] } });
      break;
    }
  }

  deps.memory.audit({
    actor: userId,
    action: `privacy.${kind}`,
    target: userId,
    detail: { channelId: message.channelId, isDm: isDM },
  });
  return true;
}
