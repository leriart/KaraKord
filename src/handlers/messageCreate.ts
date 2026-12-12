import { ChannelType, type Client, type Message } from 'discord.js';
import { basename } from 'node:path';
import {
  decideContextually,
  isAddressedToBot,
  mentionsPersona,
  type ChannelPolicy,
  type ParticipationCapabilities,
} from '../filter/participation.js';
import { formatParticipationHistory, summarizeChannelActivity } from '../filter/conversation.js';
import { analyzeConversationDynamics } from '../filter/dynamics.js';
import { enrichMessage } from '../actions/attachments.js';
import { incomingAttachments } from '../util/incomingAttachments.js';
import { describeMentions, mentionAudience } from '../actions/mentions.js';
import { referenceContext } from '../actions/reference.js';
import {
  canSend,
  createInvite,
  createNativePoll,
  evaluateActionPolicy,
  forwardMessage,
  lastActorActionAt,
  pinMessage,
  stripActionDirectives,
  unpinMessage,
  type ActionPolicyDecision,
  type GatedAction,
} from '../actions/discordActions.js';
import type { GifService } from '../actions/gifs.js';
import { MEME_TEMPLATES, type MemeService } from '../actions/memes.js';
import { extractUrls, fetchLinkPreview } from '../actions/links.js';
import { buildMemeUrl, searchTenorGif } from '../actions/media.js';
import { reactToMessage } from '../actions/reactions.js';
import { listGuildEmojis } from '../actions/emojis.js';
import { listGuildStickers } from '../actions/stickers.js';
import type { VoiceManager } from '../voice/manager.js';
import type { SttService } from '../voice/stt.js';
import { isQuietNow, safeTimezone } from '../util/ids.js';
import { sleep } from '../util/async.js';
import { truncate } from '../util/text.js';
import { beginInflight } from '../util/inflight.js';
import {
  extractFacts,
  PREDICATE_LABEL,
  type ExtractedFact,
  type FactPredicate,
} from '../memory/facts.js';
import { extractCommitments, extractProfileHints } from '../human/signals.js';
import { collectImageParts } from '../actions/vision.js';
import { describeReferenceAppearance } from '../actions/imagePrompt.js';
import { relationshipDelta } from '../human/feedback.js';
import { estimateEnergy, moodForEnergy } from '../human/mood.js';
import { shouldLateReply } from '../human/rhythm.js';
import type { TypingTracker } from '../human/perception.js';
import { BurstCoordinator } from './burst.js';
import type { MemoryStore } from '../memory/store.js';
import type { SocialMemory } from '../memory/social.js';
import type { CostService } from '../observability/cost.js';
import type { Metrics } from '../observability/metrics.js';
import type { SettingsService } from '../settings/service.js';
import type { VoiceLinePort } from '../human/personaVoice.js';
import type { Logger } from '../logger.js';
import type { ResponseOptions, ResponseService } from '../actions/responder.js';
import { handleDmApprovalReply } from './dmApproval.js';
import { looksLikeRedoRequest, type AgentService } from '../agent/service.js';
import type { ReminderService } from '../scheduler/reminders.js';
import { inspectMessage } from '../actions/moderation.js';
import { checkAccess, isAdmin } from '../security/access.js';
import type { Brain } from '../brain/types.js';
import type { AppConfig } from '../config.js';

export interface ScheduledReplyInput {
  messageId: string;
  channelId: string;
  guildId?: string;
  authorId: string;
  createdAt: number;
  delayMs: number;
  options: ResponseOptions;
  proactive?: boolean;
}

export interface HandlerDeps {
  client: Client;
  brain: Brain;
  /** Cerebro especializado para decidir participación; si falta, usa `brain`. */
  judgeBrain?: Brain;
  /** Redacta los avisos (recordatorio apuntado, dibujo encargado…) con voz propia. */
  voiceLine?: VoiceLinePort;
  /** Cerebro para extraer recuerdos; si falta, usa `brain`. */
  extractionBrain?: Brain;
  /** Vínculos (bromas, apodos): se purgan cuando alguien pide que lo olviden. */
  bonds?: { purgeUser(userId: string, guildId?: string): number };
  memory: MemoryStore;
  social?: SocialMemory;
  settings: SettingsService;
  cost: CostService;
  metrics: Metrics;
  responder: ResponseService;
  agent?: AgentService;
  gifs?: GifService;
  memes?: MemeService;
  reminders?: ReminderService;
  logger: Logger;
  config: AppConfig;
  voice?: VoiceManager;
  stt?: SttService;
  ffmpeg?: string;
  fetchImpl?: typeof fetch;
  scheduleReply?: (input: ScheduledReplyInput) => void;
  /** Programa un chequeo para decidir si retomar una conversación. */
  scheduleConversationCheck?: (input: {
    messageId: string;
    replyMessageId?: string;
    channelId: string;
    guildId?: string;
    userId: string;
    at: number;
  }) => void;
  typingTracker?: TypingTracker;
  /** Agrupa mensajes seguidos de la misma persona. */
  bursts?: BurstCoordinator;
}

const STABLE_GLOBAL_PREDICATES = new Set([
  'name',
  'birthday',
  'lives_in',
  'from',
  'age',
  'works_at',
  'works_as',
  'studies',
  'pet_name',
  'favorite',
  'likes',
  'dislikes',
]);

function isSupportedChannel(message: Message): boolean {
  if (!message.inGuild()) return true;
  return (
    message.channel.type === ChannelType.GuildText ||
    message.channel.type === ChannelType.GuildAnnouncement ||
    message.channel.type === ChannelType.PublicThread ||
    message.channel.type === ChannelType.PrivateThread
  );
}

function isNameMentioned(content: string, name: string): boolean {
  const text = content.toLowerCase();
  const target = name.trim().toLowerCase();
  if (target.length < 2) return false;
  let start = text.indexOf(target);
  while (start !== -1) {
    const before = start === 0 ? '' : text[start - 1];
    const after = text[start + target.length] ?? '';
    const isBoundary = (char: string) => char === '' || !/[\p{L}\p{N}_]/u.test(char);
    if (isBoundary(before) && isBoundary(after)) return true;
    start = text.indexOf(target, start + 1);
  }
  return false;
}

function isMentioned(message: Message, client: Client, botName?: string): boolean {
  if (!client.user) return false;
  if (
    message.mentions.users.has(client.user.id) ||
    message.content.includes('<@' + client.user.id + '>') ||
    message.content.includes('<@!' + client.user.id + '>')
  ) {
    return true;
  }

  const names = new Set<string>();
  if (botName) names.add(botName);
  if (client.user.username) names.add(client.user.username);
  if (client.user.globalName) names.add(client.user.globalName);
  if (message.inGuild()) {
    const nickname = message.guild?.members?.me?.nickname;
    if (nickname) names.add(nickname);
  }

  for (const name of names) {
    if (isNameMentioned(message.content, name)) return true;
  }
  return false;
}

async function isReplyToBot(message: Message, client: Client): Promise<boolean> {
  if (!message.reference?.messageId || !client.user) return false;
  try {
    const referenced = await message.fetchReference();
    return referenced.author.id === client.user.id;
  } catch {
    return false;
  }
}

function channelPolicy(record: { policy: ChannelPolicy }): ChannelPolicy {
  return record.policy;
}


function sanitizeHistoryEntries<T extends { content: string }>(entries: T[]): T[] {
  return entries.map((entry) => {
    const content = stripActionDirectives(entry.content);
    return content === entry.content ? entry : { ...entry, content };
  });
}

const ACTION_AUDIT_NAMES: Partial<Record<GatedAction, string>> = {
  invite: 'invite.create',
  poll: 'poll.create',
  thread: 'thread.create',
};

function actionPolicyFor(
  deps: HandlerDeps,
  message: Message,
  settings: ReturnType<HandlerDeps['settings']['get']>,
  action: GatedAction,
  channelId = message.channelId,
): ActionPolicyDecision {
  const auditAction = ACTION_AUDIT_NAMES[action];
  return evaluateActionPolicy({
    action,
    message,
    ownerUsers: settings.access.ownerUsers,
    adminUsers: settings.access.adminUsers,
    channelPolicy: deps.memory.getChannel(channelId)?.policy,
    ...(auditAction
      ? {
          lastActionAt: lastActorActionAt(
            deps.memory.listAudit(200),
            auditAction,
            message.author.id,
            channelId,
          ),
        }
      : {}),
  });
}

/**
 * Un «reenvía …» imperativo y sin negación. En caso de duda (pregunta, deseo,
 * charla sobre reenviar) se deja pasar al flujo normal de conversación.
 */
function isImperativeForward(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  if (/\b(?:no|nunca|jam[aá]s|ni)\b[^.!?\n]{0,25}\b(?:reenv\w*|forward)\b/i.test(text)) {
    return false;
  }
  return /^(?:<@!?\d+>\s*)?(?:k+ar+a?k+o?r?d?[,\s:]+)?(?:por\s+favor[,\s]+)?(?:reenv[ií]a|reenv[ií]ame|reenv[ií]alo|reenv[ií]ala|reenviar|forward)\b/i.test(
    text,
  );
}

function hasNegatedRequest(content: string, verbs: string): boolean {
  return new RegExp(
    `\\b(?:no|nunca|jam[aá]s|ni)\\b[^.!?\\n]{0,25}\\b(?:${verbs})\\b`,
    'i',
  ).test(content);
}

