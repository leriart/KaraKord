import {
  PermissionsBitField,
  StickerFormatType,
  type AnyThreadChannel,
  type InviteCreateOptions,
  type Message,
  type MessageCreateOptions,
  type MessageMentionOptions,
  type MessageReplyOptions,
  type ThreadAutoArchiveDuration,
} from 'discord.js';
import { isSafeMediaUrl } from './media.js';
import { stripResidualDirectives } from './toolDirectives.js';
import { trimIncompleteEnding } from '../util/text.js';

/**
 * Acciones de Discord tolerantes a fallos.
 *
 * Todas las funciones de este modulo degradan a `false`/`null`/`{ ok: false }`
 * cuando faltan permisos, caches o la version de discord.js no soporta algo.
 * Nunca deben romper el turno de respuesta por un error de Discord.
 */

export interface ActionResult {
  ok: boolean;
  id?: string;
  error?: string;
}

/**
 * Contrato minimo de permisos que usan los canales de guild e hilos. Se deja
 * deliberadamente estructural para poder probar con dobles sin red.
 */
export interface PermissionHolder {
  has(permission: bigint): boolean;
}

export interface PermissionChannel {
  permissionsFor?(member: unknown): PermissionHolder | null | undefined;
  guild?: {
    members?: {
      me?: unknown;
    } | null;
  } | null;
}

function permissionMember(channel: PermissionChannel, me?: unknown): unknown {
  return me ?? channel.guild?.members?.me ?? null;
}

function hasPermission(channel: PermissionChannel, me: unknown, flag: bigint): boolean {
  try {
    if (!channel || typeof channel.permissionsFor !== 'function') return false;
    const member = permissionMember(channel, me);
    if (!member) return false;
    const permissions = channel.permissionsFor(member);
    return permissions?.has(flag) === true;
  } catch {
    return false;
  }
}

/** Puede escribir mensajes en el canal. */
export function canSend(channel: PermissionChannel, me?: unknown): boolean {
  return hasPermission(channel, me, PermissionsBitField.Flags.SendMessages);
}

/** Puede añadir reacciones. */
export function canReact(channel: PermissionChannel, me?: unknown): boolean {
  return hasPermission(channel, me, PermissionsBitField.Flags.AddReactions);
}

/**
 * Puede crear hilos. Discord separa hilos publicos y privados; basta con tener
 * uno de los dos permisos para considerar que la accion es posible.
 */
export function canThread(channel: PermissionChannel, me?: unknown): boolean {
  return (
    hasPermission(channel, me, PermissionsBitField.Flags.CreatePublicThreads) ||
    hasPermission(channel, me, PermissionsBitField.Flags.CreatePrivateThreads)
  );
}

/** Puede fijar mensajes. */
export function canPin(channel: PermissionChannel, me?: unknown): boolean {
  return hasPermission(channel, me, PermissionsBitField.Flags.PinMessages);
}

/** Puede gestionar (borrar) mensajes de otras personas. */
export function canManageMessages(channel: PermissionChannel, me?: unknown): boolean {
  return hasPermission(channel, me, PermissionsBitField.Flags.ManageMessages);
}

/** Puede crear invitaciones en el canal. */
export function canCreateInvite(channel: PermissionChannel, me?: unknown): boolean {
  return hasPermission(channel, me, PermissionsBitField.Flags.CreateInstantInvite);
}

/**
 * Política central de acciones sensibles. Es deliberadamente determinista:
 * primero el canal, después el rol/permiso del actor y por último el cooldown.
 * El owner/admin de la instalación queda exento de permisos y cooldowns; el
 * resto necesita el permiso real de Discord y, en acciones repetibles, esperar.
 */
export type GatedAction = 'publish' | 'invite' | 'poll' | 'thread';

export interface ActionPolicyInput {
  action: GatedAction;
  message: Message;
  ownerUsers?: readonly string[];
  adminUsers?: readonly string[];
  /** Política del canal donde se ejecuta la acción. `off` siempre niega. */
  channelPolicy?: string;
  /** Última vez que el mismo actor ejecutó la acción en el canal. */
  lastActionAt?: number;
  cooldownMs?: number;
  now?: number;
}

