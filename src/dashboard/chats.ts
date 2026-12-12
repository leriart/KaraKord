import type { Db } from '../memory/db.js';
import type { MessageRecord } from '../memory/store.js';

/**
 * Apoyo del panel para la pestaña Chats y «Lo que hizo Neisa»: resuelve
 * menciones, adjunta el mensaje citado, cruza `messages` con `audit_log` para
 * saber si un envío salió, y arma la actividad del bot. Solo lectura.
 */

const MENTION_USER = /<@!?(\d{5,25})>/g;
const MENTION_ROLE = /<@&(\d{5,25})>/g;
const MENTION_CHANNEL = /<#(\d{5,25})>/g;

function unique<T>(items: Iterable<T>): T[] {
  return [...new Set(items)];
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

/** Nombres de personas por id (usuarios vistos por el bot). */
function userNames(db: Db, ids: string[]): Map<string, string> {
  const names = new Map<string, string>();
  const list = unique(ids).slice(0, 500);
  if (list.length === 0) return names;
  const rows = db
    .prepare(`SELECT id, display_name, username FROM users WHERE id IN (${placeholders(list.length)})`)
    .all(...list) as Array<{ id: string; display_name: string | null; username: string }>;
  for (const row of rows) names.set(row.id, row.display_name || row.username);
  return names;
}

function channelNames(db: Db, ids: string[]): Map<string, string> {
  const names = new Map<string, string>();
  const list = unique(ids).slice(0, 500);
  if (list.length === 0) return names;
  const rows = db
    .prepare(`SELECT id, name FROM channels WHERE id IN (${placeholders(list.length)})`)
    .all(...list) as Array<{ id: string; name: string | null }>;
  for (const row of rows) if (row.name) names.set(row.id, row.name);
  return names;
}

interface MentionLookups {
  users: Map<string, string>;
  channels: Map<string, string>;
}

function mentionLookups(db: Db, texts: string[]): MentionLookups {
  const userIds: string[] = [];
  const channelIds: string[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(MENTION_USER)) userIds.push(match[1] as string);
    for (const match of text.matchAll(MENTION_CHANNEL)) channelIds.push(match[1] as string);
  }
  return { users: userNames(db, userIds), channels: channelNames(db, channelIds) };
}

/** Sustituye `<@id>`, `<@&id>` y `<#id>` por nombres legibles. */
export function replaceMentions(text: string, lookups: MentionLookups): string {
  return text
    .replace(MENTION_USER, (_all, id: string) => `@${lookups.users.get(id) ?? 'usuario'}`)
    .replace(MENTION_ROLE, () => '@rol')
    .replace(MENTION_CHANNEL, (_all, id: string) => `#${lookups.channels.get(id) ?? 'canal'}`);
}

export interface ChatDelivery {
  status: 'delivered';
  /** Herramienta que lo envió, si la auditoría lo registra por id de mensaje. */
  via?: string;
}

export interface ChatReplyRef {
  id: string;
  author?: string;
  preview: string;
  /** false si el mensaje citado ya no está guardado. */
  found: boolean;
}

type Described = { kind: string; body: string; label?: string };

export type ChatMessageView = MessageRecord &
  Described & {
    replyTo?: ChatReplyRef;
    delivery?: ChatDelivery;
  };

/**
 * Completa mensajes ya descritos con: menciones resueltas, mensaje citado y,
 * para los del bot, el estado de entrega (existe en `messages` = salió).
 */
