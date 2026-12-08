/**
 * Capa de percepcion pura.
 *
 * Este modulo no habla con Discord, no hace red y no toca la base de datos:
 * recibe datos ya obtenidos y devuelve estructuras listas para el prompt, el
 * planificador o los handlers sociales. Todo lo que depende del reloj entra
 * por parametro para poder probarlo de forma determinista.
 */

// ---------------------------------------------------------------------------
// Mensajes de catch-up
// ---------------------------------------------------------------------------

export type CatchUpRole = 'user' | 'assistant' | 'system' | (string & {});

export interface CatchUpMessage {
  id: string;
  channelId?: string;
  guildId?: string;
  /** Id del autor en la forma normalizada. */
  authorId?: string;
  /** Alias usado por `MessageRecord` de la memoria. */
  userId?: string;
  authorName?: string;
  authorIsBot?: boolean;
  /** Forma Discord-like opcional; se usa si faltan los campos anteriores. */
  author?: {
    id?: string;
    username?: string;
    globalName?: string;
    displayName?: string;
    bot?: boolean;
  } | null;
  role?: CatchUpRole;
  system?: boolean;
  content: string;
  createdAt: number;
}

export interface SelectCatchUpOptions {
  /** Solo se incluyen mensajes con `createdAt >= since`. */
  since: number;
  /** Se conservan los mas recientes; 0 devuelve una lista vacia. */
  maxMessages: number;
  /** Instante de referencia para descartar mensajes futuros. */
  now?: number;
}

function isHumanCatchUpMessage(message: CatchUpMessage): boolean {
  if (message.authorIsBot || message.author?.bot) return false;
  if (message.system) return false;
  if (message.role === 'assistant' || message.role === 'system' || message.role === 'bot') {
    return false;
  }
  return true;
}

