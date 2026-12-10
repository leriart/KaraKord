import { EmbedBuilder, MessageFlags, type ButtonInteraction, type Client, type Message } from 'discord.js';
import type { Logger } from '../logger.js';
import type { MemoryStore } from '../memory/store.js';

export interface DmApprovalDeps {
  client: Client;
  memory: MemoryStore;
  logger: Logger;
}

function firstWord(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .split(' ')[0]
    .replace(/[!.,¡¿?]/g, '');
}

export type DmApprovalVerdict = 'approve' | 'deny' | null;

/** Interpreta "sí", "no", "dale", etc. al inicio de una respuesta del owner. */
export function parseDmApprovalReply(content: string): DmApprovalVerdict {
  const word = firstWord(content);
  if (['si', 'sí', 'dale', 'aprueba', 'aprobado', 'ok', 'va', 'hazlo'].includes(word)) {
    return 'approve';
  }
  if (['no', 'nel', 'deniega', 'rechaza', 'cancela'].includes(word)) {
    return 'deny';
  }
  return null;
}

/**
 * Procesa respuestas del owner a una solicitud de MD del bot.
 * Formatos: responder al mensaje con 'sí'/'no', escribir 'sí <código>',
 * o un 'sí'/'no' cuando solo hay una solicitud pendiente.
 */
export async function handleDmApprovalReply(
  message: Message,
  deps: DmApprovalDeps,
  ownerIds: readonly string[],
): Promise<boolean> {
  if (message.inGuild()) return false;
  if (!ownerIds.includes(message.author.id)) return false;

  const normalized = message.content.trim().toLowerCase();
  const verdict = parseDmApprovalReply(normalized);
  if (!verdict) return false;
  // Sin referencia ni código, solo se acepta un "sí"/"no" limpio. Un "ok"
  // dentro de otra frase no debe aprobar un MD por accidente.
  const exactVerdict = /^(si|sí|dale|aprueba|aprobado|ok|va|hazlo|no|nel|deniega|rechaza|cancela)$/i.test(
    normalized.replace(/[!.,¡¿?]/g, '').trim(),
  );
  const explicitApproval =
    /^(?:(si|sí|dale|aprueba|aprobado|ok|va|hazlo)(?:\s*(?:,|y)?\s*(?:dale|por favor|mándalo|mandalo|hazlo|ya)){0,2})$/i.test(
      normalized.replace(/[!.,¡¿?]/g, '').trim(),
    );

  let approval = null;
  const referenced = message.reference?.messageId;
  if (referenced) {
    approval = deps.memory.findDmApprovalByRequestMessage(referenced);
  }
  const code = normalized.match(/[a-f0-9]{8}/)?.[0];
  if (!approval && code) {
    approval = deps.memory.getDmApproval(code);
  }
  if (!approval && exactVerdict) {
    const pending = deps.memory.listDmApprovals('pending', 2);
    if (pending.length === 1) approval = pending[0] ?? null;
  }
  if (!approval || (approval.status !== 'pending' && approval.status !== 'sending')) return false;
  // Citar el embed no convierte cualquier "ok, gracias" en una aprobación.
  if (verdict === 'approve' && !code && !explicitApproval) return false;

  const name = approval.targetName ?? approval.targetUserId;
  if (verdict === 'deny') {
    if (!deps.memory.resolveDmApproval(approval.id, 'denied', message.author.id)) {
      // El envío ya arrancó: no se puede cancelar ni volver a reclamar la
      // solicitud. Se registra la negativa y se responde con honestidad.
      const current = deps.memory.getDmApproval(approval.id);
      if (
        current?.status === 'sending' &&
        deps.memory.denyDmApprovalWhileSending(approval.id, message.author.id)
      ) {
        await message
          .reply({
            content: 'Uy, ya se estaba enviando; esta vez no pude detenerlo.',
            allowedMentions: { parse: [] },
          })
          .catch((error: unknown) =>
            deps.logger.debug({ err: error }, 'No se pudo avisar de la negativa tardía'),
          );
        return true;
      }
      await message
        .reply({ content: 'Esa solicitud ya estaba resuelta.', allowedMentions: { parse: [] } })
        .catch(() => undefined);
      return true;
    }
    await replaceWithResolved(message.channel, approval.requestMessageId, approval, 'denied');
    await message
      .reply({ content: 'Ok, no le escribo.', allowedMentions: { parse: [] } })
      .catch((error: unknown) =>
        deps.logger.debug({ err: error }, 'No se pudo confirmar la denegación de MD'),
      );
    return true;
  }

  // Compare-and-set antes de enviar: si dos aprobaciones (texto + botón, doble
  // clic) leen `pending`, solo una gana y las demás abortan sin mandar el MD.
  if (!deps.memory.claimDmApproval(approval.id)) {
    await message
      .reply({
        content: 'Esa solicitud ya está en marcha o resuelta; no la envío otra vez.',
        allowedMentions: { parse: [] },
      })
      .catch(() => undefined);
    return true;
  }

  const target = await deps.client.users.fetch(approval.targetUserId).catch(() => null);
  if (!target) {
    deps.memory.finalizeDmApproval(approval.id, 'failed', message.author.id, 'usuario no encontrado');
    await replaceWithResolved(message.channel, approval.requestMessageId, approval, 'failed');
    await message
      .reply({
        content: 'No encontré a esa persona en Discord; no pude enviarle el MD.',
        allowedMentions: { parse: [] },
      })
      .catch(() => undefined);
    return true;
  }

  try {
    const sent = await target.send({
      content: approval.content,
      allowedMentions: { parse: [] },
    });
    deps.memory.recordMessage({
      id: sent.id,
      channelId: sent.channelId,
      guildId: undefined,
      userId: deps.client.user?.id ?? 'bot',
      authorName: deps.client.user?.username ?? 'bot',
      role: 'assistant',
      content: approval.content,
      isDm: true,
    });
    deps.memory.finalizeDmApproval(approval.id, 'sent', message.author.id);
    await replaceWithResolved(message.channel, approval.requestMessageId, approval, 'sent');
    deps.memory.audit({
      actor: deps.client.user?.username ?? 'bot',
      action: 'agent.send_dm',
      target: sent.id,
      detail: { userId: approval.targetUserId, approvalId: approval.id, approvedBy: message.author.id },
    });
    await message
      .reply({ content: 'Listo, ya le escribí a ' + name + '.', allowedMentions: { parse: [] } })
      .catch(() => undefined);
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 300) : 'error de Discord';
    deps.memory.finalizeDmApproval(approval.id, 'failed', message.author.id, detail);
    await replaceWithResolved(message.channel, approval.requestMessageId, approval, 'failed');
    await message
      .reply({
        content: 'No pude enviarle el MD; revisa que siga compartiendo un servidor conmigo.',
        allowedMentions: { parse: [] },
      })
      .catch(() => undefined);
  }
  return true;
}