export interface ActionPolicyDecision {
  allowed: boolean;
  reason: 'ok' | 'dm' | 'channel-off' | 'missing-permission' | 'cooldown';
  retryAfterMs?: number;
}

export const ACTION_COOLDOWN_MS = 30_000;

const PUBLISH_PERMISSIONS = [
  PermissionsBitField.Flags.ManageMessages,
  PermissionsBitField.Flags.ManageGuild,
  PermissionsBitField.Flags.Administrator,
];
const INVITE_PERMISSIONS = [
  PermissionsBitField.Flags.CreateInstantInvite,
  PermissionsBitField.Flags.ManageGuild,
  PermissionsBitField.Flags.Administrator,
];
const POLL_PERMISSIONS = [
  PermissionsBitField.Flags.SendMessages,
  PermissionsBitField.Flags.ManageMessages,
  PermissionsBitField.Flags.ManageGuild,
  PermissionsBitField.Flags.Administrator,
];
const THREAD_PERMISSIONS = [
  PermissionsBitField.Flags.CreatePublicThreads,
  PermissionsBitField.Flags.CreatePrivateThreads,
  PermissionsBitField.Flags.ManageThreads,
  PermissionsBitField.Flags.ManageGuild,
  PermissionsBitField.Flags.Administrator,
];

function permissionsForAction(action: GatedAction): readonly bigint[] {
  if (action === 'invite') return INVITE_PERMISSIONS;
  if (action === 'poll') return POLL_PERMISSIONS;
  if (action === 'thread') return THREAD_PERMISSIONS;
  return PUBLISH_PERMISSIONS;
}

function actorHasAnyPermission(message: Message, flags: readonly bigint[]): boolean {
  const member = message.member;
  if (!member) return false;
  // Primero el permiso efectivo en el canal (respeta overwrites); el permiso
  // global del miembro queda como respaldo para dobles sin permissionsFor.
  const channel = message.channel as unknown as PermissionChannel;
  if (typeof channel.permissionsFor === 'function') {
    try {
      const resolved = channel.permissionsFor(member);
      if (resolved) return flags.some((flag) => resolved.has(flag));
    } catch {
      // Sigue con el permiso global.
    }
  }
  const permissions = (member as unknown as { permissions?: PermissionHolder }).permissions;
  if (permissions && typeof permissions.has === 'function') {
    try {
      return flags.some((flag) => permissions.has(flag));
    } catch {
      return false;
    }
  }
  return false;
}

export function evaluateActionPolicy(input: ActionPolicyInput): ActionPolicyDecision {
  const { message } = input;
  if (!message?.guild) return { allowed: false, reason: 'dm' };
  if (input.channelPolicy === 'off') return { allowed: false, reason: 'channel-off' };

  const actorId = message.author?.id ?? '';
  const isAdminActor =
    Boolean(actorId) &&
    ((input.ownerUsers ?? []).includes(actorId) || (input.adminUsers ?? []).includes(actorId));
  if (!isAdminActor && !actorHasAnyPermission(message, permissionsForAction(input.action))) {
    return { allowed: false, reason: 'missing-permission' };
  }

  if (!isAdminActor && input.action !== 'publish' && input.lastActionAt !== undefined) {
    const now = input.now ?? Date.now();
    const cooldownMs = Math.max(0, input.cooldownMs ?? ACTION_COOLDOWN_MS);
    const elapsed = now - input.lastActionAt;
    if (elapsed < cooldownMs) {
      return {
        allowed: false,
        reason: 'cooldown',
        retryAfterMs: Math.max(0, cooldownMs - Math.max(0, elapsed)),
      };
    }
  }

  return { allowed: true, reason: 'ok' };
}

export interface ActorActionAuditEntry {
  action: string;
  detail?: unknown;
  createdAt: number;
}