async function handleSocialAction(
  message: Message,
  deps: HandlerDeps,
  settings: ReturnType<HandlerDeps['settings']['get']>,
): Promise<boolean> {
  if (!message.inGuild() || !message.guild) return false;
  const content = message.content.trim();
  if (!content) return false;

  const reject = async (
    reply: string,
    action: GatedAction,
    decision: ActionPolicyDecision,
  ): Promise<true> => {
    deps.memory.audit({
      actor: message.author.id,
      action: 'action.denied',
      target: message.channelId,
      detail: {
        action,
        reason: decision.reason,
        userId: message.author.id,
        channelId: message.channelId,
      },
    });
    await message.reply({ content: reply, allowedMentions: { parse: [] } });
    return true;
  };

  // Solo se intercepta un reenvío pedido de forma imperativa y sin negación:
  // «no quiero reenviar esto» es charla normal, no una orden.
  if (settings.humanity.actions.forwards && isImperativeForward(content)) {
    const decision = actionPolicyFor(deps, message, settings, 'publish');
    if (!decision.allowed) {
      return reject('Eso lo puede pedir alguien con permisos de moderación.', 'publish', decision);
    }
    const mentioned = message.mentions.channels.first();
    const id = /<#(\d+)>/.exec(content)?.[1];
    const name = /#([\p{L}\p{N}_-]{2,100})/u.exec(content)?.[1];
    const target =
      mentioned ??
      (id ? message.guild.channels.cache.get(id) : undefined) ??
      (name
        ? [...message.guild.channels.cache.values()].find(
            (channel) =>
              'name' in channel &&
              typeof channel.name === 'string' &&
              channel.name.toLowerCase() === name.toLowerCase(),
          )
        : undefined);
    if (!target) {
      await message.reply({
        content: 'Dime a qué canal lo reenvío, por ejemplo: “reenvía esto a #general”.',
        allowedMentions: { parse: [] },
      });
      return true;
    }
    const targetParentId = (target as unknown as { parentId?: string | null }).parentId;
    const targetParentOff = Boolean(
      targetParentId && deps.memory.getChannel(targetParentId)?.policy === 'off',
    );
    if (deps.memory.getChannel(target.id)?.policy === 'off' || targetParentOff) {
      return reject('No puedo publicar en ese canal.', 'publish', {
        allowed: false,
        reason: 'channel-off',
      });
    }
    const targetChannel = target as unknown as Parameters<typeof canSend>[0];
    if (typeof targetChannel.permissionsFor === 'function') {
      const targetMember = message.member;
      if (targetMember && !canSend(targetChannel, targetMember)) {
        return reject('No tienes permiso para publicar en ese canal.', 'publish', {
          allowed: false,
          reason: 'missing-permission',
        });
      }
      const botMember = message.guild.members?.me;
      if (botMember && !canSend(targetChannel, botMember)) {
        return reject('No tengo permiso para publicar en ese canal.', 'publish', {
          allowed: false,
          reason: 'missing-permission',
        });
      }
    }
    const result = await forwardMessage(message, target.id);
    deps.memory.audit({
      actor: settings.identity.name,
      action: 'message.forward',
      target: target.id,
      detail: {
        messageId: message.id,
        userId: message.author.id,
        channelId: message.channelId,
        ok: result.ok,
        error: result.error,
      },
    });
    await message.reply({
      content: result.ok
        ? `Reenviado a ${'name' in target && target.name ? `#${target.name}` : 'el canal'}.`
        : 'No pude reenviar el mensaje; revisa mis permisos.',
      allowedMentions: { parse: [] },
    });
    return true;
  }

  if (
    settings.humanity.actions.invites &&
    /\b(?:invitaci[oó]n|invite)\b/i.test(content) &&
    /\b(?:crea|crear|genera|generar|dame|p[aá]same|pasame|manda|env[ií]a)\b/i.test(content) &&
    !hasNegatedRequest(content, 'crea|crear|genera|generar|dame|pasa|manda|env[ií]a')
  ) {
    const decision = actionPolicyFor(deps, message, settings, 'invite');
    if (!decision.allowed) {
      const retry = Math.max(1, Math.ceil((decision.retryAfterMs ?? 0) / 1_000));
      return reject(
        decision.reason === 'cooldown'
          ? `Espera ${retry} s antes de pedir otra invitación.`
          : 'No puedo crear invitaciones aquí; necesitas permisos para invitar.',
        'invite',
        decision,
      );
    }
    if (!('createInvite' in message.channel)) {
      await message.reply({ content: 'Este canal no permite crear invitaciones.', allowedMentions: { parse: [] } });
      return true;
    }
    const invite = await createInvite(
      message.channel as unknown as Parameters<typeof createInvite>[0],
      { maxAge: 3_600, maxUses: 0 },
    );
    deps.memory.audit({
      actor: settings.identity.name,
      action: 'invite.create',
      target: message.channelId,
      detail: {
        ok: invite.ok,
        code: invite.code,
        userId: message.author.id,
        channelId: message.channelId,
      },
    });
    await message.reply({
      content: invite.ok && invite.url
        ? `Aquí tienes: ${invite.url}`
        : 'No pude crear la invitación; revisa mis permisos.',
      allowedMentions: { parse: [] },
    });
    return true;
  }

  if (
    settings.humanity.actions.pins &&
    /\b(?:desfija|desfijar|unpin|quita el pin)\b/i.test(content) &&
    !hasNegatedRequest(content, 'desfija|desfijar|unpin|quita')
  ) {
    const decision = actionPolicyFor(deps, message, settings, 'publish');
    if (!decision.allowed) {
      return reject('No puedo quitar pines aquí; necesitas permisos de moderación.', 'publish', decision);
    }
    const result = await unpinMessage(message);
    deps.memory.audit({
      actor: settings.identity.name,
      action: 'message.unpin',
      target: message.id,
      detail: {
        userId: message.author.id,
        channelId: message.channelId,
        ok: result.ok,
        error: result.error,
      },
    });
    await message.reply({
      content: result.ok ? 'Listo, quité el pin.' : 'No pude quitar el pin.',
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (
    settings.humanity.actions.pins &&
    /\b(?:fija|fijar|ancla|anclar|pin)\b/i.test(content) &&
    /\b(?:este|mi|el)\s+mensaje\b/i.test(content) &&
    !hasNegatedRequest(content, 'fija|fijar|ancla|anclar|pin')
  ) {
    const decision = actionPolicyFor(deps, message, settings, 'publish');
    if (!decision.allowed) {
      return reject('No puedo fijar mensajes aquí; necesitas permisos de moderación.', 'publish', decision);
    }
    const result = await pinMessage(message);
    deps.memory.audit({
      actor: settings.identity.name,
      action: 'message.pin',
      target: message.id,
      detail: {
        userId: message.author.id,
        channelId: message.channelId,
        ok: result.ok,
        error: result.error,
      },
    });
    await message.reply({
      content: result.ok ? 'Listo, fijé el mensaje.' : 'No pude fijarlo; revisa mis permisos.',
      allowedMentions: { parse: [] },
    });
    return true;
  }

  if (settings.humanity.actions.polls && !/\bno\b[^.!?\n]{0,30}\bencuesta\b/i.test(content)) {
    const pollBody = /(?:haz|crea|pon|lanza|una)?\s*encuesta\s*(?:sobre|de|:)?\s*(.+)/i.exec(content)?.[1];
    const parts = pollBody
      ?.split('|')
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts && parts.length >= 3) {
      const decision = actionPolicyFor(deps, message, settings, 'poll');
      if (!decision.allowed) {
        const retry = Math.max(1, Math.ceil((decision.retryAfterMs ?? 0) / 1_000));
        return reject(
          decision.reason === 'cooldown'
            ? `Espera ${retry} s antes de lanzar otra encuesta.`
            : 'No puedo lanzar encuestas aquí; pídeselo a alguien con permisos.',
          'poll',
          decision,
        );
      }
      const [question, ...answers] = parts;
      const poll = await createNativePoll(
        message.channel as unknown as Parameters<typeof createNativePoll>[0],
        { question: question ?? 'Encuesta', answers: answers.slice(0, 10), durationHours: 24 },
      );
      if (poll) {
        deps.memory.recordMessage({
          id: poll.id,
          channelId: message.channelId,
          guildId: message.guildId ?? undefined,
          userId: message.client.user?.id ?? 'bot',
          authorName: settings.identity.name,
          role: 'assistant',
          content: `[Encuesta] ${question}`,
        });
        deps.memory.audit({
          actor: settings.identity.name,
          action: 'poll.create',
          target: poll.id,
          detail: {
            question,
            answers,
            userId: message.author.id,
            channelId: message.channelId,
          },
        });
        return true;
      }
      await message.reply({
        content: 'No pude crear la encuesta; revisa mis permisos o el formato.',
        allowedMentions: { parse: [] },
      });
      return true;
    }
  }

  return false;
}

async function handleReminderRequest(
  message: Message,
  deps: HandlerDeps,
  settings: ReturnType<HandlerDeps['settings']['get']>,
): Promise<boolean> {
  if (!deps.reminders) return false;
  const content = message.content.trim();
  if (!/^(?:recu[eé]rdame|av[ií]same)\b/i.test(content)) return false;
  const whenPattern =
    /(?:en\s+\d{1,4}\s+(?:minutos?|horas?|d[ií]as?|semanas?)|pasado\s+ma[nñ]ana(?:\s+a\s+las\s+\d{1,2}(?::\d{2})?)?|ma[nñ]ana(?:\s+a\s+las\s+\d{1,2}(?::\d{2})?)?|hoy(?:\s+a\s+las\s+\d{1,2}(?::\d{2})?)?|el\s+(?:domingo|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado)(?:\s+a\s+las\s+\d{1,2}(?::\d{2})?)?|el\s+\d{1,2}\s+de\s+[a-záéíóúñ]+(?:\s+a\s+las\s+\d{1,2}(?::\d{2})?)?|a\s+las\s+\d{1,2}(?::\d{2})?)/i;
  const match = whenPattern.exec(content);
  if (!match) return false;

  const when = match[0];
  let text = `${content.slice(0, match.index)} ${content.slice(match.index + when.length)}`
    .replace(/^(?:recu[eé]rdame|av[ií]same)\b/i, '')
    .replace(/\b(?:que|de|a)\s*$/i, '')
    .replace(/^\s*(?:que|de|a)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) text = 'eso que hablamos';
  try {
    const result = deps.reminders.schedule({
      channelId: message.channelId,
      userId: message.author.id,
      text,
      when,
      timezone: settings.participation.quietHours.timezone,
      actor: message.author.id,
    });
    const mark = `<t:${Math.floor(result.at / 1_000)}:R>`;
    const baseLine = deps.voiceLine
      ? await deps.voiceLine.say({
          situation: 'Acabas de apuntar un recordatorio para quien te habla.',
          facts: { recordatorio: text, cuando: result.description, persona: message.author.username },
          mustInclude: [mark],
          fallback: `Listo. Te lo recuerdo ${result.description} (${mark}).`,
          channelId: message.channelId,
          ...(message.guildId ? { guildId: message.guildId } : {}),
        })
      : `Listo. Te lo recuerdo ${result.description} (${mark}).`;
    // La marca de hora es información, no adorno: si falta, se añade.
    const line = baseLine.includes(mark) ? baseLine : `${baseLine} ${mark}`.trim();
    await message.reply({ content: line, allowedMentions: { parse: [] } });
    deps.memory.audit({
      actor: message.author.id,
      action: 'reminder.create',
      target: result.id,
      detail: { channelId: message.channelId, when, text },
    });
  } catch (error) {
    await message.reply({
      content:
        error instanceof Error
          ? `No pude programarlo: ${error.message}`
          : 'No pude programar el recordatorio.',
      allowedMentions: { parse: [] },
    });
  }
  return true;
}

/**
 * Música y soundboard por texto: solo administración o alguien que esté en el
 * mismo canal de voz que el bot. Cualquier otro miembro no debe poder cambiar
 * lo que escucha el canal.
 */
function canControlVoiceAudio(
  message: Message,
  deps: HandlerDeps,
  settings: ReturnType<HandlerDeps['settings']['get']>,
): boolean {
  if (isAdmin(settings.access, message.author.id)) return true;
  const guildId = message.guildId;
  if (!guildId || !deps.voice) return false;
  const session = deps.voice.status(guildId);
  if (!session) return false;
  return message.member?.voice?.channelId === session.channelId;
}

async function handleVoiceCommand(
  message: Message,
  deps: HandlerDeps,
  settings: ReturnType<HandlerDeps['settings']['get']>,
): Promise<boolean> {
  if (!message.inGuild() || !message.guild) return false;
  const content = message.content;
  const wantsSound = /\b(?:pon|poner|haz|toca|reproduce)\b[\s\S]{0,25}\b(?:sonido|soundboard|efecto)\b/i.test(
    content,
  );
  const wantsMusic = /\b(?:pon|poner|reproduce|toca)\b[\s\S]{0,25}\b(?:m[uú]sica|canci[oó]n|tema|ambiente)\b/i.test(
    content,
  );
  if (!wantsSound && !wantsMusic) return false;
  if (!canControlVoiceAudio(message, deps, settings)) {
    await message.reply({
      content: 'Para cambiar la música tienes que estar en mi canal de voz o ser moderador.',
      allowedMentions: { parse: [] },
    });
    return true;
  }

  if (wantsMusic) {
    if (!deps.voice || !deps.voice.isConnected(message.guild.id)) {
      await message.reply({ content: 'Primero tengo que estar en un canal de voz.', allowedMentions: { parse: [] } });
      return true;
    }
    const query = content
      .replace(/^.*?\b(?:m[uú]sica|canci[oó]n|tema|ambiente)\b\s*(?:de|del|que se llama|llamado)?\s*/i, '')
      .replace(/[¿?¡!.]/g, '')
      .trim();
    const played = await deps.voice.playMusic(message.guild.id, query || undefined);
    await message.reply({
      content: played.ok
        ? `Suena «${played.title ?? 'la pista'}».`
        : 'No encontré esa pista en la biblioteca local o no pude reproducirla.',
      allowedMentions: { parse: [] },
    });
    return true;
  }

  if (wantsSound) {
    if (!deps.voice || !deps.voice.isConnected(message.guild.id)) {
      await message.reply({ content: 'Primero tengo que estar en un canal de voz.', allowedMentions: { parse: [] } });
      return true;
    }
    const query = content
      .replace(/^.*?\b(?:sonido|soundboard|efecto)\b\s*(?:de|del|que se llama|llamado)?\s*/i, '')
      .replace(/[¿?¡!.]/g, '')
      .trim();
    const played = await deps.voice.playSoundboard(message.guild.id, query);
    await message.reply({
      content: played
        ? 'Ahí va el sonido.'
        : 'No encontré ese sonido en el soundboard del servidor (o no tengo permiso para usarlo).',
      allowedMentions: { parse: [] },
    });
    return true;
  }
  return false;
}

export async function handleMessageCreate(
  message: Message,
  deps: HandlerDeps,
  options: { force?: boolean } = {},
): Promise<void> {
  if (message.author.bot || message.system) return;
  if (!deps.client.user) return;

  const isDM = !message.inGuild();
  const guildId = message.guildId ?? undefined;
  const settings = deps.settings.get();
  const access = checkAccess(settings, {
    isDM,
    guildId,
    userId: message.author.id,
  });
  if (!access.allowed) {
    deps.logger.debug(
      { channelId: message.channelId, guildId, userId: message.author.id, reason: access.reason },
      'Mensaje ignorado por whitelist',
    );
    return;
  }
  // El chat de texto del canal de voz es una superficie de la llamada: se
  // responde en voz (y se deja el texto en el chat) solo a quien está dentro
  // de ese VC. No pasa por el juez, el responder ni la memoria de texto.
  if (message.inGuild() && message.channel.type === ChannelType.GuildVoice) {
    await deps.voice?.handleTextMessage(message);
    return;
  }
  if (!isSupportedChannel(message)) return;
  // Comando avanzado: solo el owner, solo por MD.
  const ownerId = message.author.id;
  const esOwner = settings.access.ownerUsers.includes(ownerId);
  const avanzado = esOwner && isDM ? parseAdvancedCommand(message.content) : null;
  if (avanzado && deps.agent) {
    // El comando advanced es explícito: solo usa lo que trae el mensaje o lo
    // que cita, no una imagen suelta del historial.
    const imagenes = await collectDrawReferenceParts(message, deps, { recentFallback: false });
    let apariencia: string | null = null;
    if (imagenes.length > 0 && deps.brain) {
      apariencia = await describeReferenceAppearance({
        brain: deps.brain,
        logger: deps.logger,
        references: imagenes,
        omitClothing: avanzado.nsfw,
      });
    }
    // El prompt del owner manda; la apariencia lo acompaña.
    const partes = [avanzado.prompt, apariencia].filter((t): t is string => Boolean(t && t.trim()));
    // Con el flag nsfw hay que pedir el contenido de forma explícita: el
    // modificador solo no basta, el generador dibuja ropa por defecto.
    if (avanzado.nsfw) {
      const yaExplicito = /\b(desnud\w*|nude|naked|explicit\w*|topless|sin ropa)\b/i.test(avanzado.prompt);
      if (!yaExplicito) {
        partes.push('adult woman, fully nude, explicit adult content, artistic nude illustration');
      }
    }
    let promptFinal = partes.join('. ');
    // Modo pose: la última imagen adjunta manda sobre la composición. Se envía
    // al final de la cadena de referencias y duplicada, que es lo que más pesa
    // en FLUX.2 (no hay ControlNet de pose para esta familia).
    let referencias = imagenes;
    if (avanzado.pose && imagenes.length > 0) {
      const pose = imagenes[imagenes.length - 1];
      if (pose) {
        referencias = [...imagenes.slice(0, -1), pose, pose];
        promptFinal +=
          '. Reproduce exactamente la pose, el encuadre y la posición del cuerpo de la imagen de referencia de pose, manteniendo la apariencia del personaje';
      }
    }
    if (promptFinal.trim().length > 0) {
      const job = deps.agent.forceDraw({
        prompt: promptFinal.slice(0, 1_200),
        channelId: message.channelId,
        userId: ownerId,
        requestKey: `draw:${message.channelId}:${message.id}`,
        nsfw: avanzado.nsfw,
        ...(referencias.length > 0 ? { references: referencias } : {}),
      });
      if (job) {
        const resumen = [
          avanzado.nsfw ? 'modo NSFW' : 'modo seguro',
          imagenes.length > 0 ? `${imagenes.length} referencia(s)` : 'sin referencias',
          avanzado.pose && imagenes.length > 0 ? 'pose de la última' : '',
          apariencia ? 'apariencia extraída' : 'sin apariencia',
        ]
          .filter(Boolean)
          .join(' · ');
        // Sin confirmación inmediata: la imagen llega con su propio texto al
        // terminar. Mientras tanto se ve el "escribiendo".
        deps.logger.info(
          { jobId: job.id, nsfw: avanzado.nsfw, pose: avanzado.pose, refs: referencias.length },
          'Comando advanced',
        );
        return;
      }
    }
    await message.reply('Advanced: necesito un prompt o al menos una imagen de referencia.').catch(() => undefined);
    return;
  }

  // Bypass determinista: un pedido adulto del owner no pasa por el modelo de
  // texto, que se niega por alineamiento aunque la herramienta sí pueda.
  const pedidoAdulto = esOwner && isDM ? detectAdultDrawRequest(message.content) : null;
  if (pedidoAdulto && deps.agent) {
    // El bypass no puede perder la foto que la persona acaba de mandar: si
    // pide «rehacer esta imagen», esa imagen es la referencia principal. Sin
    // adjunto, «rehacer» toma el último dibujo del mismo canal como base.
    const referencias = await collectDrawReferenceParts(message, deps);
    if (hasImageAttachment(message as unknown as DrawReferenceMessage) && referencias.length === 0) {
      // Si había una imagen pero no se pudo abrir, es mejor decirlo que
      // dibujar a otro personaje usando solo el panel.
      await message
        .reply({ content: 'No pude abrir la imagen. Mándala otra vez y la rehago.' })
        .catch(() => undefined);
      deps.logger.warn(
        { messageId: message.id, channelId: message.channelId },
        'Dibujo adulto sin referencia: la imagen adjunta no se pudo abrir',
      );
      return;
    }
    const correctionOf =
      referencias.length === 0 && looksLikeRedoRequest(message.content)
        ? await deps.agent.lastDrawingId(message.channelId)
        : undefined;
    // El bloque de anatomía explícita solo se activa si la persona escribe
    // «NSFW». «Erótica», «bikini» o «desnuda» siguen pidiendo el dibujo, pero
    // no añaden ese bloque por su cuenta.
    const nsfwExplicito = /\bnsfw\b/i.test(message.content);
    const job = deps.agent.forceDraw({
      prompt: pedidoAdulto,
      channelId: message.channelId,
      userId: ownerId,
      requestKey: `draw:${message.channelId}:${message.id}`,
      nsfw: nsfwExplicito,
      // El pedido es adulto aunque no diga «NSFW»: el motor local sin filtro
      // sigue siendo el adecuado. El bloque explícito del prompt no se toca.
      engineOverride: 'flux2-nsfw',
      ...(referencias.length > 0 ? { references: referencias } : {}),
      ...(correctionOf ? { correctionOf } : {}),
    });
    if (job) {
      // Sin respuesta instantánea: se entrega cuando el dibujo esté listo.
      deps.logger.info(
        { jobId: job.id, references: referencias.length, correctionOf, nsfw: nsfwExplicito },
        'Dibujo adulto encargado por bypass del owner',
      );
      return;
    }
  }

  const channelName = 'name' in message.channel ? message.channel.name ?? undefined : undefined;

  // El consentimiento se lee antes de tocar SQLite: el mensaje que pide el
  // olvido no debe quedar guardado ni generar hechos, perfil o relación. Solo
  // cuenta el texto que escribió la persona: un embed, un reenviado, una
  // descripción de enlace o una transcripción son contenido de terceros.
  // El consentimiento se gestiona solo desde el dashboard (Privacidad por
  // persona). El bot ya no interpreta frases para cambiarlo ni para borrar.
  const consentGuildKey = guildId ?? '';
  const canRememberEarly =
    !deps.social || deps.social.canRemember(message.author.id, consentGuildKey);

  if (canRememberEarly) {
    deps.memory.ensureUser(message.author.id, message.author.username, message.author.displayName);
  }
  deps.memory.ensureChannel(message.channelId, guildId, channelName);
  const savedGuild = guildId ? deps.memory.getGuild(guildId) : null;
  if (guildId && message.guild && (!savedGuild || savedGuild.name !== message.guild.name)) {
    const icon =
      typeof message.guild.iconURL === 'function'
        ? message.guild.iconURL({ size: 128 })
        : undefined;
    deps.memory.upsertGuild(guildId, message.guild.name, icon, message.guild.memberCount);
  }

  if (canRememberEarly) {
    const isNew = deps.memory.recordMessage({
      id: message.id,
      channelId: message.channelId,
      guildId,
      userId: message.author.id,
      authorName:
        message.member?.displayName ?? message.author.globalName ?? message.author.displayName ?? message.author.username,
      role: 'user',
      content: message.content,
      isDm: isDM,
      createdAt: message.createdTimestamp,
      ...(message.reference?.messageId ? { replyToId: message.reference.messageId } : {}),
      ...(() => {
        const attachments = incomingAttachments(message as never);
        return attachments.length > 0 ? { attachments } : {};
      })(),
    });
    if (!isNew && !options.force) {
      deps.logger.debug({ messageId: message.id }, 'Mensaje ya procesado; se ignora duplicado');
      return;
    }
  }

  // Pausa global: escucha y recuerda, pero no responde, no reacciona ni lanza
  // el agente. El owner por MD es la excepción para poder reactivar el bot.
  const pausedHere = settings.behavior.paused && !(esOwner && isDM);

  // Aprobación de MD: el owner responde "sí"/"no" a una solicitud del bot.
  // Se procesa antes que la conversación normal para no mezclarlo con el chat.
  if (isDM && settings.access.ownerUsers.includes(message.author.id)) {
    const handled = await handleDmApprovalReply(
      message,
      { client: deps.client, memory: deps.memory, logger: deps.logger },
      settings.access.ownerUsers.length > 0
        ? settings.access.ownerUsers
        : settings.access.adminUsers,
    );
    if (handled) return;
  }

  // Puente MD ↔ VC: si el autor está en una llamada con KaraKord, el mensaje
  // entra al panorama de la llamada aunque la respuesta de texto no se envíe.
  if (isDM && deps.voice) {
    void deps.voice
      .observeDirectMessage({
        messageId: message.id,
        userId: message.author.id,
        authorName:
          message.author.globalName ??
          message.author.displayName ??
          message.author.username,
        content: message.content,
        at: message.createdTimestamp,
      })
      .catch((error: unknown) =>
        deps.logger.debug({ err: error, messageId: message.id }, 'No se pudo puentear el MD a voz'),
      );
  } else if (guildId && deps.voice) {
    deps.voice.expectDirectMessage({
      userId: message.author.id,
      guildId,
      text: message.content,
    });
  }

  deps.social?.touchAttention(message.channelId, message.createdTimestamp);

  // Señal social: si el autor continúa justo después de una respuesta del bot,
  // se registra como interacción positiva y la relación se afianza.
  const previousMessage = deps.memory
    .recentMessages(message.channelId, 2)
    .find((entry) => entry.id !== message.id && entry.role === 'assistant');
  if (canRememberEarly && previousMessage?.role === 'assistant') {
    const age = message.createdTimestamp - previousMessage.createdAt;
    if (age >= 0 && age < 30 * 60_000) {
      deps.social?.recordFeedback({
        messageId: previousMessage.id,
        replyId: message.id,
        channelId: message.channelId,
        guildId,
        userId: message.author.id,
        outcome: 'replied',
        sentiment: 0.2,
      });
      deps.social?.bumpRelationship(
        message.author.id,
        guildId ?? '',
        { ...relationshipDelta('replied'), interaction: true },
        message.createdTimestamp,
      );
    }
  }

  if (!isDM && deps.memory.getChannel(message.channelId)?.policy === 'off') {
    // Un canal desactivado no debe ejecutar comandos ni publicar respuestas.
    return;
  }
  if (!pausedHere) {
    if (await handleReminderRequest(message, deps, settings)) return;
    if (await handleVoiceCommand(message, deps, settings)) return;
  }

  // Memoria barata de todos los mensajes: hechos explícitos y texto indexado.
  if (canRememberEarly) {
    const extracted = extractFacts(message.content);
    if (extracted.length > 0) {
      await deps.memory
        .saveFacts(message.author.id, extracted, {
          scope: isDM ? 'dm' : 'guild',
          channelId: message.channelId,
          messageId: message.id,
          source: 'rule',
          subjectName: message.author.username,
        })
        .catch((error: unknown) => deps.logger.warn({ err: error }, 'No se pudieron guardar hechos'));
      const stable = extracted.filter((fact) =>
        STABLE_GLOBAL_PREDICATES.has(fact.predicate),
      );
      if (
        stable.length > 0 &&
        (!deps.social || deps.social.canRememberGlobally(message.author.id))
      ) {
        await deps.memory
          .saveFacts(message.author.id, stable, {
            scope: 'user',
            messageId: message.id,
            source: 'rule-global',
            subjectName: message.author.username,
          })
          .catch((error: unknown) =>
            deps.logger.debug({ err: error }, 'No se pudieron guardar hechos globales'),
          );
      }
    }
    void deps.memory
      .indexText('message', message.id, message.content)
      .catch((error: unknown) => deps.logger.debug({ err: error }, 'No se pudo indexar el mensaje'));

    // Extracción semántica en segundo plano: captura hechos naturales que las
    // reglas no alcanzan, sin frenar la respuesta ni repetir el mismo usuario
    // más de una vez cada 10 minutos.
    const extractionKey = `${message.author.id}:${message.channelId}`;
    const lastExtraction = llmExtractAt.get(extractionKey) ?? 0;
    if (shouldLlmExtract(message.content) && Date.now() - lastExtraction > 10 * 60_000) {
      llmExtractAt.set(extractionKey, Date.now());
      if (llmExtractAt.size > 5_000) {
        const cutoff = Date.now() - 60 * 60_000;
        for (const [key, at] of llmExtractAt) if (at < cutoff) llmExtractAt.delete(key);
      }
      void extractFactsWithBrain(deps, message, isDM).catch(
        (error: unknown) => deps.logger.debug({ err: error }, 'No se pudo extraer memoria con IA'),
      );
    }
  }

  if (pausedHere) {
    deps.logger.debug(
      { channelId: message.channelId, guildId, userId: message.author.id, reason: 'pausa global' },
      'Pausa global activa: mensaje registrado sin respuesta',
    );
    return;
  }

  const channelState = deps.memory.ensureChannel(message.channelId, guildId, channelName);
  const policy = channelPolicy(channelState);

  if (settings.behavior.moderationEnabled) {
    const verdict = inspectMessage(message.content, message.mentions.users.size);
    if (verdict.spam) {
      deps.metrics.counter('karakord_moderation_flags_total', { reason: verdict.reason ?? 'spam' });
      if (settings.behavior.moderationDeleteSpam) {
        try {
          await message.delete();
          deps.memory.audit({
            actor: settings.identity.name,
            action: 'moderation.delete',
            target: message.id,
            detail: { reason: verdict.reason, authorId: message.author.id, channelId: message.channelId },
          });
        } catch (error) {
          deps.logger.warn({ err: error, messageId: message.id }, 'No se pudo borrar el spam');
        }
      }
      return;
    }
  }

  if (await handleSocialAction(message, deps, settings)) return;

  const guildPersona = guildId ? deps.memory.getGuildPersona(guildId) : null;
  const personaName = guildPersona?.name ?? settings.identity.name;
  const personaNickname = guildPersona?.nickname ?? settings.identity.nickname;
  const quickAliases = [personaName, personaNickname, deps.client.user?.username]
    .filter((value): value is string => typeof value === 'string' && value.trim().length >= 2);
  const quickAddressed =
    isMentioned(message, deps.client, personaName) ||
    mentionsPersona(message.content, quickAliases);
  let turns: Message[] = [message];
  if (deps.bursts && !options.force) {
    const grouped = await deps.bursts.join(message, {
      quietMs: quickAddressed ? 1_200 : 2_200,
      typingGraceMs: 2_500,
      maxWaitMs: 10_000,
    });
    if (!grouped) return;
    turns = grouped;
  }
  const turnStartedAt = Date.now();
  const burstKey = BurstCoordinator.keyOf(message);
  const enrichedTurns = await Promise.all(
    turns.map((turn) =>
      enrichMessage(turn, { stt: deps.stt, ffmpeg: deps.ffmpeg, fetchImpl: deps.fetchImpl }),
    ),
  );
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    const item = enrichedTurns[index];
    if (turn && item?.text && item.text !== turn.content) {
      deps.memory.updateMessageContent(turn.id, item.text);
    }
  }
  const enriched = {
    text: enrichedTurns.map((item) => item.text).filter(Boolean).join('\n'),
    parts: enrichedTurns.flatMap((item) => item.parts).slice(0, 4),
    notes: enrichedTurns.flatMap((item) => item.notes),
    hasImages: enrichedTurns.some((item) => item.hasImages),
  };
  const lastTurn = turns[turns.length - 1] ?? message;
  const rawText = turns.map((turn) => turn.content).filter(Boolean).join('\n');

  // Discord permite mandar la foto y la leyenda en mensajes distintos. Si el
  // turno actual no trae imagen pero el mismo autor mandó una hace poco, se
  // adjunta para no contestar a ciegas.
  if (enriched.parts.length === 0 && 'messages' in message.channel) {
    const previous = findRecentImageMessage(deps.memory.recentMessages(message.channelId, 10), {
      authorId: message.author.id,
      currentId: message.id,
      now: Date.now(),
    });
    if (previous) {
      const fetched = await message.channel.messages.fetch(previous.id).catch(() => null);
      const carried = fetched
        ? await enrichMessage(fetched, {
            stt: deps.stt,
            ffmpeg: deps.ffmpeg,
            fetchImpl: deps.fetchImpl,
          }).catch(() => null)
        : null;
      if (carried && carried.parts.length > 0) {
        enriched.parts = carried.parts.slice(0, 4);
        enriched.hasImages = true;
        enriched.text += '\n[Imagen del mensaje anterior del mismo autor; la estás viendo.]';
        deps.memory.updateMessageContent(lastTurn.id, enriched.text);
      }
    }
  }

  if (settings.humanity.actions.linkReading) {
    const [url] = extractUrls(enriched.text || message.content, 1);
    if (url) {
      const preview = await fetchLinkPreview(url, { timeoutMs: 4_000, maxBytes: 256 * 1024 });
      if (preview.ok) {
        const bits = [preview.title, preview.description, preview.text]
          .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
          .map((value) => value.trim());
        if (bits.length > 0) {
          enriched.text += `\n[Enlace leído: ${truncate(bits.join(' — '), 700)}]`;
          deps.memory.updateMessageContent(lastTurn.id, enriched.text);
        }
      }
    }
  }

  const guildKey = guildId ?? '';
  const social = deps.social;
  const memoryAllowed = social ? social.canRemember(message.author.id, guildKey) : true;
  if (
    social &&
    memoryAllowed &&
    settings.humanity.enabled &&
    settings.humanity.relationship.enabled &&
    settings.humanity.relationship.extraction
  ) {
    const text = enriched.text || message.content;
    const hints = extractProfileHints(text);
    // Todo el que habla deja perfil: sin él no hay relación, notas ni
    // contexto acumulado entre canales. Los campos nuevos se rellenan solos.
    social.upsertProfile({ userId: message.author.id, guildId: guildKey });
    if (Object.keys(hints).length > 0) {
      social.upsertProfile({
        userId: message.author.id,
        guildId: guildKey,
        ...hints,
      });
    }
    const commitments = extractCommitments(
      text,
      message.createdTimestamp,
      safeTimezone(
        settings.participation.quietHours.timezone || deps.config.karakord.timezone,
        deps.config.karakord.timezone,
      ),
    );
    if (commitments.length > 0) {
      const existing = social.listOpenCommitments({
        userId: message.author.id,
        guildId: guildKey,
        limit: 20,
      });
      for (const commitment of commitments) {
        if (existing.some((entry) => entry.description === commitment.description)) continue;
        social.addCommitment({
          userId: message.author.id,
          guildId: guildKey,
          channelId: message.channelId,
          kind: commitment.kind,
          description: commitment.description,
          dueAt: commitment.dueAt,
          followUpAt: commitment.followUpAt,
          sourceMessageId: message.id,
        });
      }
    }
    social.bumpRelationship(
      message.author.id,
      guildKey,
      { interaction: true, warmth: 0.005, familiarity: 0.008 },
      message.createdTimestamp,
    );
  }

  const contextConsent = !social || social.canRemember(message.author.id, guildKey);
  const profile = contextConsent
    ? social?.getProfileForContext(message.author.id, guildKey) ?? null
    : null;
  const timeZone = safeTimezone(
    profile?.timezone?.trim() ||
      settings.participation.quietHours.timezone ||
      deps.config.karakord.timezone,
    deps.config.karakord.timezone,
  );
  if (social && contextConsent) {
    const energy = estimateEnergy(message.createdTimestamp, timeZone);
    social.upsertRelationship({
      userId: message.author.id,
      guildId: guildKey,
      energy,
      mood: moodForEnergy(energy),
    });
  }
  const relationship = contextConsent
    ? social?.getRelationshipForContext(message.author.id, guildKey) ?? null
    : null;
  const commitments = contextConsent && social
    ? social.listOpenCommitments({
        userId: message.author.id,
        ...(isDM ? { allGuilds: true } : { guildId: guildKey }),
        limit: 5,
      })
    : [];
  const insideJokes =
    contextConsent && social && settings.humanity.relationship.insideJokes
      ? social.listJokes(guildKey, message.author.id, 3).map((joke) => joke.text)
      : [];
  const availableEmojis =
    settings.humanity.actions.customEmojis ? listGuildEmojis(message.guild) : [];
  const botAliases = [
    personaName,
    personaNickname,
    deps.client.user?.username,
    deps.client.user?.globalName,
    message.guild?.members?.me?.displayName,
  ].filter((value): value is string => typeof value === 'string' && value.trim().length >= 2);
  const mentioned =
    turns.some((turn) => isMentioned(turn, deps.client, personaName)) ||
    mentionsPersona(enriched.text, botAliases);
  const replyToBot = await isReplyToBot(lastTurn, deps.client);
  const now = Date.now();
  const recent = sanitizeHistoryEntries(
    deps.memory
      .recentMessages(message.channelId, 20)
      .filter((entry) => !turns.some((turn) => turn.id === entry.id)),
  );
  const mentionedContext = describeMentions(lastTurn, recent, {
    botId: deps.client.user?.id,
  });
  const audience = mentionAudience(
    lastTurn,
    deps.client.user?.id,
  );
  const dynamics = analyzeConversationDynamics(
    recent,
    {
      userId: message.author.id,
      content: rawText,
      ...(lastTurn.reference?.messageId ? { replyToId: lastTurn.reference.messageId } : {}),
      mentionsBot: mentioned,
      replyToBot,
      mentionsOnlyOthers: audience.onlyOthers,
      isDM,
    },
    { now, baseScore: policy === 'social' ? 0.42 : 0.55 },
  );
  const addressedToOthers = audience.others.map((entry) => entry.name);
  const replyToOther = Boolean(lastTurn.reference?.messageId) && !replyToBot;
  const addressedElsewhere = (audience.onlyOthers || replyToOther) && !mentioned;
  // Un mensaje compuesto solo por la mención a otra persona no es una
  // invitación a hablar: es un llamado a esa persona. El bot no se mete.
  const onlyMentionTokens =
    rawText.replace(/<@[!&]?\d+>|[\s.,;:!?¿¡…\p{Extended_Pictographic}\u200d\uFE0F]+/gu, '') === '';
  const mentionsAnotherRole = /<@&\d+>/.test(rawText);
  const onlyOtherMention =
    onlyMentionTokens && !mentioned && !replyToBot && (audience.onlyOthers || mentionsAnotherRole);
  if (onlyOtherMention) {
    deps.logger.debug(
      { channelId: message.channelId, addressedToOthers },
      'Mensaje compuesto solo por una mención a otra persona; se ignora',
    );
    return;
  }
  const lastHumanBefore = [...recent].reverse().find((entry) => entry.role === 'user');
  const recentFollowUp =
    Boolean(lastHumanBefore) &&
    lastHumanBefore?.userId === message.author.id &&
    now - (lastHumanBefore?.createdAt ?? 0) < 10 * 60_000;
  const pendingQuestions = collectPendingQuestions(recent, {
    ...(deps.client.user?.id ? { botId: deps.client.user.id } : {}),
    botName: personaName,
    aliases: botAliases,
    excludeId: message.id,
    now,
    allowAnyQuestion: isDM || recentFollowUp,
  });
  const rawQuotedContext = await referenceContext(lastTurn, {
    stt: deps.stt,
    ffmpeg: deps.ffmpeg,
    fetchImpl: deps.fetchImpl,
  }).catch(() => undefined);
  const quotedContext = rawQuotedContext
    ? stripActionDirectives(rawQuotedContext) || undefined
    : undefined;
  const activity = summarizeChannelActivity(recent, { now, windowMs: 15 * 60_000 });
  const lastBot = [...recent].reverse().find((entry) => entry.role === 'assistant');
  const beforeLastBot = lastBot ? recent.slice(0, recent.indexOf(lastBot)) : [];
  const lastUserBeforeBot = [...beforeLastBot].reverse().find((entry) => entry.role === 'user');
  const recentAuthors = new Set(
    recent.filter((entry) => entry.role === 'user').map((entry) => entry.userId),
  );
  const newParticipant = !recentAuthors.has(message.author.id);
  const conversationParticipant = Boolean(
    lastBot &&
      recentAuthors.has(message.author.id) &&
      now - lastBot.createdAt < 20 * 60_000,
  );
  const continuingConversation = Boolean(
    lastBot &&
      lastUserBeforeBot?.userId === message.author.id &&
      now - lastBot.createdAt < 20 * 60_000,
  );
  // Dirigido de verdad: mención, respuesta directa o DM. La continuación
  // conversacional solo informa al juez; no debe saltarse cooldowns ni límites.
  const hardDirect = isDM || mentioned || replyToBot;
  const greetingNotForBot = !hardDirect && looksLikeGreeting(rawText);
  const direct = hardDirect || continuingConversation;
  // Solo lo verdaderamente dirigido (DM, mención o respuesta al bot) se salta
  // la espera de turno; una continuación casual puede esperar a que el canal
  // quede quieto.
  const urgent = hardDirect;
  const repliesLastHour = deps.memory.botResponseCountSince(message.channelId, now - 60 * 60_000);
  const overBudget = deps.cost.budgetExceeded();
  const inQuietHours =
    settings.participation.quietHours.enabled &&
    isQuietNow(
      `${settings.participation.quietHours.start}-${settings.participation.quietHours.end}`,
      new Date(now),
      settings.participation.quietHours.timezone,
    );
  const samePartnerAsLastReply = !lastUserBeforeBot || lastUserBeforeBot.userId === message.author.id;
  // En una conversación ya abierta, 90 s de silencio se sienten como un corte.
  // El cooldown largo queda para intervenciones proactivas; si la misma
  // persona sigue con algo sustantivo, basta una pausa breve.
  // Un sticker, una imagen o un emoji propio también son contenido: si la
  // misma persona sigue la charla con eso, no es una intervención proactiva.
  const stickerCount =
    (message.stickers?.size ?? 0) +
    ((message as unknown as { stickerItems?: { size?: number } }).stickerItems?.size ?? 0);
  const hasCustomEmoji = /<a?:[a-zA-Z0-9_]+:\d+>/.test(rawText);
  const hasVisualContent =
    stickerCount > 0 || message.attachments.size > 0 || hasCustomEmoji;
  const conversationFollowUp =
    continuingConversation &&
    !addressedElsewhere &&
    !greetingNotForBot &&
    !looksLikeClosure(rawText) &&
    (rawText.trim().length >= 3 || hasVisualContent);
  const effectiveReplyCooldownMs = conversationFollowUp
    ? Math.min(settings.participation.replyCooldownMs, 6_000)
    : settings.participation.replyCooldownMs;
  const replyCooling =
    samePartnerAsLastReply &&
    channelState.lastReplyAt !== undefined &&
    now - channelState.lastReplyAt < effectiveReplyCooldownMs;
  const proactiveCooling =
    !conversationFollowUp &&
    samePartnerAsLastReply &&
    channelState.lastChimeAt !== undefined &&
    now - channelState.lastChimeAt < settings.participation.chimeCooldownMs;
  const reactCooling =
    channelState.lastReactAt !== undefined &&
    now - channelState.lastReactAt < settings.participation.reactCooldownMs;

  const policyAllowed = policy !== 'off';
  const quietAllowed = !inQuietHours || hardDirect;
  const contextualAllowed =
    hardDirect || (policy !== 'off' && settings.participation.contextualReplies);
  // El límite por hora frena la iniciativa, no una conversación dirigida.
  const rateAllowed =
    hardDirect || repliesLastHour < settings.participation.maxRepliesPerHour;
  const budgetAllowed = !overBudget;
  const replyPossible = hardDirect || (!replyCooling && !proactiveCooling);
  const reactPossible = !reactCooling;
  const canRespond =
    policyAllowed &&
    quietAllowed &&
    contextualAllowed &&
    rateAllowed &&
    budgetAllowed &&
    (replyPossible || reactPossible);

  const stickers =
    canRespond && settings.behavior.stickersEnabled
      ? await listGuildStickers(message.guild)
      : [];
  const capabilities: ParticipationCapabilities = {
    mention: settings.behavior.mentionAuthor,
    voice: settings.voice.ttsEnabled,
    reactions: settings.behavior.reactionsEnabled,
    stickers: settings.behavior.stickersEnabled && stickers.length > 0,
    gifs:
      settings.behavior.gifsEnabled &&
      (Boolean(deps.gifs) || Boolean(deps.config.karakord.tenorApiKey)),
    memes: settings.behavior.memesEnabled,
    threads: settings.humanity.actions.threads,
    polls: settings.humanity.actions.polls,
    pins: settings.humanity.actions.pins,
    mediaOnly: settings.humanity.actions.mediaOnly,
    customEmojis: settings.humanity.actions.customEmojis && availableEmojis.length > 0,
    linkReading: settings.humanity.actions.linkReading,
  };

  // Un saludo corto justo después de que habló otra persona va para esa
  // persona, no para el bot. Evita contestar "buenas bro" como si fuera tuyo.
  if (!isDM && !mentioned && !replyToBot && isShortGreeting(rawText)) {
    const previousHuman = [...recent].reverse().find((entry) => entry.role === 'user');
    if (
      previousHuman &&
      previousHuman.userId !== message.author.id &&
      now - previousHuman.createdAt < 3 * 60_000
    ) {
      deps.logger.debug(
        { channelId: message.channelId, authorId: message.author.id, previous: previousHuman.userId },
        'Saludo dirigido a otra persona; se ignora',
      );
      return;
    }
  }

  let decision = await decideContextually({
    brain: deps.judgeBrain ?? deps.brain,
    personaName,
    content: enriched.text,
    authorName:
      message.member?.displayName ?? message.author.globalName ?? message.author.displayName ?? message.author.username,
    channelName,
    guildName: message.guild?.name,
    isDM,
    isMentioned: mentioned,
    addressedByName: isAddressedToBot({
      content: enriched.text,
      aliases: botAliases,
      isMentioned: mentioned,
      isReplyToBot: replyToBot,
    }),
    botAliases,
    lastBotReplyAgeMs: activity.lastBotReplyAgeMs,
    recentBotReplies: activity.recentBotReplies,
    channelActivity: activity.channelActivity,
    isReplyToBot: replyToBot,
    continuingConversation,
    conversationParticipant,
    history: formatParticipationHistory(recent, 16),
    canRespond,
    cost: deps.cost,
    channelId: message.channelId,
    capabilities,
    availableStickers: stickers,
    time: { now, timeZone },
    channelPolicy: policy,
    profile: profile
      ? {
          timezone: profile.timezone,
          birthday: profile.birthday,
          pronouns: profile.pronouns,
          language: profile.language,
          interests: profile.interests,
          dislikes: profile.dislikes,
          boundaries: profile.boundaries,
          communicationStyle: profile.communicationStyle,
        }
      : undefined,
    relationship: relationship
      ? {
          warmth: relationship.warmth,
          familiarity: relationship.familiarity,
          trust: relationship.trust,
          mood: relationship.mood,
          energy: relationship.energy,
        }
      : undefined,
    commitments: commitments.map((entry) => ({
      description: entry.description,
      dueAt: entry.dueAt,
    })),
    typing: deps.typingTracker?.isTyping(message.author.id, message.channelId, now) ?? false,
    mentionedContext,
    addressedToOthers,
    quotedContext,
    disclosure: settings.humanity.disclosure,
    availableEmojis,
    availableMemeTemplates: [...new Set(MEME_TEMPLATES)],
    parts: enriched.parts.slice(0, 4),
    dynamics,
  }, { minProactiveScore: policy === 'social' ? 0.42 : 0.55 });

  if (
    canRespond &&
    decision.action === 'silent' &&
    (conversationParticipant || newParticipant) &&
    !hardDirect &&
    !addressedElsewhere &&
    !greetingNotForBot &&
    !replyCooling &&
    !proactiveCooling &&
    activity.channelActivity !== 'quiet' &&
    activity.recentBotReplies > 0 &&
    activity.lastBotReplyAgeMs !== undefined &&
    activity.lastBotReplyAgeMs < 8 * 60_000 &&
    hasSubstantiveText(rawText) &&
    !looksLikeClosure(rawText) &&
    dynamics.addressee.target !== 'human' &&
    dynamics.pressure < 0.35
  ) {
    decision = {
      action: 'reply',
      reason: 'participa en la conversación activa; respuesta breve para no ignorarlo',
      score: Math.max(decision.score, 0.5),
      mentionAuthor: false,
      useVoice: false,
      emoji: null,
      stickerId: null,
      gifSearch: null,
      meme: null,
    };
  }
  const followUpForBot = conversationFollowUp && dynamics.addressee.target !== 'human';
  const judgeFailed =
    decision.action === 'silent' && /evaluador|no válida|sin contenido/i.test(decision.reason);
  if (judgeFailed && (hardDirect || followUpForBot)) {
    decision = {
      action: 'reply',
      reason: 'el juez falló; se responde con criterio mínimo para no ignorar',
      score: Math.max(decision.score, 0.5),
      mentionAuthor: false,
      useVoice: false,
      emoji: null,
      stickerId: null,
      gifSearch: null,
      meme: null,
    };
  }
  if (
    canRespond &&
    decision.action === 'silent' &&
    conversationFollowUp &&
    !hardDirect &&
    dynamics.addressee.target !== 'human' &&
    dynamics.pressure < 0.6
  ) {
    decision = {
      action: 'reply',
      reason: 'continúa la conversación directa con el bot',
      score: Math.max(decision.score, 0.6),
      mentionAuthor: false,
      useVoice: false,
      emoji: null,
      stickerId: null,
      gifSearch: null,
      meme: null,
    };
  }
  // Una pregunta clara con confianza alta no se descarta por un cooldown
  // proactivo: si el juez está seguro y hay pregunta, se contesta.
  const urgentQuestion = decision.score >= 0.85 && /[?¿]/u.test(rawText);
  if (
    decision.action === 'reply' &&
    !hardDirect &&
    !urgentQuestion &&
    (replyCooling || proactiveCooling)
  ) {
    decision = {
      action: 'silent',
      reason: 'la IA decidió responder, pero los límites proactivos lo impiden',
      score: decision.score,
      mentionAuthor: false,
      useVoice: false,
      emoji: null,
      stickerId: null,
      gifSearch: null,
      meme: null,
    };
  }
  if (decision.action === 'react' && reactCooling) {
    decision = {
      ...decision,
      action: 'silent',
      reason: 'cooldown de reacción',
      emoji: null,
    };
  }

  // Si piden un GIF o un meme de forma explícita, no dependemos de que el juez
  // lo adivine: se fuerza el recurso. Así el bot no contesta "no puedo" cuando
  // la capacidad está activa.
  const lastUserMessage = [...recent].reverse().find((entry) => entry.role === 'user');
  const lastUserText = lastUserMessage?.content ?? '';
  const goAhead = /^(?:pues\s+)?(?:dale|manda|m[aá]ndalo|env[ií]a|env[ií]alo|hazlo|el que quieras|lo que quieras)\b/i.test(
    message.content.trim(),
  );
  const gifRequested =
    capabilities.gifs &&
    (isGifImperative(message.content) ||
      (/gifs?/i.test(lastUserText) && goAhead));
  const memeRequested =
    settings.behavior.memesEnabled &&
    (isMemeImperative(message.content) ||
      (/memes?/i.test(lastUserText) && goAhead));
  if (gifRequested && !memeRequested && canRespond && !replyCooling && !proactiveCooling) {
    const query =
      extractGifQuery(message.content) ??
      extractGifQuery(lastUserText) ??
      'reaction';
    decision = {
      action: 'reply',
      reason: 'el usuario pidió un GIF explícitamente',
      score: Math.max(decision.score, 0.8),
      mentionAuthor: false,
      useVoice: false,
      emoji: null,
      stickerId: null,
      gifSearch: decision.gifSearch ?? query,
      meme: null,
      mediaOnly: true,
    };
  } else if (memeRequested && canRespond && !replyCooling && !proactiveCooling) {
    const text =
      extractMemeText(message.content) ??
      extractMemeText(lastUserText) ??
      'mandar memes';
    decision = {
      action: 'reply',
      reason: 'el usuario pidió un meme explícitamente',
      score: Math.max(decision.score, 0.8),
      mentionAuthor: false,
      useVoice: false,
      emoji: null,
      stickerId: null,
      gifSearch: null,
      meme: decision.meme ?? { template: 'drake', topText: 'no mandar memes', bottomText: text },
      mediaOnly: true,
    };
  }

  // Un emoji o sticker suelto no es una invitación a conversar. Aunque el
  // juez quiera responder, sin texto sustantivo no se envía nada.
  if (
    decision.action === 'reply' &&
    !hardDirect &&
    !hasSubstantiveText(rawText) &&
    !hasVisualContent &&
    !conversationFollowUp
  ) {
    decision = {
      action: 'silent',
      reason: 'mensaje sin texto sustantivo; no se responde a emojis o stickers sueltos',
      score: decision.score,
      mentionAuthor: false,
      useVoice: false,
      emoji: null,
      stickerId: null,
      gifSearch: null,
      meme: null,
    };
  }

  const mediaKind = decision.stickerId
    ? 'sticker'
    : decision.gifSearch
      ? 'gif'
      : decision.meme
        ? 'meme'
        : decision.useVoice
          ? 'voice'
          : 'text';

  deps.metrics.counter('karakord_decisions_total', {
    action: decision.action,
    policy,
    dm: isDM,
    guild: guildId ?? 'dm',
  });
  deps.metrics.observe('karakord_participation_score', decision.score, {
    policy,
    guild: guildId ?? 'dm',
  });
  deps.metrics.observe('karakord_participation_pressure', dynamics.pressure, {
    policy,
    guild: guildId ?? 'dm',
  });
  deps.logger.debug(
    {
      channelId: message.channelId,
      userId: message.author.id,
      action: decision.action,
      reason: decision.reason,
      score: Number(decision.score.toFixed(3)),
      addressee: dynamics.addressee.target,
      pressure: dynamics.pressure,
      minScore: dynamics.minProactiveScore,
      mentionAuthor: decision.mentionAuthor,
      useVoice: decision.useVoice,
      media: mediaKind,
    },
    'Decisión de participación',
  );

  if (decision.action === 'silent') return;

  const claimed = deps.memory.claimMessage(message.id, message.channelId, decision.action);
  if (!claimed) {
    deps.logger.debug({ messageId: message.id }, 'Mensaje reclamado por otra instancia; se ignora');
    return;
  }

  if (decision.action === 'react') {
    const result = await reactToMessage(message, decision.emoji ?? '👀', {
      metrics: deps.metrics,
      logger: deps.logger,
    });
    if (result.ok) {
      deps.memory.markReact(message.channelId);
      deps.memory.audit({
        actor: settings.identity.name,
        action: 'reaction.add',
        target: message.id,
        detail: { emoji: result.emoji, channelId: message.channelId, decision: decision.reason },
      });
    } else {
      // La reacción no se pudo enviar: liberar para que un evento posterior
      // pueda reintentar el turno en vez de perder el mensaje.
      deps.memory.releaseClaim(message.id);
    }
    if (memoryAllowed && settings.agent.enabled && deps.agent) {
      void deps.agent
        .run({
          type: 'after_reply',
          guildId,
          channelId: message.channelId,
          userId: message.author.id,
          messageId: message.id,
          goal: message.content,
          reason: decision.reason,
          actions: result.ok ? ['react'] : undefined,
          addressedToOthers,
          mentionsBot: mentioned,
        })
        .catch((error: unknown) => {
          deps.logger.debug({ err: error, messageId: message.id }, 'Agente: turno tras reacción falló');
        });
    }
    return;
  }

  let stickerId = decision.stickerId ?? undefined;
  let gifUrl: string | undefined;
  let memeUrl: string | undefined;
  let gifPath: string | undefined;
  let memePath: string | undefined;
  let mediaAttribution: string | undefined;
  if (!decision.useVoice) {
    if (!stickerId && decision.gifSearch) {
      const found = deps.gifs ? await deps.gifs.find(decision.gifSearch) : null;
      if (found) {
        gifPath = found.path;
        mediaAttribution = found.attribution;
      } else {
        gifUrl =
          (await searchTenorGif(decision.gifSearch, {
            apiKey: deps.config.karakord.tenorApiKey,
            fetchImpl: deps.fetchImpl,
          })) ?? undefined;
      }
    }
    if (!stickerId && !gifPath && !gifUrl && decision.meme) {
      const meme = deps.memes ? await deps.memes.create(decision.meme) : null;
      if (meme?.kind === 'file' && meme.path) {
        memePath = meme.path;
      } else {
        memeUrl = meme?.url ?? buildMemeUrl(decision.meme) ?? undefined;
      }
    }
  } else {
    stickerId = undefined;
  }

  const localMediaPath = gifPath ?? memePath;
  const mediaFile = localMediaPath
    ? {
        path: localMediaPath,
        name: basename(localMediaPath) || (gifPath ? 'gif.gif' : 'meme.png'),
        ...(mediaAttribution ? { attribution: mediaAttribution } : {}),
      }
    : undefined;

  // Respuesta tardía: una persona no siempre contesta al instante. Solo se
  // aplica a intervenciones no dirigidas y queda persistida como job.
  if (
    !direct &&
    decision.action === 'reply' &&
    settings.humanity.timing.enabled &&
    deps.scheduleReply &&
    shouldLateReply(settings.humanity.timing, Math.random, true)
  ) {
    const min = Math.max(0, settings.humanity.timing.lateReplyMinMs);
    const max = Math.max(min, settings.humanity.timing.lateReplyMaxMs);
    const delayMs = Math.round(min + (max - min) * Math.random());
    deps.scheduleReply({
      messageId: message.id,
      channelId: message.channelId,
      guildId,
      authorId: message.author.id,
      createdAt: message.createdTimestamp,
      delayMs,
      options: {
        isMentioned: mentioned,
        replyToBot,
        mentionAuthor: decision.mentionAuthor,
        useVoice: decision.useVoice,
        stickerId,
        gifUrl,
        memeUrl,
        mediaFile,
        mediaOnly: decision.mediaOnly === true,
        availableEmojis,
        quote: decision.quote === true,
        thread: decision.thread === true,
      },
      proactive: !direct,
    });
    deps.logger.debug(
      { messageId: message.id, delayMs, reason: 'respuesta tardía' },
      'Respuesta programada para más tarde',
    );
    return;
  }

  // No reaccionar automáticamente acompañando una respuesta de texto.
  // La reacción solo ocurre cuando la decisión es explícitamente 'react'.

  const turnAbort = new AbortController();
  if (deps.bursts) deps.bursts.activate(burstKey, turnAbort);

  // Antes de generar, espera a que la persona (o cualquiera en el canal) deje
  // de escribir. Si el mensaje es urgente, responde de inmediato.
  if (!urgent && deps.typingTracker) {
    const typingDeadline = Date.now() + 3_000;
    while (Date.now() < typingDeadline && !turnAbort.signal.aborted) {
      if (!deps.typingTracker.isAnyoneTyping(message.channelId, deps.client.user?.id)) break;
      await sleep(200);
    }
  }

  const beforeSend = async (): Promise<boolean> => {
    if (urgent) return true;
    const typingDeadline = Date.now() + 3_000;
    while (Date.now() < typingDeadline && !turnAbort.signal.aborted) {
      if (!deps.typingTracker?.isAnyoneTyping(message.channelId, deps.client.user?.id)) break;
      await sleep(200);
    }
    if (turnAbort.signal.aborted) return false;
    if (deps.typingTracker?.isAnyoneTyping(message.channelId, deps.client.user?.id)) return false;
    if (deps.bursts?.hasNewerInChannel(message.channelId, turnStartedAt, deps.client.user?.id)) {
      return false;
    }
    return true;
  };

  const finishInflight = beginInflight();
  const responseOptions: ResponseOptions = {
    isMentioned: mentioned,
    replyToBot,
    mentionAuthor: decision.mentionAuthor,
    useVoice: decision.useVoice,
    stickerId,
    gifUrl,
    memeUrl,
    mediaFile,
    mediaOnly: decision.mediaOnly === true,
    availableEmojis,
    // Citar o no es decisión del juez, no una regla fija: él ve el hilo
    // completo y sabe si la cita aclara o solo ensucia.
    quote: decision.quote === true,
    thread: decision.thread === true,
    contentOverride: enriched.text,
    mergedMessageIds: turns.map((turn) => turn.id),
    partsOverride: enriched.parts,
    pendingQuestions,
    shouldHold: deps.bursts
      ? () => deps.bursts!.hasNewerSince(burstKey, turnStartedAt)
      : undefined,
    beforeSend,
    abortSignal: turnAbort.signal,
    inVoice: Boolean(guildId && deps.voice?.status(guildId)),
    dynamics: {
      pressure: dynamics.pressure,
      engagement: dynamics.engagement,
      humans: dynamics.humans,
    },
  };
  try {
    let outcome = await deps.responder.respond(lastTurn, 'reply', responseOptions);
    // Garantía mínima: si la decisión fue responder y no salió ningún mensaje,
    // se reintenta una vez. Nunca se reintenta si el turno se abortó, si fue
    // retenido a propósito (typing, ráfaga) o si ya ejecutó herramientas con
    // efecto: repetir el turno duplicaría recuerdos, notas o envíos. El
    // reintento conserva los mismos callbacks de retención.
    if (
      !outcome.sent &&
      !turnAbort.signal.aborted &&
      !outcome.held &&
      !outcome.acted &&
      outcome.messageIds.length === 0
    ) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      try {
        outcome = await deps.responder.respond(lastTurn, 'reply', responseOptions);
      } catch (error) {
        deps.logger.error({ err: error, messageId: message.id }, 'Fallo al reintentar la respuesta');
      }
      if (!outcome.sent) {
        deps.logger.error(
          { messageId: message.id, channelId: message.channelId },
          'La decisión de responder no llegó a enviar mensaje',
        );
      }
    }
    if (!outcome.sent) {
      // El turno no llegó a enviar nada (modelo caído, retenido por typing,
      // NO_REPLY, error de Discord...). Liberar el claim para no quemar el
      // mensaje durante días.
      deps.memory.releaseClaim(message.id);
    }
    if (outcome.sent && !direct) deps.memory.markChime(message.channelId);
    // Chequeo posterior: si nadie responde y la charla sigue abierta, el bot
    // puede decidir si insistir una vez. El contenido y la decisión son del
    // agente; esto solo le da el momento y el contexto.
    if (outcome.sent && settings.agent.enabled && settings.agent.followUps) {
      deps.scheduleConversationCheck?.({
        messageId: lastTurn.id,
        ...(outcome.messageIds[0] ? { replyMessageId: outcome.messageIds[0] } : {}),
        channelId: message.channelId,
        guildId,
        userId: message.author.id,
        at: Date.now() + 12 * 60_000,
      });
    }
    deps.metrics.counter('karakord_actions_total', {
      action: 'reply',
      media: stickerId
        ? 'sticker'
        : gifPath
          ? 'gif-file'
          : memePath
            ? 'meme-file'
            : gifUrl
              ? 'gif'
              : memeUrl
                ? 'meme'
                : decision.useVoice
                  ? 'voice'
                  : 'text',
      sent: outcome.sent ? 'true' : 'false',
    });
    if (memoryAllowed && outcome.sent && settings.agent.enabled && deps.agent) {
      void deps.agent
        .run({
          type: 'after_reply',
          guildId,
          channelId: message.channelId,
          userId: message.author.id,
          messageId: lastTurn.id,
          goal: enriched.text || message.content,
          reason: decision.reason,
          actions: outcome.toolsUsed,
          addressedToOthers,
          mentionsBot: mentioned,
          dynamics: { pressure: dynamics.pressure, engagement: dynamics.engagement },
        })
        .catch((error: unknown) => {
          deps.logger.debug({ err: error, messageId: message.id }, 'Agente: turno autónomo falló');
        });
    }
  } catch (error) {
    deps.metrics.counter('karakord_handler_errors_total', { stage: 'respond' });
    deps.memory.releaseClaim(message.id);
    deps.logger.error({ err: error, messageId: message.id }, 'Fallo al responder');
  } finally {
    finishInflight();
    if (deps.bursts) deps.bursts.deactivate(burstKey, turnAbort);
  }
}