async function replaceWithResolved(
  channel: Message["channel"] | null,
  messageId: string | undefined,
  approval: { id: string; targetUserId: string; targetName?: string; content: string; reason?: string },
  status: "sent" | "denied" | "failed",
): Promise<void> {
  if (!channel || !messageId || !("messages" in channel)) return;
  const target = await channel.messages.fetch(messageId).catch(() => null);
  if (!target) return;
  await target
    .edit({ embeds: [resolvedEmbed(approval, status)], components: [] })
    .catch(() => undefined);
}

function resolvedEmbed(
  approval: { id: string; targetUserId: string; targetName?: string; content: string; reason?: string },
  status: 'sent' | 'denied' | 'failed',
): EmbedBuilder {
  const name = approval.targetName ?? approval.targetUserId;
  const title =
    status === 'sent'
      ? '✅ Enviado a ' + name
      : status === 'denied'
        ? '✖️ Solicitud rechazada'
        : '⚠️ No se pudo enviar';
  const color = status === 'sent' ? 0x34d399 : status === 'denied' ? 0xfb7185 : 0xfbbf24;
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription('> ' + approval.content.slice(0, 700).split('\n').join('\n> '))
    .addFields(
      { name: 'Para', value: name + ' (' + approval.targetUserId + ')', inline: true },
      { name: 'Motivo', value: (approval.reason ?? 'conversación').slice(0, 300), inline: false },
    )
    .setFooter({ text: 'Solicitud ' + approval.id });
}