function auditDetailRecord(detail: unknown): Record<string, unknown> {
  if (typeof detail === 'string') {
    try {
      const parsed = JSON.parse(detail) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return detail && typeof detail === 'object' && !Array.isArray(detail)
    ? (detail as Record<string, unknown>)
    : {};
}

/** Última ejecución auditada del mismo actor para una acción y canal. */
export function lastActorActionAt(
  entries: readonly ActorActionAuditEntry[],
  action: string,
  userId: string,
  channelId: string,
  now = Date.now(),
): number | undefined {
  let latest: number | undefined;
  for (const entry of entries) {
    if (entry.action !== action || entry.createdAt > now) continue;
    const detail = auditDetailRecord(entry.detail);
    if (detail.userId !== userId || detail.channelId !== channelId) continue;
    if (latest === undefined || entry.createdAt > latest) latest = entry.createdAt;
  }
  return latest;
}

const INTERNAL_DIRECTIVE_PATTERN =
  /\[\[\s*[a-zA-Z_][\w-]*(?:\s+[^\]\n]*|:[^\]\n]*)?\]\]/g;

/**
 * Ultimo filtro antes de llamar a discord.js: ninguna sintaxis `[[...]]`
 * interna puede llegar al usuario. Ademas de las directivas completas,
 * descarta una directiva cortada al final del texto (`"hola [[reply_to"`),
 * que de otro modo quedaria visible.
 */
export function sanitizeOutgoingText(text: unknown): string {
  if (typeof text !== 'string') return '';
  const stripped = stripResidualDirectives(text);
  return trimIncompleteEnding(
    stripped.replace(/\[\[\s*[a-zA-Z_][\w-]*(?:[\s:][^\]\n]*)?\]?\s*$/g, '').trim(),
  );
}

/**
 * Quita directivas internas del texto que se guarda en el prompt. El historial
 * es contenido de usuarios y nunca debe actuar como instrucciones ejecutables.
 */