function sortByCreatedAt<T extends { createdAt: number; id: string }>(messages: readonly T[]): T[] {
  return [...messages].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Filtra mensajes de bots/sistema, descarta los anteriores a `since` y los
 * futuros, ordena cronologicamente y conserva como maximo `maxMessages`
 * (los mas recientes).
 */
export function selectCatchUpMessages(
  messages: readonly CatchUpMessage[],
  options: SelectCatchUpOptions,
): CatchUpMessage[] {
  const maxMessages = Number.isFinite(options.maxMessages)
    ? Math.max(0, Math.floor(options.maxMessages))
    : 0;
  if (maxMessages === 0) return [];

  const since = Number.isFinite(options.since) ? options.since : Number.NEGATIVE_INFINITY;
  const now = options.now === undefined ? Number.POSITIVE_INFINITY : options.now;
  if (Number.isNaN(now)) return [];

  const filtered = messages.filter((message) => {
    if (!isHumanCatchUpMessage(message)) return false;
    if (!Number.isFinite(message.createdAt)) return false;
    return message.createdAt >= since && message.createdAt <= now;
  });

  return sortByCreatedAt(filtered).slice(-maxMessages);
}

// ---------------------------------------------------------------------------
// Resumen determinista
// ---------------------------------------------------------------------------

export interface SummarizeCatchUpOptions {
  /** Limite duro del texto devuelto. Por defecto 600 caracteres. */
  maxChars?: number;
}

const STOPWORDS = new Set([
  'para',
  'pero',
  'porque',
  'como',
  'cuando',
  'donde',
  'desde',
  'hasta',
  'entre',
  'sobre',
  'tambien',
  'tampoco',
  'entonces',
  'aunque',
  'mientras',
  'quien',
  'quienes',
  'alguien',
  'nadie',
  'alguno',
  'alguna',
  'algunos',
  'algunas',
  'mucho',
  'mucha',
  'muchos',
  'muchas',
  'poco',
  'poca',
  'todos',
  'todas',
  'todo',
  'toda',
  'esto',
  'esta',
  'este',
  'estos',
  'estas',
  'eso',
  'esa',
  'ese',
  'esos',
  'esas',
  'aquel',
  'aquella',
  'ellos',
  'ellas',
  'nosotros',
  'ustedes',
  'vosotros',
  'tiene',
  'tienen',
  'tenia',
  'tener',
  'hacer',
  'hace',
  'hacen',
  'hacia',
  'puede',
  'pueden',
  'podria',
  'podrias',
  'sabes',
  'sabe',
  'saben',
  'quiero',
  'quieres',
  'quiere',
  'queremos',
  'vamos',
  'viene',
  'vienes',
  'estoy',
  'estas',
  'esta',
  'estamos',
  'estan',
  'estaba',
  'estaban',
  'sera',
  'seria',
  'serian',
  'fue',
  'fueron',
  'sido',
  'sino',
  'solo',
  'sola',
  'solas',
  'solos',
  'muy',
  'mas',
  'menos',
  'otra',
  'otro',
  'otras',
  'otros',
  'aqui',
  'alli',
  'alla',
  'ahora',
  'luego',
  'despues',
  'antes',
  'siempre',
  'nunca',
  'jamas',
  'hola',
  'buenas',
  'buenos',
  'buen',
  'buena',
  'dias',
  'tardes',
  'noches',
  'gracias',
  'grax',
  'saludos',
  'oye',
  'mira',
  'pues',
  'bueno',
  'claro',
  'vale',
  'ok',
  'okay',
  'jaja',
  'jajaja',
  'jeje',
  'lol',
  'xd',
  'que',
  'con',
  'los',
  'las',
  'del',
  'una',
  'unos',
  'unas',
  'por',
  'sus',
  'les',
  'nos',
  'mis',
  'tus',
  'the',
  'and',
  'you',
  'this',
  'that',
  'with',
  'have',
  'from',
]);

function cleanInline(value: unknown, maxChars = 500): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Heuristica determinista para detectar preguntas, con o sin signos. No
 * pretende sustituir a la IA: solo evita que el catch-up ignore preguntas
 * evidentes.
 */
export function looksLikeQuestion(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  if (/[?¿]/.test(text)) return true;
  return /^(?:que|qué|quien|quién|cuando|cuándo|donde|dónde|como|cómo|por que|por qué|cual|cuál|cuanto|cuánto|puedes|podrias|podrías|sabes|alguien)\b/i.test(
    text,
  );
}

function extractTopics(messages: readonly CatchUpMessage[], limit = 5): string[] {
  const counts = new Map<string, number>();
  const firstSeen = new Map<string, number>();

  for (const message of messages) {
    const text = message.content
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/<[@#!&:][^>]*>/g, ' ')
      .replace(/@\S+/g, ' ');
    const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]{2,}/gu) ?? [];
    for (const word of words) {
      if (word.length < 4 || STOPWORDS.has(word)) continue;
      counts.set(word, (counts.get(word) ?? 0) + 1);
      if (!firstSeen.has(word)) firstSeen.set(word, firstSeen.size);
    }
  }

  return [...counts.entries()]
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return (firstSeen.get(a[0]) ?? 0) - (firstSeen.get(b[0]) ?? 0);
    })
    .slice(0, limit)
    .map(([word]) => word);
}

function messageAuthorId(message: CatchUpMessage): string | undefined {
  return (
    cleanInline(message.authorId, 80) ??
    cleanInline(message.userId, 80) ??
    cleanInline(message.author?.id, 80)
  );
}

function messageAuthorName(message: CatchUpMessage): string | undefined {
  return (
    cleanInline(message.authorName, 40) ??
    cleanInline(message.author?.displayName, 40) ??
    cleanInline(message.author?.globalName, 40) ??
    cleanInline(message.author?.username, 40)
  );
}

function authorLabel(message: CatchUpMessage): string {
  return messageAuthorName(message) ?? messageAuthorId(message) ?? 'alguien';
}