export function enrichChatMessages(
  db: Db,
  messages: Array<MessageRecord & Described>,
): ChatMessageView[] {
  if (messages.length === 0) return [];
  const lookups = mentionLookups(
    db,
    messages.flatMap((message) => [message.body ?? '', message.content ?? '']),
  );

  const replyIds = unique(messages.map((message) => message.replyToId).filter((id): id is string => Boolean(id)));
  const quoted = new Map<string, { author_name: string | null; role: string; content: string }>();
  if (replyIds.length > 0) {
    const rows = db
      .prepare(
        `SELECT id, author_name, role, content FROM messages WHERE id IN (${placeholders(replyIds.length)})`,
      )
      .all(...replyIds) as Array<{ id: string; author_name: string | null; role: string; content: string }>;
    for (const row of rows) quoted.set(row.id, row);
  }

  const botIds = messages.filter((message) => message.role === 'assistant').map((message) => message.id);
  const via = new Map<string, string>();
  if (botIds.length > 0) {
    const rows = db
      .prepare(
        `SELECT target, action FROM audit_log WHERE target IN (${placeholders(botIds.length)}) AND action LIKE 'agent.%'`,
      )
      .all(...botIds) as Array<{ target: string; action: string }>;
    for (const row of rows) via.set(row.target, row.action.replace(/^agent\./, ''));
  }

  return messages.map((message) => {
    const body = replaceMentions(message.body ?? message.content ?? '', lookups);
    const view: ChatMessageView = { ...message, body };
    if (message.replyToId) {
      const original = quoted.get(message.replyToId);
      view.replyTo = original
        ? {
            id: message.replyToId,
            ...(original.author_name ? { author: original.author_name } : {}),
            preview: replaceMentions(original.content.replace(/\s+/g, ' '), lookups).slice(0, 160),
            found: true,
          }
        : { id: message.replyToId, preview: '', found: false };
    }
    if (message.role === 'assistant') {
      const tool = via.get(message.id);
      view.delivery = { status: 'delivered', ...(tool ? { via: tool } : {}) };
    }
    return view;
  });
}

export type DeliveryOutcome = 'failed' | 'blocked';

export interface ChatFailure {
  action: string;
  error: string;
  at: number;
  status: DeliveryOutcome;
}

const BLOCKED_HINT = /bloquead|l[ií]mite|desactivad|no permitid|sin permiso|consentimiento|no autorizad|pausa|solo un admin/i;

export function classifyFailure(error: string): DeliveryOutcome {
  return BLOCKED_HINT.test(error) ? 'blocked' : 'failed';
}