const LLM_EXTRACT_PREDICATES = new Set<FactPredicate>([
  'name',
  'birthday',
  'likes',
  'dislikes',
  'lives_in',
  'from',
  'age',
  'works_at',
  'works_as',
  'studies',
  'pet_name',
  'owns',
  'favorite',
  'note',
  'memory',
]);
const FACT_PREDICATE_ALIASES: Record<string, FactPredicate> = {
  name: 'name',
  nombre: 'name',
  birthday: 'birthday',
  cumple: 'birthday',
  cumpleanos: 'birthday',
  age: 'age',
  edad: 'age',
  like: 'likes',
  likes: 'likes',
  gusta: 'likes',
  gustos: 'likes',
  dislike: 'dislikes',
  dislikes: 'dislikes',
  hate: 'dislikes',
  odia: 'dislikes',
  city: 'lives_in',
  location: 'lives_in',
  lives: 'lives_in',
  lives_in: 'lives_in',
  ciudad: 'lives_in',
  from: 'from',
  origin: 'from',
  work: 'works_as',
  job: 'works_as',
  occupation: 'works_as',
  works_as: 'works_as',
  trabajo: 'works_as',
  workplace: 'works_at',
  works_at: 'works_at',
  company: 'works_at',
  studies: 'studies',
  study: 'studies',
  estudia: 'studies',
  pet: 'pet_name',
  pet_name: 'pet_name',
  mascota: 'pet_name',
  owns: 'owns',
  tiene: 'owns',
  favorite: 'favorite',
  favorito: 'favorite',
  note: 'note',
  nota: 'note',
  memory: 'memory',
};
const llmExtractAt = new Map<string, number>();

