import type { Client, Message } from 'discord.js';
import type { Logger } from '../logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { MemoryStore } from '../memory/store.js';
import type { SocialMemory } from '../memory/social.js';
import type { SettingsService } from '../settings/service.js';
import { inferReactionOutcome, relationshipDelta } from '../human/feedback.js';
import { TypingTracker } from '../human/perception.js';
import {
  createSocialHandlers,
  type MemberJoinEvent,
  type MemberLeaveEvent,
  type MessageEditedEvent,
  type ReactionEvent,
  type ScheduledEventEvent,
  type SocialEventSink,
  type SocialHandlers,
} from './social.js';

export interface SocialRuntimeDeps {
  client: Client;
  memory: MemoryStore;
  social: SocialMemory;
  settings: SettingsService;
  logger: Logger;
  metrics: Metrics;
  botId?: string;
  /** Se llama cuando una edición añade una mención o una pregunta. */
  onEditedMessage?: (message: Message, event: MessageEditedEvent) => Promise<void>;
  onMemberJoin?: (event: MemberJoinEvent) => Promise<void>;
  onMemberLeave?: (event: MemberLeaveEvent) => Promise<void>;
  onReaction?: (event: ReactionEvent) => Promise<void>;
  onScheduledEvent?: (event: ScheduledEventEvent) => Promise<void>;
}

export interface SocialRuntime {
  handlers: SocialHandlers;
  sink: SocialEventSink;
  typing: TypingTracker;
}

/**
 * Une los handlers sociales con la memoria y los servicios del bot.
 *
 * La lógica pesada (bienvenidas, iniciativa, respuestas a ediciones) se inyecta
 * con callbacks para que este módulo siga siendo fácil de probar y no dependa
 * del cerebro ni del scheduler.
 */
export function createSocialRuntime(deps: SocialRuntimeDeps): SocialRuntime {
  const typing = new TypingTracker();
  const botId = deps.botId ?? deps.client.user?.id ?? '';

  const sink: SocialEventSink = {
    async onMessageEdited(event) {
      if (!event.newContent) return;
      deps.memory.updateMessageContent(event.messageId, event.newContent);
      deps.social.recordEvent(`edit:${event.messageId}:${event.editedAt}`, {
        guildId: event.guildId,
        channelId: event.channelId,
        kind: 'message.edit',
        actorId: event.authorId,
        targetId: event.messageId,
        detail: { addsQuestion: event.addsQuestion, mentionsBot: event.mentionsBot },
      });
      if (event.authorIsBot) return;
      // Si el turno original ya reclamó el mensaje (en curso o contestado), el
      // reproceso moriría en `claimMessage`. Se evita antes de pasar por el
      // juez para no gastar una llamada sin respuesta posible.
      if (deps.memory.isMessageClaimed(event.messageId)) {
        deps.logger.debug(
          { messageId: event.messageId },
          'Edición ignorada: el mensaje ya está reclamado por un turno',
        );
        return;
      }
      if (
        (event.mentionsBot || event.addsQuestion) &&
        deps.onEditedMessage &&
        event.channelId
      ) {
        const channel = await deps.client.channels.fetch(event.channelId).catch(() => null);
        if (channel && 'messages' in channel) {
          const message = await channel.messages.fetch(event.messageId).catch(() => null);
          if (message) await deps.onEditedMessage(message, event);
        }
      }
    },

    async onMessageDeleted(event) {
      deps.memory.deleteMessage(event.messageId);
      if (event.channelId) {
        const attention = deps.social.getAttention(event.channelId);
        if (attention?.pendingReplyId === event.messageId) {
          deps.social.setPendingReply(event.channelId, null);
        }
      }
      deps.social.recordEvent(`delete:${event.messageId}`, {
        guildId: event.guildId,
        channelId: event.channelId,
        kind: 'message.delete',
        actorId: event.authorId,
        targetId: event.messageId,
        detail: { hadContent: Boolean(event.content) },
      });
    },

    async onReaction(event) {
      if (event.action !== 'add' || event.userIsBot) return;
      if (!event.messageAuthorIsBot) {
        await deps.onReaction?.(event);
        return;
      }
      const outcome = inferReactionOutcome({
        reactionAuthorId: event.userId,
        botId,
        messageAuthorId: event.messageAuthorId ?? botId,
        emoji: event.emoji,
      });
      if (!outcome) return;
      deps.social.recordFeedback({
        messageId: event.messageId,
        channelId: event.channelId,
        guildId: event.guildId,
        userId: event.userId,
        outcome,
        sentiment: outcome === 'negative' ? -0.6 : 0.3,
        detail: { emoji: event.emoji },
      });
      if (event.guildId) {
        deps.social.bumpRelationship(
          event.userId,
          event.guildId,
          { ...relationshipDelta(outcome), interaction: true },
          event.at,
        );
      }
      await deps.onReaction?.(event);
    },

    async onMemberJoin(event) {
      deps.social.recordEvent(`join:${event.guildId}:${event.userId}`, {
        guildId: event.guildId,
        kind: 'member.join',
        actorId: event.userId,
        detail: {
          memberCount: event.memberCount,
          displayName: event.displayName,
          username: event.username,
          isBot: event.userIsBot,
          joinedAt: event.joinedAt,
        },
        createdAt: event.at,
      });
      if (event.userIsBot) return;
      await deps.onMemberJoin?.(event);
    },

    async onMemberLeave(event) {
      deps.social.recordEvent(`leave:${event.guildId}:${event.userId}`, {
        guildId: event.guildId,
        kind: 'member.leave',
        actorId: event.userId,
        detail: {
          memberCount: event.memberCount,
          displayName: event.displayName,
          username: event.username,
          isBot: event.userIsBot,
        },
        createdAt: event.leftAt,
      });
      if (event.userIsBot) return;
      await deps.onMemberLeave?.(event);
    },

    async onTyping(event) {
      if (event.userIsBot) return;
      typing.note(event.userId, event.channelId, event.startedAt);
    },

    async onScheduledEvent(event) {
      deps.social.recordEvent(`event:${event.id}:${event.action}:${event.at}`, {
        guildId: event.guildId,
        channelId: event.channelId,
        kind: `scheduled_event.${event.action}`,
        targetId: event.id,
        detail: {
          name: event.name,
          description: event.description,
          scheduledStartAt: event.scheduledStartAt,
          scheduledEndAt: event.scheduledEndAt,
          changes: event.changes,
        },
        createdAt: event.at,
      });
      await deps.onScheduledEvent?.(event);
    },
  };

  const handlers = createSocialHandlers({
    sink,
    logger: deps.logger,
    metrics: deps.metrics,
    botId,
    botNames: [deps.settings.get().identity.name, deps.settings.get().identity.nickname].filter(
      (name): name is string => Boolean(name),
    ),
  });

  return { handlers, sink, typing };
}