function truncateText(value: string, maxChars: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function buildLimitedLines(lines: readonly string[], maxChars: number): string {
  const kept: string[] = [];
  let total = 0;

  for (const line of lines) {
    const separator = kept.length === 0 ? 0 : 1;
    const remaining = maxChars - total - separator;
    if (remaining <= 0) break;

    if (line.length <= remaining) {
      kept.push(line);
      total += separator + line.length;
      continue;
    }

    const cut = line.slice(0, Math.max(0, remaining - 1)).trimEnd();
    if (cut) {
      kept.push(`${cut}…`);
      total += separator + cut.length + 1;
    }
    break;
  }

  return kept.join('\n');
}

/**
 * Resume los mensajes atrasados sin IA: participantes, temas recurrentes,
 * preguntas pendientes y un par de mensajes finales. El resultado nunca supera
 * `maxChars`.
 */
export function summarizeCatchUp(
  messages: readonly CatchUpMessage[],
  options: SummarizeCatchUpOptions = {},
): string {
  const maxChars = Number.isFinite(options.maxChars)
    ? Math.max(0, Math.floor(options.maxChars as number))
    : 600;
  if (maxChars === 0) return '';

  const human = sortByCreatedAt(messages.filter(isHumanCatchUpMessage));
  if (human.length === 0) return '';

  const lines: string[] = [`Resumen de lo que pasó (${human.length} mensajes atrasados):`];

  const participants = new Map<string, { label: string; count: number; first: number }>();
  for (const message of human) {
    const key = messageAuthorId(message) ?? messageAuthorName(message) ?? 'anonimo';
    const existing = participants.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      participants.set(key, {
        label: authorLabel(message),
        count: 1,
        first: participants.size,
      });
    }
  }
  const participantText = [...participants.values()]
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.first - b.first))
    .slice(0, 8)
    .map((participant) => `${participant.label} (${participant.count})`)
    .join(', ');
  if (participantText) lines.push(`Participantes: ${participantText}.`);

  const topics = extractTopics(human);
  if (topics.length > 0) lines.push(`Temas: ${topics.join(', ')}.`);

  const questions = human.filter((message) => looksLikeQuestion(message.content)).slice(-3);
  if (questions.length > 0) {
    lines.push('Preguntas pendientes:');
    for (const question of questions) {
      lines.push(`- ${authorLabel(question)}: "${truncateText(question.content, 160)}"`);
    }
  }

  const recent = human.slice(-3);
  if (recent.length > 0) {
    lines.push('Últimos mensajes:');
    for (const message of recent) {
      lines.push(`- ${authorLabel(message)}: "${truncateText(message.content, 160)}"`);
    }
  }

  return buildLimitedLines(lines, maxChars);
}

// ---------------------------------------------------------------------------
// Descripcion de la situacion
// ---------------------------------------------------------------------------

export interface SituationChannel {
  name?: string;
  topic?: string | null;
}

export interface SituationGuild {
  name?: string;
  description?: string | null;
  memberCount?: number;
}

export interface SituationRole {
  id?: string;
  name?: string;
}

export interface SituationAuthor {
  displayName?: string;
  username?: string;
  roles?: ReadonlyArray<string | SituationRole>;
  joinedAt?: number | Date | null;
}

export interface SituationBot {
  displayName?: string;
  permissions?: readonly string[];
}

export interface SituationAttention {
  state: string;
  reason?: string;
  since?: number | Date | null;
}

export interface DescribeSituationInput {
  now?: number | Date;
  timezone?: string;
  channel?: SituationChannel;
  guild?: SituationGuild;
  author?: SituationAuthor;
  bot?: SituationBot;
  attention?: SituationAttention;
  /** Locale para la fecha. Por defecto `es-ES`. */
  locale?: string;
}

const ATTENTION_LABELS: Record<string, string> = {
  active: 'activa',
  idle: 'inactiva',
  away: 'ausente',
  listening: 'escuchando',
  focused: 'concentrada',
  reading: 'leyendo',
  backreading: 'leyendo lo atrasado',
  sleeping: 'descansando',
  dnd: 'ocupada',
  offline: 'desconectada',
};