function shouldLlmExtract(content: string): boolean {
  const text = content.trim();
  if (text.length < 20 || text.length > 1_200 || text.startsWith('/') || text.endsWith('?')) {
    return false;
  }
  return /\b(me llamo|mi nombre|tengo|vivo|soy de|trabajo|estudio|me gusta|no me gusta|odio|amo|favorit|mi mascota|mi cumple|recuerda|acu[eé]rdate|anota)\b/i.test(
    text,
  );
}

export function parseLlmFacts(raw: string): ExtractedFact[] {
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const facts: ExtractedFact[] = [];
  for (const item of parsed.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const rawPredicate = String((item as { predicate?: unknown }).predicate ?? '')
      .trim()
      .toLowerCase();
    const predicate = FACT_PREDICATE_ALIASES[rawPredicate];
    const object = String((item as { object?: unknown }).object ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200);
    if (!predicate || !LLM_EXTRACT_PREDICATES.has(predicate) || object.length < 2) continue;
    facts.push({ predicate, object, confidence: 0.72, raw: object });
  }
  return facts;
}

async function extractFactsWithBrain(
  deps: HandlerDeps,
  message: Message,
  isDM: boolean,
): Promise<void> {
  const guildKey = isDM ? '' : (message.guildId ?? '');
  if (deps.social && !deps.social.canRemember(message.author.id, guildKey)) return;
  const brain = deps.extractionBrain ?? deps.brain;
  const reply = await brain.chat({
    sessionKey: `karakord:factextract:${message.author.id}:${message.channelId}`,
    messages: [
      {
        role: 'system',
        content:
          'Extrae solo hechos durables y explícitos que la persona dice sobre sí misma: nombre, cumpleaños, gustos, disgustos, ciudad, edad, trabajo, estudios, mascota, pertenencias, favoritos o notas. No inventes. No guardes estados temporales, preguntas, opiniones sobre otras personas ni datos sensibles. Devuelve SOLO un array JSON como [{"predicate":"likes","object":"..."}]. Si no hay nada, devuelve [].',
      },
      { role: 'user', content: message.content.slice(0, 1_200) },
    ],
    maxTokens: 500,
    temperature: 0.1,
    timeoutMs: 8_000,
    maxRetries: 0,
  });
  const facts = parseLlmFacts(reply.text);
  if (facts.length === 0) return;
  if (deps.social && !deps.social.canRemember(message.author.id, guildKey)) return;
  const saved = await deps.memory.saveFacts(message.author.id, facts, {
    scope: isDM ? 'dm' : 'guild',
    channelId: message.channelId,
    messageId: message.id,
    source: 'llm',
    subjectName: message.author.username,
  });
  // Si el consentimiento se revocó mientras se extraía, no dejamos nada.
  if (deps.social && !deps.social.canRemember(message.author.id, guildKey)) {
    for (const fact of saved) deps.memory.deleteFact(fact.id, message.author.id);
    return;
  }
  const labels = facts.map((fact) => `${PREDICATE_LABEL[fact.predicate]}: ${fact.object}`);
  const existingNotes = deps.memory.getUser(message.author.id)?.notes ?? '';
  const merged = new Set(existingNotes.split(' · ').filter(Boolean));
  for (const label of labels) merged.add(label);
  deps.memory.setUserNotes(
    message.author.id,
    truncate([...merged].slice(-12).join(' · '), 600),
  );
  deps.logger.debug(
    { userId: message.author.id, channelId: message.channelId, facts: facts.length },
    'Memoria extraída con IA',
  );
}