export function stripActionDirectives(text: unknown): string {
  if (typeof text !== 'string') return '';
  return text
    .replace(INTERNAL_DIRECTIVE_PATTERN, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface ThreadForReplyOptions {
  name: string;
  autoArchiveDuration?: ThreadAutoArchiveDuration;
}

/** Limpia y recorta el nombre de un hilo al limite de Discord (100). */
export function sanitizeThreadName(name: unknown): string {
  const clean =
    typeof name === 'string'
      ? sanitizeOutgoingText(name)
          .replace(/[\u0000-\u001f\u007f]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
  return (clean || 'Conversación').slice(0, 100);
}

/**
 * Crea un hilo a partir del mensaje que se va a responder. Devuelve el hilo o
 * null si no hay permisos, el mensaje no admite hilos o Discord falla.
 */
export async function createThreadForReply(
  message: Message,
  options: ThreadForReplyOptions,
): Promise<AnyThreadChannel | null> {
  try {
    if (!message || typeof message.startThread !== 'function') return null;
    const thread = await message.startThread({
      name: sanitizeThreadName(options?.name),
      ...(options?.autoArchiveDuration !== undefined
        ? { autoArchiveDuration: options.autoArchiveDuration }
        : {}),
    });
    return thread ?? null;
  } catch {
    return null;
  }
}

export interface ThreadSendTarget {
  send(options: MessageCreateOptions): Promise<unknown>;
}

export interface SendThreadResult extends ActionResult {
  sent: number;
}

/**
 * Envia los fragmentos en orden. Se detiene en el primer fallo para no dejar
 * una respuesta a medias sin saberlo, y devuelve cuantos llegaron a enviarse.
 */
export async function sendInThread(
  thread: ThreadSendTarget,
  chunks: readonly string[],
): Promise<SendThreadResult> {
  let sent = 0;
  try {
    if (!thread || typeof thread.send !== 'function') {
      return { ok: false, sent, error: 'hilo no disponible' };
    }
    for (const chunk of chunks) {
      const content = sanitizeOutgoingText(chunk);
      if (!content) continue;
      await thread.send({ content, allowedMentions: { parse: [] } });
      sent += 1;
    }
    return { ok: true, sent };
  } catch (error) {
    return { ok: false, sent, error: describeError(error) };
  }
}

export interface NativePollOptions {
  question: string;
  answers: readonly string[];
  durationHours?: number;
}

export interface PollSendChannel {
  send(options: MessageCreateOptions): Promise<{ id: string }>;
}

const POLL_QUESTION_MAX = 300;
const POLL_ANSWER_MAX = 55;
const POLL_MIN_ANSWERS = 2;
const POLL_MAX_ANSWERS = 10;
const POLL_DEFAULT_HOURS = 24;
const POLL_MAX_HOURS = 768;

/**
 * Crea una encuesta nativa. Devuelve el mensaje enviado o null si los datos no
 * son validos o si la version de discord.js no entiende el campo `poll`.
 */
export async function createNativePoll(
  channel: PollSendChannel,
  options: NativePollOptions,
): Promise<{ id: string } | null> {
  try {
    const question = sanitizeOutgoingText(
      typeof options?.question === 'string' ? options.question : '',
    );
    if (question.length < 1 || question.length > POLL_QUESTION_MAX) return null;

    const answers = Array.isArray(options?.answers)
      ? options.answers
          .map((answer) => sanitizeOutgoingText(String(answer ?? '')))
          .filter(Boolean)
      : [];
    if (answers.length < POLL_MIN_ANSWERS || answers.length > POLL_MAX_ANSWERS) return null;
    if (answers.some((answer) => answer.length < 1 || answer.length > POLL_ANSWER_MAX)) return null;

    if (!channel || typeof channel.send !== 'function') return null;

    const payload: MessageCreateOptions = {
      poll: {
        question: { text: question },
        answers: answers.map((text) => ({ text })),
        duration: clampInteger(options.durationHours, 1, POLL_MAX_HOURS, POLL_DEFAULT_HOURS),
        allowMultiselect: false,
      },
    };
    const sent = await channel.send(payload);
    return sent ?? null;
  } catch {
    // Version antigua de discord.js, rate limit o falta de permisos: se degrada.
    return null;
  }
}

/** Fija un mensaje. No lanza si falta el permiso o el mensaje ya no existe. */
export async function pinMessage(message: Message): Promise<ActionResult> {
  try {
    await message.pin();
    return { ok: true, id: message.id };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

/** Quita el pin de un mensaje. */
export async function unpinMessage(message: Message): Promise<ActionResult> {
  try {
    await message.unpin();
    return { ok: true, id: message.id };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

/** Reenvia un mensaje a otro canal por ID. */
export async function forwardMessage(message: Message, targetChannelId: string): Promise<ActionResult> {
  const target = typeof targetChannelId === 'string' ? targetChannelId.trim() : '';
  if (!target) return { ok: false, error: 'canal destino invalido' };
  try {
    const forwarded = await message.forward(target);
    return { ok: true, ...(forwarded?.id ? { id: forwarded.id } : {}) };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

export interface CreateInviteOptions {
  maxAge?: number;
  maxUses?: number;
}

export interface InviteActionResult extends ActionResult {
  code?: string;
  url?: string;
}

export interface InviteChannel {
  createInvite(options?: InviteCreateOptions): Promise<{ code?: string; url?: string }>;
}

const INVITE_MAX_AGE = 604_800; // 7 dias, limite de Discord
const INVITE_MAX_USES = 100;

/**
 * Crea una invitacion con caducidad y usos acotados. Los valores fuera de
 * rango se recortan para no enviar una peticion que Discord vaya a rechazar.
 */
export async function createInvite(
  channel: InviteChannel,
  options: CreateInviteOptions = {},
): Promise<InviteActionResult> {
  try {
    if (!channel || typeof channel.createInvite !== 'function') {
      return { ok: false, error: 'el canal no permite invitaciones' };
    }
    const invite = await channel.createInvite({
      maxAge: clampInteger(options.maxAge, 0, INVITE_MAX_AGE, 3_600),
      maxUses: clampInteger(options.maxUses, 0, INVITE_MAX_USES, 0),
    });
    return {
      ok: true,
      ...(invite?.code ? { code: invite.code } : {}),
      ...(invite?.url ? { url: invite.url } : {}),
    };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

export interface GuildEmojiCatalogEntry {
  id: string;
  name: string;
  animated: boolean;
  mention: string;
}

export type GuildStickerCatalogEntry = GuildEmojiCatalogEntry;

interface EmojiLike {
  id?: unknown;
  name?: unknown;
  animated?: unknown;
  available?: unknown;
}

interface StickerLike extends EmojiLike {
  format?: unknown;
}

function cacheValues<T>(cache: unknown): T[] {
  if (!cache) return [];
  try {
    const values = (cache as { values?: () => Iterable<T> }).values;
    if (typeof values === 'function') return [...values.call(cache)];
    const iterable = cache as Iterable<T>;
    if (typeof iterable[Symbol.iterator] === 'function') return [...iterable];
  } catch {
    // Cache parcial o destruida: se trata como vacia.
  }
  return [];
}

/**
 * Catalogo de emojis personalizados del guild. Solo copia lo que ya esta en la
 * cache; no consulta la API ni inventa emojis que el bot no haya visto.
 */
export function collectGuildEmojiCatalog(message: Message): GuildEmojiCatalogEntry[] {
  try {
    const cache = message.guild?.emojis?.cache;
    const catalog: GuildEmojiCatalogEntry[] = [];
    const seen = new Set<string>();
    for (const emoji of cacheValues<EmojiLike>(cache)) {
      if (!emoji || emoji.available === false) continue;
      const id = typeof emoji.id === 'string' ? emoji.id : '';
      const name = typeof emoji.name === 'string' ? emoji.name : '';
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      const animated = emoji.animated === true;
      catalog.push({
        id,
        name,
        animated,
        mention: `<${animated ? 'a' : ''}:${name}:${id}>`,
      });
    }
    return catalog;
  } catch {
    return [];
  }
}

/**
 * Catalogo de stickers del guild desde la cache. Discord no tiene una mencion
 * de sticker; se expone el nombre como referencia y `animated` segun el formato.
 */
export function collectGuildStickers(message: Message): GuildStickerCatalogEntry[] {
  try {
    const cache = message.guild?.stickers?.cache;
    const catalog: GuildStickerCatalogEntry[] = [];
    const seen = new Set<string>();
    for (const sticker of cacheValues<StickerLike>(cache)) {
      if (!sticker || sticker.available === false) continue;
      const id = typeof sticker.id === 'string' ? sticker.id : '';
      const name = typeof sticker.name === 'string' ? sticker.name : '';
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      const animated =
        sticker.animated === true ||
        sticker.format === StickerFormatType.APNG ||
        sticker.format === StickerFormatType.Lottie ||
        sticker.format === StickerFormatType.GIF;
      catalog.push({ id, name, animated, mention: name });
    }
    return catalog;
  } catch {
    return [];
  }
}

export interface SoloMediaOptions {
  stickerId?: string;
  gifUrl?: string;
  memeUrl?: string;
  allowedMentions?: MessageMentionOptions;
}

/**
 * Envia una respuesta sin texto: solo sticker o una imagen (GIF/meme). Reutiliza
 * las mismas validaciones de `media.ts` y nunca lanza por un fallo de envio.
 */
export async function sendSoloMedia(
  message: Message,
  options: SoloMediaOptions = {},
): Promise<ActionResult> {
  try {
    const stickerId =
      typeof options.stickerId === 'string' && /^\d{15,25}$/.test(options.stickerId)
        ? options.stickerId
        : undefined;
    const mediaUrl = isSafeMediaUrl(options.memeUrl)
      ? options.memeUrl
      : isSafeMediaUrl(options.gifUrl)
        ? options.gifUrl
        : undefined;

    if (!stickerId && !mediaUrl) {
      return { ok: false, error: 'sin multimedia valida' };
    }

    const payload: MessageReplyOptions = {
      allowedMentions: options.allowedMentions ?? { parse: [], repliedUser: false },
    };
    if (stickerId) payload.stickers = [stickerId];
    else if (mediaUrl) payload.embeds = [{ color: 0x5865f2, image: { url: mediaUrl } }];

    const sent = await message.reply(payload);
    return { ok: true, ...(sent?.id ? { id: sent.id } : {}) };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

/** Edita un mensaje propio sin permitir menciones accidentales. */
export async function safeEditMessage(message: Message, content: string): Promise<ActionResult> {
  const clean = sanitizeOutgoingText(content);
  if (!clean) return { ok: false, error: 'contenido vacio' };
  try {
    await message.edit({ content: clean, allowedMentions: { parse: [] } });
    return { ok: true, id: message.id };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

/** Borra un mensaje propio tolerando que ya no exista. */
export async function safeDeleteMessage(message: Message): Promise<ActionResult> {
  try {
    await message.delete();
    return { ok: true, id: message.id };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message.trim() || 'error desconocido').slice(0, 300);
}