function parseDetail(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Envíos del bot a un chat que no salieron, con su estado (fallido o bloqueado). */
export function chatFailures(db: Db, channelId: string, since: number): ChatFailure[] {
  const rows = db
    .prepare(
      `SELECT action, detail, created_at FROM audit_log
        WHERE target = ? AND action LIKE 'agent.%' AND created_at >= ?
          AND detail LIKE '%"ok":false%'
        ORDER BY created_at DESC LIMIT 30`,
    )
    .all(channelId, since) as Array<{ action: string; detail: string | null; created_at: number }>;
  return rows.map((row) => {
    const error = String(parseDetail(row.detail).error ?? '');
    return {
      action: row.action.replace(/^agent\./, ''),
      error,
      at: row.created_at,
      status: classifyFailure(error),
    };
  });
}

// ------------------------------------------------------------ actividad

export type ActivityCategory = 'message' | 'dm' | 'drawing' | 'reaction' | 'voice' | 'profile' | 'other';
export type ActivityStatus = 'ok' | 'failed' | 'blocked';

export interface ActivityEntry {
  id: string;
  at: number;
  category: ActivityCategory;
  action: string;
  status: ActivityStatus;
  error?: string;
  target?: string;
  targetName?: string;
  detail?: string;
}

const ACTIVITY_PREFIXES = ['agent.', 'voice.', 'reaction.', 'message.', 'thread.', 'poll.', 'invite.', 'human.', 'self.'];
// `human.set_*` duplican lo que ya registra `self.*`.
const ACTIVITY_EXCLUDED = new Set(['voice.test', 'human.set_status', 'human.set_profile_image']);

export function categorize(action: string): ActivityCategory {
  if (action.startsWith('self.')) return 'profile';
  if (action === 'agent.send_dm' || action === 'voice.dm_response') return 'dm';
  if (action.startsWith('voice.')) return 'voice';
  if (action.startsWith('reaction.') || action === 'agent.react') return 'reaction';
  if (/draw|image|media/.test(action)) return 'drawing';
  if (action.startsWith('agent.send') || action === 'message.send_channel' || action.startsWith('thread.')) {
    return 'message';
  }
  return 'other';
}

export function activityStatus(detail: Record<string, unknown>): { status: ActivityStatus; error?: string } {
  if (detail.ok === false) {
    const error = String(detail.error ?? '');
    // Los bloqueos (antispam, límites) no son fallos del bot.
    if (detail.blocked === true) return { status: 'blocked', ...(error ? { error } : {}) };
    return { status: classifyFailure(error), ...(error ? { error } : {}) };
  }
  return { status: 'ok' };
}

/** Acciones del bot en orden cronológico inverso, con destino resuelto. */
export function botActivity(
  db: Db,
  options: { limit?: number; since?: number; category?: ActivityCategory } = {},
): ActivityEntry[] {
  const limit = Math.max(1, Math.min(500, options.limit ?? 150));
  const since = options.since ?? 0;
  const likes = ACTIVITY_PREFIXES.map(() => 'action LIKE ?').join(' OR ');
  const rows = db
    .prepare(
      `SELECT id, action, target, detail, created_at FROM audit_log
        WHERE (${likes}) AND created_at >= ? ORDER BY id DESC LIMIT ?`,
    )
    .all(...ACTIVITY_PREFIXES.map((prefix) => `${prefix}%`), since, limit * 2) as Array<{
    id: number;
    action: string;
    target: string | null;
    detail: string | null;
    created_at: number;
  }>;
  const filtered = rows.filter((row) => !ACTIVITY_EXCLUDED.has(row.action));
  const targets = unique(filtered.map((row) => row.target).filter((id): id is string => Boolean(id)));
  // Algunas acciones (p. ej. un MD enviado) guardan el id del mensaje: se
  // resuelve a su chat para poder abrirlo desde el panel.
  const viaMessage = new Map<string, string>();
  if (targets.length > 0) {
    const rows = db
      .prepare(`SELECT id, channel_id FROM messages WHERE id IN (${placeholders(targets.length)})`)
      .all(...targets) as Array<{ id: string; channel_id: string }>;
    for (const row of rows) viaMessage.set(row.id, row.channel_id);
  }
  const names = channelNames(db, [...targets, ...viaMessage.values()]);
  const entries: ActivityEntry[] = filtered.map((row) => {
    const detail = parseDetail(row.detail);
    const { status, error } = activityStatus(detail);
    const resolved = row.target ? (viaMessage.get(row.target) ?? row.target) : undefined;
    const note = typeof detail.reason === 'string' ? detail.reason : typeof detail.text === 'string' ? detail.text : '';
    return {
      id: `audit:${row.id}`,
      at: row.created_at,
      category: categorize(row.action),
      action: row.action.replace(/^agent\./, ''),
      status,
      ...(error ? { error } : {}),
      ...(resolved ? { target: resolved } : {}),
      ...(resolved && names.get(resolved) ? { targetName: names.get(resolved) } : {}),
      ...(note ? { detail: note.slice(0, 200) } : {}),
    };
  });
  const scoped = options.category ? entries.filter((entry) => entry.category === options.category) : entries;
  return scoped.slice(0, limit);
}

// ------------------------------------------------------------ exportación

export interface ChatExportMessage {
  at: string;
  author: string;
  role: string;
  text: string;
  surface?: string;
  replyTo?: string;
  attachments?: Array<{ kind: string; name?: string; url: string }>;
}

export function formatChatExportText(title: string, messages: ChatExportMessage[]): string {
  const lines = [`# ${title}`, `# ${messages.length} mensajes`, ''];
  for (const message of messages) {
    const flags = [message.surface && message.surface !== 'text' ? message.surface : '', message.replyTo ? `↩ ${message.replyTo}` : '']
      .filter(Boolean)
      .join(' ');
    lines.push(`[${message.at}] ${message.author}${flags ? ` (${flags})` : ''}: ${message.text}`);
    for (const file of message.attachments ?? []) {
      lines.push(`    [${file.kind}] ${file.name ? `${file.name} ` : ''}${file.url}`);
    }
  }
  return lines.join('\n') + '\n';
}