function isGifImperative(text: string): boolean {
  return /\b(?:manda|mandar|m[aá]ndame|mandame|env[ií]a|enviar|env[ií]ame|pon|busca|tira|p[aá]same|pasame|quiero)\b[\s\S]{0,35}\bgifs?\b|\bgifs?\s+(?:de|sobre)\b/i.test(
    text,
  );
}

function isMemeImperative(text: string): boolean {
  return /\b(?:manda|mandar|m[aá]ndame|mandame|env[ií]a|enviar|env[ií]ame|haz|crea|pon|busca|tira|p[aá]same|pasame|quiero)\b[\s\S]{0,35}\bmemes?\b|\bmemes?\s+(?:de|sobre)\b/i.test(
    text,
  );
}

function extractGifQuery(text: string): string | undefined {
  const patterns = [
    /\bgifs?\s+(?:de|sobre)\s+(.+)/i,
    /\b(?:manda|mandar|m[aá]ndame|mandame|env[ií]a|enviar|env[ií]ame|pon|busca|tira|p[aá]same|pasame|quiero)\s+(?:un|una|el|la)?\s*gifs?\s*(?:de|sobre)?\s*(.+)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const query = cleanMediaQuery(match?.[1]);
    if (query) return query;
  }
  return undefined;
}

function extractMemeText(text: string): string | undefined {
  const patterns = [
    /\bmemes?\s+(?:de|sobre|que\s+diga)\s+(.+)/i,
    /\b(?:manda|mandar|m[aá]ndame|mandame|env[ií]a|enviar|env[ií]ame|haz|crea|pon|busca|tira|p[aá]same|pasame|quiero)\s+(?:un|una|el|la)?\s*memes?\s*(?:de|sobre|que\s+diga)?\s*(.+)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const value = cleanMediaQuery(match?.[1], 80);
    if (value) return value;
  }
  return undefined;
}

