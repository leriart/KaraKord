import type { MessageRecord, MemoryStore } from './store.js';

export interface PersonalContextOptions {
  /** Texto del turno actual; se usa para buscar recuerdos relevantes. */
  query?: string;
  /** Canal actual, para no repetir el historial que ya va en el prompt. */
  currentChannelId?: string;
  /** Presupuesto de caracteres para no inflar el prompt de voz. */
  maxChars?: number;
  /** Guilds donde la persona está presente y se permite mezclar contexto. */
  allowedGuildIds?: ReadonlySet<string>;
  /** Nombre visible del bot, para firmar sus mensajes en el historial. */
  botName?: string;
  /**
   * Incluir la conversación privada (MD) del autor. Por defecto `false`: en un
   * canal público el modelo no debe ver ni citar lo hablado en privado.
   */
  includeDms?: boolean;
  /**
   * Incluir mensajes del autor en otros servidores. Por defecto `false`: la
   * charla de otro guild no se mezcla con el canal actual.
   */
  includeOtherGuilds?: boolean;
  /**
   * Canales del mismo servidor desde los que se puede citar contenido en el
   * canal actual. El canal actual siempre cuenta como visible. Si no se pasa,
   * el comportamiento en servidor es el seguro: solo entra contenido del canal
   * actual (o sin canal de origen atribuible); en MD no se filtra.
   */
  visibleChannelIds?: ReadonlySet<string> | string[];
  now?: number;
}

function clean(value: string, max = 240): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function formatWhen(at: number): string {
  try {
    return new Intl.DateTimeFormat('es-MX', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(at));
  } catch {
    return new Date(at).toISOString().slice(0, 16).replace('T', ' ');
  }
}

function channelLabel(memory: MemoryStore, message: MessageRecord): string {
  if (message.isDm) return 'MD';
  const channel = memory.getChannel(message.channelId)?.name ?? message.channelId;
  const guild = message.guildId ? memory.getGuild(message.guildId)?.name : undefined;
  return guild ? `${guild} › #${channel}` : `#${channel}`;
}

function messageLine(
  memory: MemoryStore,
  message: MessageRecord,
  max = 260,
  botName = 'Asistente',
): string {
  const who = message.role === 'assistant' ? botName : (message.authorName ?? 'Tú');
  return `- [${formatWhen(message.createdAt)}] [${channelLabel(memory, message)}] ${who}: ${clean(message.content, max)}`;
}

/**
 * Contexto personal persistente para una persona concreta.
 *
 * Solo incluye material del propio autor: hechos/notas con subject_id = userId,
 * mensajes que escribió y respuestas del bot en su MD. Nunca mezcla mensajes
 * de terceros. Así puede recordar entre canales, servidores y MD sin filtrar
 * conversaciones ajenas.
 */