function toMillis(value: number | Date | null | undefined): number | undefined {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
}

function resolveTimezone(timezone?: string): string {
  const candidate = timezone?.trim() || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(0);
    return candidate;
  } catch {
    return 'UTC';
  }
}

function formatMoment(now: number, timezone: string, locale: string): string | undefined {
  const date = new Date(now);
  if (Number.isNaN(date.getTime())) return undefined;

  const options: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: timezone,
  };

  for (const candidate of [locale, 'es-ES', 'en-US']) {
    try {
      return new Intl.DateTimeFormat(candidate, options).format(date);
    } catch {
      continue;
    }
  }
  return undefined;
}

function formatDuration(ms: number): string | undefined {
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  if (ms < 60_000) return 'menos de un minuto';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `${days} días`;
  const months = Math.floor(days / 30);
  if (months < 24) return `${months} meses`;
  return `${Math.floor(months / 12)} años`;
}

function uniqueRoleNames(roles: readonly (string | SituationRole)[] | undefined): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const role of roles ?? []) {
    const raw = typeof role === 'string' ? role : (role.name ?? role.id);
    const name = cleanInline(raw, 60);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
    if (names.length >= 10) break;
  }
  return names;
}

function attentionLabel(state: string): string {
  const key = state.trim().toLowerCase();
  return ATTENTION_LABELS[key] ?? state.trim();
}

/**
 * Construye un bloque de contexto con lo que se sabe de la situacion actual.
 * Los campos ausentes se omiten: nunca rellena huecos con datos inventados.
 */