function cleanMediaQuery(value: string | undefined, max = 60): string | undefined {
  if (!value) return undefined;
  const clean = value
    .replace(/<@!?\d+>/g, '')
    .replace(/[¿?¡!.,;:]+/g, ' ')
    .replace(/\b(?:porfa|por favor|please|ahora|ya)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || /^(?:un|una|el|la|uno|gif|gifs|meme|memes|que quieras|lo que quieras)$/i.test(clean)) {
    return undefined;
  }
  return clean.slice(0, max);
}

/** Saludo breve sin más contenido ("buenas", "hola", "sup"). */
export function isShortGreeting(text: string): boolean {
  const clean = text.trim().toLowerCase();
  if (!clean || clean.length > 25 || /[?¿]/.test(clean)) return false;
  if (clean.split(/\s+/).filter(Boolean).length > 3) return false;
  return /^(?:buenas|buenos d[ií]as|buenas tardes|buenas noches|hola+|hey|ei|qu[eé] tal|sup|qu[eé] onda|saludos)\b/.test(
    clean,
  );
}

/** Mensaje reciente del mismo autor que traía una imagen (foto + leyenda aparte). */
export function findRecentImageMessage(
  entries: PendingHistoryEntry[],
  options: { authorId: string; currentId: string; now: number; windowMs?: number },
): PendingHistoryEntry | undefined {
  const cutoff = options.now - (options.windowMs ?? 120_000);
  return entries
    .filter(
      (entry) =>
        entry.id !== options.currentId &&
        entry.role === 'user' &&
        entry.userId === options.authorId &&
        entry.createdAt >= cutoff &&
        /adjunt[oó]\s+\d+\s+imagen/i.test(entry.content),
    )
    .reverse()[0];
}