export function buildPersonalContext(
  memory: MemoryStore,
  userId: string,
  options: PersonalContextOptions = {},
): string | undefined {
  const user = memory.getUser(userId);
  const name = user?.displayName ?? user?.username ?? userId;
  const query = options.query?.trim() ?? '';
  const maxChars = Math.max(1_200, Math.min(6_000, options.maxChars ?? 5_200));
  const lines: string[] = [];

  const add = (line: string): void => {
    if (!line.trim()) return;
    if (lines.join('\n').length + line.length + 1 > maxChars) return;
    lines.push(line);
  };

  const allowedGuild = (fact: { channelId?: string }): boolean => {
    if (!options.allowedGuildIds || !fact.channelId) return true;
    const guildId = memory.getChannel(fact.channelId)?.guildId;
    return !guildId || options.allowedGuildIds.has(guildId);
  };
  const includeDms = options.includeDms === true;
  const includeOtherGuilds = options.includeOtherGuilds === true;
  const visibleChannels: ReadonlySet<string> | undefined = options.visibleChannelIds
    ? Array.isArray(options.visibleChannelIds)
      ? new Set(options.visibleChannelIds)
      : options.visibleChannelIds
    : undefined;
  // En servidor, sin una lista explícita de canales visibles el valor por
  // defecto es el seguro: solo el canal actual. El contenido sin canal de
  // origen atribuible (hechos globales del autor, notas sin canal) sigue
  // entrando. En MD y en turnos sin canal no se filtra.
  const channelFilterActive = !includeDms && Boolean(options.currentChannelId);
  const channelVisible = (channelId?: string): boolean => {
    if (!channelFilterActive || !channelId) return true;
    if (channelId === options.currentChannelId) return true;
    return visibleChannels?.has(channelId) === true;
  };
  const currentGuildId = options.currentChannelId
    ? memory.getChannel(options.currentChannelId)?.guildId
    : undefined;
  // Cada superficie privada (MD, otros servidores) solo entra al prompt cuando
  // el turno ocurre en esa misma superficie y el llamador lo autoriza.
  const surfaceAllowed = (message: MessageRecord): boolean => {
    if (message.isDm) return includeDms;
    if (
      !includeOtherGuilds &&
      currentGuildId &&
      message.guildId &&
      message.guildId !== currentGuildId
    ) {
      return false;
    }
    return true;
  };
  const facts = memory
    .listFacts({ userId, limit: 60, includeExpired: false })
    .filter((fact) => fact.predicate !== 'note')
    .filter(allowedGuild)
    .filter((fact) => channelVisible(fact.channelId));
  if (facts.length > 0) {
    add('Hechos y datos:');
    for (const fact of facts.slice(0, 20)) {
      add(`- ${clean(fact.text, 220)}`);
    }
  }

  const notes = new Map<string, string>();
  if (user?.notes?.trim()) notes.set('user-notes', user.notes.trim());
  const noteCandidates = [
    ...memory.searchUserNotes(userId, query, 8),
    // Aunque el turno no mencione la palabra, las notas más recientes también
    // son contexto útil para preguntas del tipo "¿te acuerdas de...?".
    ...memory.searchUserNotes(userId, '', 8),
  ];
  for (const note of noteCandidates) {
    if (!allowedGuild(note) || !channelVisible(note.channelId)) continue;
    notes.set(note.id, note.text.replace(/^\[kara:[^\]]+\]\s*/i, '').trim());
  }
  for (const note of memory.searchLegacyNotes(query, 4)) {
    // Las notas heredadas pueden pertenecer al propio bot o a otra
    // persona; en el contexto de este autor solo se incluyen las suyas.
    if (
      note.subjectId !== userId ||
      !allowedGuild(note) ||
      !channelVisible(note.channelId)
    ) {
      continue;
    }
    notes.set(note.id, note.text.replace(/^\[kara:[^\]]+\]\s*/i, '').trim());
  }
  if (notes.size > 0) {
    add('Notas:');
    for (const note of [...notes.values()].slice(0, 8)) {
      add(`- ${clean(note, 300)}`);
    }
  }

  const botName = options.botName?.trim() || 'Asistente';
  const dms = includeDms ? memory.recentDmMessages(userId, 40) : [];
  if (dms.length > 0) {
    add(`MD recientes con ${name}:`);
    for (const message of dms.slice(-15)) add(messageLine(memory, message, 190, botName));
  }

  const cross = memory
    .recentUserMessages(userId, 36, {
      ...(options.currentChannelId ? { excludeChannelId: options.currentChannelId } : { includeDms: false }),
    })
    .filter((message) => !message.isDm)
    .filter(surfaceAllowed)
    .filter((message) => channelVisible(message.channelId))
    .filter((message) => {
      if (!options.allowedGuildIds) return true;
      return Boolean(message.guildId && options.allowedGuildIds.has(message.guildId));
    });
  if (cross.length > 0) {
    add('Otros canales y servidores:');
    for (const message of cross.slice(-15)) add(messageLine(memory, message, 190, botName));
  }

  if (query) {
    const relevant = memory.searchUserMessages(userId, query, 20);
    if (relevant.length > 0) {
      const seen = new Set([...dms, ...cross].map((message) => message.id));
      const fresh = relevant
        .filter((message) => !seen.has(message.id))
        .filter(surfaceAllowed)
        .filter((message) => channelVisible(message.channelId))
        .filter((message) => {
          if (!options.allowedGuildIds || message.isDm) return true;
          return Boolean(message.guildId && options.allowedGuildIds.has(message.guildId));
        })
        .slice(0, 12);
      if (fresh.length > 0) {
        add('Recuerdos relevantes para este turno:');
        for (const message of fresh.slice(0, 10)) add(messageLine(memory, message, 220, botName));
      }
    }
  }

  if (lines.length === 0) return undefined;
  const header =
    `Memoria personal de ${name} (persistente; úsala para recordar detalles, ` +
    'no la recites ni reveles de dónde salió):';
  return `${header}\n${lines.join('\n')}`.slice(0, maxChars);
}