export function describeSituation(input: DescribeSituationInput = {}): string {
  const now = toMillis(input.now) ?? Date.now();
  const timezone = resolveTimezone(input.timezone);
  const lines: string[] = ['Contexto de situación:'];

  const moment = formatMoment(now, timezone, input.locale?.trim() || 'es-ES');
  if (moment) lines.push(`- Momento: ${moment} (${timezone})`);

  const channelName = cleanInline(input.channel?.name, 80);
  const channelTopic = cleanInline(input.channel?.topic, 300);
  if (channelName) lines.push(`- Canal: #${channelName.replace(/^#/, '')}`);
  if (channelTopic) lines.push(`- Tema del canal: "${channelTopic}"`);

  const guildName = cleanInline(input.guild?.name, 120);
  const guildDescription = cleanInline(input.guild?.description, 500);
  if (guildName) lines.push(`- Servidor: ${guildName}`);
  if (guildDescription) lines.push(`- Descripción del servidor: "${guildDescription}"`);

  const authorName =
    cleanInline(input.author?.displayName, 80) ?? cleanInline(input.author?.username, 80);
  if (authorName) lines.push(`- Autor: ${authorName}`);

  const roles = uniqueRoleNames(input.author?.roles);
  if (roles.length > 0) lines.push(`- Roles del autor: ${roles.join(', ')}`);

  const joinedAt = toMillis(input.author?.joinedAt);
  if (joinedAt !== undefined) {
    const age = now >= joinedAt ? formatDuration(now - joinedAt) : undefined;
    if (age) lines.push(`- Antigüedad en el servidor: ${age}`);
  }

  const permissions = (input.bot?.permissions ?? [])
    .map((permission) => cleanInline(permission, 60))
    .filter((permission): permission is string => Boolean(permission))
    .slice(0, 15);
  if (permissions.length > 0) lines.push(`- Permisos del bot: ${permissions.join(', ')}`);

  const attentionState = cleanInline(input.attention?.state, 60);
  if (attentionState) {
    const parts = [attentionLabel(attentionState)];
    const since = toMillis(input.attention?.since);
    if (since !== undefined && now >= since) {
      const age = formatDuration(now - since);
      if (age) parts.push(`desde hace ${age}`);
    }
    const reason = cleanInline(input.attention?.reason, 160);
    let line = `- Atención: ${parts[0]}`;
    if (parts.length > 1) line += ` (${parts.slice(1).join(' ')})`;
    if (reason) line += ` — ${reason}`;
    lines.push(line);
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Ediciones
// ---------------------------------------------------------------------------

const MENTION_PATTERN = /<@[!&]?\d+>|@everyone\b|@here\b|(?<![\w@])@[\p{L}\p{N}_.-]{2,}/giu;

export interface EditClassificationOptions {
  botId?: string;
  botNames?: readonly string[];
}

export interface EditClassification {
  changed: boolean;
  addsQuestion: boolean;
  removesQuestion: boolean;
  addsMention: boolean;
  removesMention: boolean;
  /** El contenido nuevo menciona al bot (por id o por nombre). */
  mentionsBot: boolean;
  addedMentions: string[];
  removedMentions: string[];
}

function extractMentions(content: string): string[] {
  const mentions: string[] = [];
  const seen = new Set<string>();
  for (const match of content.matchAll(MENTION_PATTERN)) {
    const value = match[0];
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    mentions.push(value);
  }
  return mentions;
}

function textMentionsName(content: string, name: string): boolean {
  const target = name.trim().toLowerCase();
  if (target.length < 2) return false;
  const text = content.toLowerCase();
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

function mentionsBot(content: string, options: EditClassificationOptions): boolean {
  if (options.botId) {
    if (content.includes(`<@${options.botId}>`) || content.includes(`<@!${options.botId}>`)) {
      return true;
    }
  }
  for (const name of options.botNames ?? []) {
    if (textMentionsName(content, name)) return true;
  }
  return false;
}

/**
 * Compara dos versiones del contenido y senala si la edicion anade pregunta o
 * mencion. Es una heuristica local, sin IA.
 */
export function classifyEdit(
  oldContent: string,
  newContent: string,
  options: EditClassificationOptions = {},
): EditClassification {
  const oldMentions = extractMentions(oldContent);
  const newMentions = extractMentions(newContent);
  const oldKeys = new Set(oldMentions.map((mention) => mention.toLowerCase()));
  const newKeys = new Set(newMentions.map((mention) => mention.toLowerCase()));

  return {
    changed: oldContent !== newContent,
    addsQuestion: looksLikeQuestion(newContent) && !looksLikeQuestion(oldContent),
    removesQuestion: looksLikeQuestion(oldContent) && !looksLikeQuestion(newContent),
    addsMention: newMentions.some((mention) => !oldKeys.has(mention.toLowerCase())),
    removesMention: oldMentions.some((mention) => !newKeys.has(mention.toLowerCase())),
    mentionsBot: mentionsBot(newContent, options),
    addedMentions: newMentions.filter((mention) => !oldKeys.has(mention.toLowerCase())),
    removedMentions: oldMentions.filter((mention) => !newKeys.has(mention.toLowerCase())),
  };
}

function shortenForPrompt(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Formatea una edicion para inyectarla en el contexto del modelo.
 */
export function formatMessageEdit(
  oldContent: string,
  newContent: string,
  options: EditClassificationOptions = {},
): string {
  if (oldContent === newContent) return 'El mensaje no cambió.';

  const classification = classifyEdit(oldContent, newContent, options);
  const lines = [
    'Mensaje editado:',
    `Antes: ${JSON.stringify(shortenForPrompt(oldContent, 800))}`,
    `Ahora: ${JSON.stringify(shortenForPrompt(newContent, 800))}`,
  ];

  if (classification.addsQuestion) lines.push('La edición añade una pregunta.');
  if (classification.removesQuestion) lines.push('La edición elimina una pregunta.');
  if (classification.addsMention) {
    lines.push(`La edición añade una mención: ${classification.addedMentions.slice(0, 5).join(', ')}.`);
  }
  if (classification.removesMention) {
    lines.push(
      `La edición elimina una mención: ${classification.removedMentions.slice(0, 5).join(', ')}.`,
    );
  }
  if (classification.mentionsBot) lines.push('El mensaje editado menciona al bot.');

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Planificador de catch-up
// ---------------------------------------------------------------------------

export type CatchUpActionType = 'react' | 'reply' | 'silent';

export interface CatchUpAction {
  action: CatchUpActionType;
  messageId?: string;
  authorId?: string;
  authorName?: string;
  emoji?: string;
  reason: string;
}

export interface PlanCatchUpOptions {
  maxActions?: number;
  relationshipWarmth?: number;
}

interface SocialCue {
  emoji: string;
  label: string;
}

function detectSocialCue(content: string): SocialCue | undefined {
  const text = content.toLowerCase();
  if (/\b(gracias|grax|agradezco|agradecida|agradecido)\b/.test(text)) {
    return { emoji: '🙌', label: 'agradecimiento' };
  }
  if (
    /\b(felicidades|enhorabuena|feliz cumple|cumpleaños|aniversario|logro|ganamos|celebrar)\b/.test(
      text,
    )
  ) {
    return { emoji: '🎉', label: 'celebración' };
  }
  if (/\b(hola|buenas|buenos días|buenas tardes|buenas noches|hey|qué tal|qué pasa)\b/.test(text)) {
    return { emoji: '👋', label: 'saludo' };
  }
  if (/\b(ja+j+a+|jeje+|lol|xd|qué gracioso|qué risa)\b/.test(text)) {
    return { emoji: '😄', label: 'humor' };
  }
  if (/\b(te quiero|abrazo|beso|quiero mucho|te extraño|te extrañe)\b/.test(text)) {
    return { emoji: '❤️', label: 'cariño' };
  }
  return undefined;
}

/**
 * Propone un plan acotado para lo que paso mientras el bot no estaba. No usa
 * IA ni azar: solo preguntas evidentes, señales sociales y calidez.
 */
export function planCatchUpActions(
  messages: readonly CatchUpMessage[],
  options: PlanCatchUpOptions = {},
): CatchUpAction[] {
  const maxActions = Number.isFinite(options.maxActions)
    ? Math.max(0, Math.floor(options.maxActions as number))
    : 3;
  if (maxActions === 0) return [];

  const warmth = Number.isFinite(options.relationshipWarmth)
    ? Math.min(1, Math.max(0, options.relationshipWarmth as number))
    : 0.5;

  const human = sortByCreatedAt(messages.filter(isHumanCatchUpMessage));
  if (human.length === 0) return [];

  const actions: CatchUpAction[] = [];
  const reactedAuthors = new Set<string>();
  let repliedMessageId: string | undefined;

  for (let index = human.length - 1; index >= 0; index -= 1) {
    const message = human[index];
    if (!message || !looksLikeQuestion(message.content)) continue;

    actions.push({
      action: 'reply',
      messageId: message.id,
      authorId: messageAuthorId(message),
      authorName: messageAuthorName(message),
      reason: `pregunta pendiente de ${authorLabel(message)}`,
    });
    repliedMessageId = message.id;
    break;
  }

  for (let index = human.length - 1; index >= 0 && actions.length < maxActions; index -= 1) {
    const message = human[index];
    if (!message) continue;
    if (message.id === repliedMessageId) continue;

    if (warmth < 0.6) continue;
    const cue = detectSocialCue(message.content);
    if (!cue) continue;

    const authorId = messageAuthorId(message);
    const authorKey = authorId ?? message.id;
    if (reactedAuthors.has(authorKey)) continue;

    reactedAuthors.add(authorKey);
    actions.push({
      action: 'react',
      messageId: message.id,
      authorId,
      authorName: messageAuthorName(message),
      emoji: cue.emoji,
      reason: `${cue.label} de ${authorLabel(message)} que invita a reaccionar`,
    });
  }

  if (actions.length === 0) {
    actions.push({
      action: 'silent',
      reason:
        warmth < 0.35
          ? `poca familiaridad (${warmth.toFixed(2)}); mejor leer sin intervenir`
          : 'sin preguntas ni señales sociales que pidan intervención',
    });
  }

  return actions.slice(0, maxActions);
}

/** Envoltorio con opciones fijas, comodo para inyectar en un servicio. */
export class CatchUpPlanner {
  constructor(private readonly options: PlanCatchUpOptions = {}) {}

  plan(messages: readonly CatchUpMessage[]): CatchUpAction[] {
    return planCatchUpActions(messages, this.options);
  }
}

// ---------------------------------------------------------------------------
// TypingTracker
// ---------------------------------------------------------------------------

/**
 * Estado efimero de "esta escribiendo" en memoria. Usa marcas de tiempo
 * inyectadas y TTL para que las pruebas no dependan de timers reales.
 */
export class TypingTracker {
  private readonly byUser = new Map<string, Map<string, number>>();

  note(userId: string, channelId: string, now = Date.now()): void {
    if (!userId || !channelId || !Number.isFinite(now)) return;
    let channels = this.byUser.get(userId);
    if (!channels) {
      channels = new Map();
      this.byUser.set(userId, channels);
    }
    channels.set(channelId, now);
    // Poda barata: un bot 24/7 no puede acumular un userId por cada persona
    // que alguna vez empezó a escribir.
    if (this.byUser.size > 2_000) this.prune(now - 10 * 60_000);
  }

  private prune(cutoff: number): void {
    for (const [userId, channels] of this.byUser) {
      for (const [channelId, at] of channels) {
        if (at < cutoff) channels.delete(channelId);
      }
      if (channels.size === 0) this.byUser.delete(userId);
    }
  }

  isTyping(userId: string, channelId: string, now = Date.now(), ttlMs = 8_000): boolean {
    if (!userId || !channelId || !Number.isFinite(now) || !Number.isFinite(ttlMs)) return false;
    if (ttlMs <= 0) return false;
    const channels = this.byUser.get(userId);
    const notedAt = channels?.get(channelId);
    if (notedAt === undefined) return false;
    const elapsed = now - notedAt;
    if (elapsed >= 0 && elapsed < ttlMs) return true;
    if (channels) {
      channels.delete(channelId);
      if (channels.size === 0) this.byUser.delete(userId);
    }
    return false;
  }

  /** true si cualquier persona (salvo `exceptUserId`) está escribiendo en el canal. */
  isAnyoneTyping(
    channelId: string,
    exceptUserId?: string,
    now = Date.now(),
    ttlMs = 8_000,
  ): boolean {
    if (!channelId || !Number.isFinite(now) || !Number.isFinite(ttlMs) || ttlMs <= 0) return false;
    for (const [userId, channels] of this.byUser) {
      if (exceptUserId && userId === exceptUserId) continue;
      const notedAt = channels.get(channelId);
      if (notedAt === undefined) continue;
      const elapsed = now - notedAt;
      if (elapsed >= 0 && elapsed < ttlMs) return true;
      channels.delete(channelId);
      if (channels.size === 0) this.byUser.delete(userId);
    }
    return false;
  }

  /**
   * Sin argumentos limpia todo. Con `userId` limpia todos sus canales; con
   * canal limpia ese canal en todos los usuarios; con ambos, una sola entrada.
   */
  clear(userId?: string, channelId?: string): void {
    if (userId !== undefined && channelId !== undefined) {
      const channels = this.byUser.get(userId);
      channels?.delete(channelId);
      if (channels && channels.size === 0) this.byUser.delete(userId);
      return;
    }

    if (userId !== undefined) {
      this.byUser.delete(userId);
      return;
    }

    if (channelId !== undefined) {
      for (const [id, channels] of this.byUser) {
        channels.delete(channelId);
        if (channels.size === 0) this.byUser.delete(id);
      }
      return;
    }

    this.byUser.clear();
  }
}