type PendingHistoryEntry = {
  id: string;
  role: string;
  content: string;
  authorName?: string | null;
  userId: string;
  createdAt: number;
};

/** Última pregunta dirigida al bot que no tuvo respuesta después. */
export function collectPendingQuestions(
  history: PendingHistoryEntry[],
  options: {
    botId?: string;
    botName: string;
    aliases?: string[];
    excludeId?: string;
    now: number;
    maxAgeMs?: number;
    /** Aceptar preguntas sin mención cuando es una charla ya abierta. */
    allowAnyQuestion?: boolean;
  },
): Array<{ author: string; text: string; at: number }> {
  const maxAge = options.maxAgeMs ?? 30 * 60_000;
  const names = [options.botName, ...(options.aliases ?? [])]
    .filter((value): value is string => typeof value === 'string' && value.trim().length >= 2);
  // Una pregunta pendiente por persona: si Antech y Diego preguntan, se
  // conservan las dos en vez de quedarse solo con la última.
  const open = new Map<string, { author: string; text: string; at: number }>();
  for (const entry of history) {
    if (entry.id === options.excludeId) continue;
    if (entry.role === 'assistant') {
      for (const [userId, pending] of open) {
        if (pending.at < entry.createdAt) open.delete(userId);
      }
      continue;
    }
    const addressed =
      Boolean(options.botId && entry.content.includes(options.botId)) ||
      mentionsPersona(entry.content, names) ||
      (options.allowAnyQuestion === true && /[?¿]/u.test(entry.content));
    if (addressed) {
      open.set(entry.userId, {
        author: entry.authorName ?? entry.userId,
        text: entry.content,
        at: entry.createdAt,
      });
    }
  }
  return [...open.values()]
    .filter((pending) => options.now - pending.at <= maxAge)
    .sort((a, b) => a.at - b.at)
    .slice(-3);
}