/** Procesa los botones Aprobar/Rechazar del embed de solicitud de MD. */
export async function handleDmApprovalButton(
  interaction: ButtonInteraction,
  deps: DmApprovalDeps,
  ownerIds: readonly string[],
): Promise<boolean> {
  const [prefix, action, approvalId] = interaction.customId.split(':');
  if (prefix !== 'dmapproval') return false;
  if (action !== 'approve' && action !== 'deny') return false;
  if (!ownerIds.includes(interaction.user.id)) {
    await interaction
      .reply({ content: 'Solo el owner puede aprobar esto.', flags: MessageFlags.Ephemeral })
      .catch(() => undefined);
    return true;
  }
  const approval = approvalId ? deps.memory.getDmApproval(approvalId) : null;
  if (!approval) {
    await interaction
      .reply({ content: 'No encontré esa solicitud.', flags: MessageFlags.Ephemeral })
      .catch(() => undefined);
    return true;
  }
  if (approval.status !== 'pending' && approval.status !== 'sending') {
    await interaction
      .reply({ content: 'Esta solicitud ya fue resuelta.', flags: MessageFlags.Ephemeral })
      .catch(() => undefined);
    return true;
  }

  if (action === 'deny') {
    if (!deps.memory.resolveDmApproval(approval.id, 'denied', interaction.user.id)) {
      const current = deps.memory.getDmApproval(approval.id);
      if (
        current?.status === 'sending' &&
        deps.memory.denyDmApprovalWhileSending(approval.id, interaction.user.id)
      ) {
        await interaction
          .reply({
            content: 'Ya se estaba enviando; esta vez no pude detenerlo.',
            flags: MessageFlags.Ephemeral,
          })
          .catch(() => undefined);
        return true;
      }
      await interaction
        .reply({ content: 'Esta solicitud ya fue resuelta.', flags: MessageFlags.Ephemeral })
        .catch(() => undefined);
      return true;
    }
    await interaction
      .update({ embeds: [resolvedEmbed(approval, 'denied')], components: [] })
      .catch(async () => {
        await replaceWithResolved(interaction.channel, approval.requestMessageId, approval, 'denied');
      });
    return true;
  }

  // Igual que en la respuesta por texto: una sola aprobación envía el MD.
  if (!deps.memory.claimDmApproval(approval.id)) {
    await interaction
      .reply({
        content: 'Esta solicitud ya está en marcha o resuelta.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => undefined);
    return true;
  }

  const target = await deps.client.users.fetch(approval.targetUserId).catch(() => null);
  if (!target) {
    deps.memory.finalizeDmApproval(approval.id, 'failed', interaction.user.id, 'usuario no encontrado');
    await interaction
      .update({ embeds: [resolvedEmbed(approval, 'failed')], components: [] })
      .catch(async () => {
        await replaceWithResolved(interaction.channel, approval.requestMessageId, approval, 'failed');
      });
    return true;
  }

  try {
    const sent = await target.send({
      content: approval.content,
      allowedMentions: { parse: [] },
    });
    deps.memory.recordMessage({
      id: sent.id,
      channelId: sent.channelId,
      guildId: undefined,
      userId: deps.client.user?.id ?? 'bot',
      authorName: deps.client.user?.username ?? 'bot',
      role: 'assistant',
      content: approval.content,
      isDm: true,
    });
    deps.memory.finalizeDmApproval(approval.id, 'sent', interaction.user.id);
    deps.memory.audit({
      actor: deps.client.user?.username ?? 'bot',
      action: 'agent.send_dm',
      target: sent.id,
      detail: {
        userId: approval.targetUserId,
        approvalId: approval.id,
        approvedBy: interaction.user.id,
        via: 'button',
      },
    });
    await interaction
      .update({ embeds: [resolvedEmbed(approval, 'sent')], components: [] })
      .catch(async () => {
        await replaceWithResolved(interaction.channel, approval.requestMessageId, approval, 'sent');
      });
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 300) : 'error de Discord';
    deps.memory.finalizeDmApproval(approval.id, 'failed', interaction.user.id, detail);
    await interaction
      .update({ embeds: [resolvedEmbed(approval, 'failed')], components: [] })
      .catch(async () => {
        await replaceWithResolved(interaction.channel, approval.requestMessageId, approval, 'failed');
      });
  }
  return true;
}