function hasSubstantiveText(text: string): boolean {
  const stripped = text
    .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, ' ')
    .replace(/<@!?\d+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim();
  const letters = (stripped.match(/\p{L}/gu) ?? []).length;
  const words = stripped.split(/\s+/).filter((word) => word.length >= 2).length;
  if (/[¿?]/.test(text) && letters >= 6) return true;
  return letters >= 8 && words >= 2;
}

export function looksLikeClosure(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  // Una risa al principio no convierte en cierre una pregunta: "jajajaja
  // ¿a qué te refieres?" es una pregunta y debe contestarse.
  if (/[?¿]/.test(clean)) return false;
  if (clean.length > 30) return false;
  return /^(?:ok(?:ay)?|vale|gracias|thanks|thx|jaja(?:ja)*|lol|xd+|👍|❤️|💜|🙌|nos vemos|hasta luego|buenas noches)\b/iu.test(
    clean,
  );
}

/**
 * Un saludo suelto («hola Ranch!») no es una invitación a contestar. Si el
 * autor sigue una conversación con el bot, el juez puede decidir responder,
 * pero este atajo no debe forzarlo.
 */
function looksLikeGreeting(text: string): boolean {
  return /^(?:hola+|holi|buenas|buenos d[ií]as|buen d[ií]a|buenas tardes|buenas noches|hey|qu[eé] tal|qu[eé] onda|saludos)\b/iu.test(
    text.trim(),
  );
}

export const __testing = { isSupportedChannel, isMentioned, channelPolicy };

/** Mínimo de un mensaje para mirar sus adjuntos sin acoplar todo discord.js. */
interface DrawReferenceMessage {
  author?: { id?: string; bot?: boolean };
  attachments?: { values(): Iterable<{ contentType?: string | null }> };
}

function hasImageAttachment(message: DrawReferenceMessage): boolean {
  for (const file of message.attachments?.values() ?? []) {
    const mime = (file.contentType ?? '').toLowerCase();
    if (!mime || mime.startsWith('image/') || mime === 'application/octet-stream') return true;
  }
  return false;
}

function iterateMessages(batch: unknown): Message[] {
  if (!batch || typeof batch !== 'object') return [];
  if (Array.isArray(batch)) return batch as Message[];
  const values = (batch as { values?: () => Iterable<Message> }).values;
  return typeof values === 'function' ? [...values.call(batch)] : [];
}

/**
 * Reúne las imágenes que deben acompañar un pedido de dibujo: las del propio
 * mensaje, las del mensaje citado y, si no hay ninguna, la última imagen que
 * mandó esa persona al canal. Así «rehacer esta imagen» conserva la foto que
 * la persona acaba de enviar y no dibuja a otro personaje.
 */
export async function collectDrawReferenceParts(
  message: Message,
  deps: Pick<HandlerDeps, 'fetchImpl'>,
  options: { recentFallback?: boolean } = {},
): Promise<Array<{ mime: string; base64: string }>> {
  const images: Array<{ mime: string; base64: string }> = [];
  const seen = new Set<string>();
  const collect = async (target: Message | null | undefined): Promise<void> => {
    if (!target || target.attachments.size === 0 || images.length >= 4) return;
    const parts = await collectImageParts(target, {
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      maxImages: Math.max(1, 4 - images.length),
    });
    for (const part of parts.parts) {
      if (part.type !== 'image' || seen.has(part.data)) continue;
      seen.add(part.data);
      images.push({ mime: part.mimeType, base64: part.data });
      if (images.length >= 4) break;
    }
  };
  await collect(message);
  const channel = message.channel as unknown as {
    messages?: {
      fetch: (options?: { limit?: number } | string) => Promise<unknown>;
    };
  };
  if (images.length < 4 && message.reference?.messageId && channel.messages) {
    try {
      const quoted = await channel.messages.fetch(message.reference.messageId);
      if (quoted && typeof quoted === 'object' && 'attachments' in quoted) {
        await collect(quoted as Message);
      }
    } catch {
      // Un mensaje borrado o inaccesible no debe romper el dibujo.
    }
  }
  if (images.length === 0 && channel.messages && options.recentFallback !== false) {
    try {
      const batch = await channel.messages.fetch({ limit: 10 });
      for (const entry of iterateMessages(batch)) {
        if (entry.author?.id !== message.author.id || entry.author.bot) continue;
        if (!hasImageAttachment(entry)) continue;
        await collect(entry);
        if (images.length > 0) break;
      }
    } catch {
      // El historial es un extra: sin él se sigue con el prompt solo.
    }
  }
  return images.slice(0, 4);
}

/**
 * Detecta un pedido de dibujo con contenido adulto. No sustituye al modelo
 * para conversar: solo evita que se niegue a encargar algo que la herramienta
 * ya sabe hacer. Los límites (menores, sin consentimiento) siguen activos en
 * el generador.
 */
function detectAdultDrawRequest(text: string): string | null {
  const pideDibujo = /\b(dib[uú]j\w*|ilustra\w*|imagen|arte|pint\w*)\b/i.test(text);
  const adulto = /\b(nsfw|expl[ií]cit\w*|desnud\w*|er[oó]tic\w*|porn\w*|sexual|sin ropa|sin nada)\b/i.test(text);
  if (!pideDibujo || !adulto) return null;
  return text.replace(/\s+/g, ' ').trim().slice(0, 1_200);
}

/**
 * Comando `advanced` (solo owner, solo MD). Sintaxis:
 *   advanced [nsfw|sfw] <prompt>
 * Las imágenes adjuntas se usan como referencia de apariencia.
 */
function parseAdvancedCommand(
  text: string,
): { nsfw: boolean; pose: boolean; prompt: string } | null {
  const match = /^\s*(?:!|\/)?advanced\b([\s\S]*)$/i.exec(text ?? '');
  if (!match) return null;
  let resto = (match[1] ?? '').trim();
  let nsfw = false;
  let pose = false;
  // Los flags pueden venir en cualquier orden: nsfw|sfw y pose.
  for (let i = 0; i < 3; i += 1) {
    const flag = /^\s*(nsfw|sfw|pose)\b[\s:,-]*/i.exec(resto);
    if (!flag) break;
    const valor = (flag[1] ?? '').toLowerCase();
    if (valor === 'pose') pose = true;
    else nsfw = valor === 'nsfw';
    resto = resto.slice(flag[0].length).trim();
  }
  resto = resto.replace(/^[:,-]+\s*/, '').trim();
  return { nsfw, pose, prompt: resto };
}
