/**
 * Contexto de memoria para una llamada de voz de KaraKord.
 *
 * Formatea lo que pasó fuera de la llamada —mensajes recientes de otros canales
 * de texto, resúmenes diarios y hechos del servidor— en un bloque compacto para
 * el prompt. Es lógica pura: no toca Discord, SQLite ni red, y el reloj entra
 * por parámetro (`now`), así que cada salida es determinista y testeable.
 */

export interface CallMemoryMessage {
  id: string;
  userId: string;
  authorName?: string;
  /** Solo se aceptan 'user' y 'assistant'. */
  role: 'user' | 'assistant';
  content: string;
  channelId: string;
  createdAt: number;
  /** Superficie; si viene distinta de 'text' se descarta (voz, MD). */
  surface?: 'text' | 'voice' | 'dm';
}

export interface CallMemoryChannel {
  id: string;
  name: string;
}

export interface CallMemoryEpisode {
  day: string; // 'YYYY-MM-DD'
  summary: string;
  insights?: string[];
  channelId?: string;
}

export interface CallMemoryFact {
  text: string;
  channelId?: string;
  subjectId?: string;
}

export interface CallMemoryInput {
  messages: CallMemoryMessage[];
  channels: CallMemoryChannel[];
  episodes?: CallMemoryEpisode[];
  facts?: CallMemoryFact[];
  /** Texto que acaba de decir la persona; ordena los hechos por relevancia. */
  query?: string;
  /** Canal de voz actual: se excluye de los mensajes de texto. */
  excludeChannelId?: string;
  now?: number;
  /** Canales que la audiencia puede ver; si viene, todo lo demás se descarta. */
  visibleChannelIds?: ReadonlySet<string>;
  perChannel?: number; // por defecto 5
  maxChannels?: number; // por defecto 6
  maxFacts?: number; // por defecto 6
  maxEpisodes?: number; // por defecto 3
  maxChars?: number; // por defecto 3.800
}

const DEFAULT_PER_CHANNEL = 5;
const DEFAULT_MAX_CHANNELS = 6;
const DEFAULT_MAX_FACTS = 6;
const DEFAULT_MAX_EPISODES = 3;
const DEFAULT_MAX_CHARS = 3_800;
/** Fracción del presupuesto total reservada a los mensajes recientes. */
const RECENT_SHARE = 0.55;
const MESSAGE_LIMIT = 180;
const EPISODE_SUMMARY_LIMIT = 320;
const EPISODE_INSIGHT_LIMIT = 160;
const EPISODES_BLOCK_LIMIT = 1_200;
const FACT_LIMIT = 200;
const FACTS_BLOCK_LIMIT = 900;

const RECENT_HEADER =
  'Lo que se habló hace poco en los canales de texto (contexto privado; no lo leas literal):';
const EPISODES_HEADER = 'Resumen de los últimos días en el servidor:';
const FACTS_HEADER = 'Datos que recuerdo del servidor:';
const HEADERS = new Set([RECENT_HEADER, EPISODES_HEADER, FACTS_HEADER]);

/** Palabras sin valor para ordenar hechos (ya normalizadas, sin tildes). */
const STOPWORDS = new Set([
  'que',
  'con',
  'por',
  'para',
  'los',
  'las',
  'una',
  'uno',
  'del',
  'como',
  'mas',
  'pero',
  'esto',
  'eso',
  'sobre',
  'cuando',
  'donde',
  'porque',
  'aunque',
  'muy',
  'hay',
  'fue',
  'era',
  'han',
  'he',
  'me',
  'te',
  'se',
  'lo',
  'la',
  'el',
  'de',
  'en',
  'y',
  'o',
  'u',
  'a',
]);

/** Bloque completo listo para el prompt; '' si no hay nada. */
export function formatCallMemory(input: CallMemoryInput): string {
  const sections = [
    formatRecentChannels(input),
    formatEpisodes(input),
    rankFacts(input),
  ].filter((section) => section.length > 0);
  if (sections.length === 0) return '';
  return truncateLines(sections.join('\n\n'), countOr(input.maxChars, DEFAULT_MAX_CHARS));
}

/** Mensajes recientes de los canales de texto, agrupados y acotados. */
export function formatRecentChannels(input: CallMemoryInput): string {
  const now = typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : Date.now();
  const perChannel = countOr(input.perChannel, DEFAULT_PER_CHANNEL);
  const maxChannels = countOr(input.maxChannels, DEFAULT_MAX_CHANNELS);
  const messages = Array.isArray(input.messages) ? input.messages : [];
  if (perChannel === 0 || maxChannels === 0 || messages.length === 0) return '';

  const channels = Array.isArray(input.channels) ? input.channels : [];
  const names = new Map<string, string>();
  const listed = new Set<string>();
  for (const channel of channels) {
    if (!channel || typeof channel.id !== 'string') continue;
    listed.add(channel.id);
    const name = typeof channel.name === 'string' ? oneLine(channel.name) : '';
    if (name) names.set(channel.id, name);
  }

  const groups = new Map<string, { latest: number; entries: RenderedMessage[] }>();
  for (const message of messages) {
    if (!message) continue;
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    if (message.surface !== undefined && message.surface !== 'text') continue;
    if (typeof message.channelId !== 'string' || message.channelId.length === 0) continue;
    if (message.channelId === input.excludeChannelId) continue;
    if (input.visibleChannelIds && !input.visibleChannelIds.has(message.channelId)) continue;
    const content = typeof message.content === 'string' ? oneLine(message.content) : '';
    if (!content) continue;
    // Un canal conocido con nombre en blanco no se puede citar: se descarta.
    if (listed.has(message.channelId) && !names.has(message.channelId)) continue;

    const createdAt = Number.isFinite(message.createdAt) ? message.createdAt : 0;
    const author =
      oneLine(message.authorName ?? '') ||
      (message.role === 'assistant' ? 'Kara' : 'alguien');
    const group = groups.get(message.channelId) ?? { latest: createdAt, entries: [] };
    group.latest = Math.max(group.latest, createdAt);
    group.entries.push({
      id: typeof message.id === 'string' ? message.id : '',
      createdAt,
      line: `- [${formatAge(now - createdAt)}] ${author}: ${cutWords(content, MESSAGE_LIMIT)}`,
    });
    groups.set(message.channelId, group);
  }

  const ordered = [...groups.entries()]
    .map(([channelId, group]) => ({
      channelId,
      label: names.get(channelId) ?? 'canal',
      latest: group.latest,
      entries: group.entries
        .slice()
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
        .slice(-perChannel),
    }))
    .sort(
      (a, b) =>
        b.latest - a.latest ||
        a.label.localeCompare(b.label) ||
        a.channelId.localeCompare(b.channelId),
    )
    .slice(0, maxChannels);

  const limit = Math.round(countOr(input.maxChars, DEFAULT_MAX_CHARS) * RECENT_SHARE);
  if (limit <= RECENT_HEADER.length) return '';
  const kept: string[] = [];
  let length = RECENT_HEADER.length;
  for (const group of ordered) {
    const header = `#${group.label}:`;
    if (length + 1 + header.length > limit) break;
    const lines: string[] = [];
    let groupLength = length + 1 + header.length;
    for (const entry of group.entries) {
      if (groupLength + 1 + entry.line.length > limit) break;
      lines.push(entry.line);
      groupLength += 1 + entry.line.length;
    }
    // Si al recortar el canal quedó sin mensajes, no se incluye.
    if (lines.length === 0) continue;
    kept.push(header, ...lines);
    length = groupLength;
  }
  return kept.length === 0 ? '' : [RECENT_HEADER, ...kept].join('\n');
}

/** Resúmenes diarios del servidor, del más nuevo al más viejo. */
export function formatEpisodes(
  input: Pick<CallMemoryInput, 'episodes' | 'visibleChannelIds' | 'maxEpisodes'>,
): string {
  const maxEpisodes = countOr(input.maxEpisodes, DEFAULT_MAX_EPISODES);
  const episodes = Array.isArray(input.episodes) ? input.episodes : [];
  if (maxEpisodes === 0 || episodes.length === 0) return '';

  const lines = episodes
    .filter((episode) => {
      if (!episode) return false;
      if (typeof episode.day !== 'string' || !oneLine(episode.day)) return false;
      if (typeof episode.summary !== 'string' || !oneLine(episode.summary)) return false;
      if (!episode.channelId) return true;
      return !input.visibleChannelIds || input.visibleChannelIds.has(episode.channelId);
    })
    .sort((a, b) => b.day.trim().localeCompare(a.day.trim()))
    .slice(0, maxEpisodes)
    .map((episode) => {
      const day = oneLine(episode.day);
      const summary = cutWords(oneLine(episode.summary), EPISODE_SUMMARY_LIMIT);
      const insights = (Array.isArray(episode.insights) ? episode.insights : [])
        .map((insight) =>
          typeof insight === 'string'
            ? cutWords(oneLine(insight), EPISODE_INSIGHT_LIMIT)
            : '',
        )
        .filter(Boolean)
        .slice(0, 2)
        .map((insight) => ` · ${insight}`)
        .join('');
      return `- ${day}: ${summary}${insights}`;
    });

  return joinWithin(EPISODES_HEADER, lines, EPISODES_BLOCK_LIMIT);
}

/** Hechos del servidor ordenados por relevancia con el texto de la persona. */
export function rankFacts(
  input: Pick<CallMemoryInput, 'facts' | 'query' | 'visibleChannelIds' | 'maxFacts'>,
): string {
  const maxFacts = countOr(input.maxFacts, DEFAULT_MAX_FACTS);
  const facts = Array.isArray(input.facts) ? input.facts : [];
  if (maxFacts === 0 || facts.length === 0) return '';

  const visible = facts.filter((fact) => {
    if (!fact || typeof fact.text !== 'string' || !oneLine(fact.text)) return false;
    if (!fact.channelId) return true;
    return !input.visibleChannelIds || input.visibleChannelIds.has(fact.channelId);
  });
  if (visible.length === 0) return '';

  const terms = queryTerms(input.query);
  const ranked = terms.length === 0
    ? visible
    : visible
        .map((fact, index) => ({ fact, index, score: factScore(fact.text, terms) }))
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .map((entry) => entry.fact);

  const lines = ranked
    .slice(0, maxFacts)
    .map((fact) => `- ${cutWords(oneLine(fact.text), FACT_LIMIT)}`);

  return joinWithin(FACTS_HEADER, lines, FACTS_BLOCK_LIMIT);
}

/** Edad legible y breve de un mensaje; los valores raros cuentan como `ahora`. */
export function formatAge(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 0) return 'ahora';
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return 'ahora';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  // Solo hay edad transcurrida: entre 24 y 48 h se considera el día anterior.
  if (days === 1) return 'ayer';
  return `hace ${days} d`;
}

interface RenderedMessage {
  id: string;
  createdAt: number;
  line: string;
}

/** Limita un conteo opcional a un entero no negativo; inválido usa el default. */
function countOr(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

/** Colapsa saltos y espacios para que cada mensaje ocupe una sola línea. */
function oneLine(text: string): string {
  return typeof text === 'string' ? text.replace(/\s+/gu, ' ').trim() : '';
}

/** Recorta a `limit` caracteres sin partir palabras; marca el corte con `…`. */
function cutWords(text: string, limit: number): string {
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  const slice = text.slice(0, limit);
  const lastSpace = slice.lastIndexOf(' ');
  const head = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
  const trimmed = head.replace(/[\s.,;:!?¿¡-]+$/u, '').trimEnd();
  return trimmed.length === 0 ? '' : `${trimmed}…`;
}

/** Une encabezado y líneas completas sin pasarse del tope. */
function joinWithin(header: string, lines: string[], limit: number): string {
  if (limit <= 0 || header.length > limit) return '';
  const kept: string[] = [];
  let length = header.length;
  for (const line of lines) {
    const next = length + 1 + line.length;
    if (next > limit) break;
    kept.push(line);
    length = next;
  }
  return kept.length === 0 ? '' : [header, ...kept].join('\n');
}

/** Recorta un bloque multilínea solo por líneas completas. */
function truncateLines(text: string, limit: number): string {
  if (limit <= 0) return '';
  const clean = text
    .replace(/\n{3,}/gu, '\n\n')
    .replace(/[ \t]+$/gmu, '')
    .replace(/\n+$/u, '');
  if (clean.length <= limit) return clean;
  const kept: string[] = [];
  let length = 0;
  for (const line of clean.split('\n')) {
    const next = length === 0 ? line.length : length + 1 + line.length;
    if (next > limit) break;
    kept.push(line);
    length = next;
  }
  // Un encabezado sin sus líneas no aporta nada y parecería una sección rota.
  while (kept.length > 0 && HEADERS.has(kept[kept.length - 1] ?? '')) kept.pop();
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop();
  return kept.join('\n');
}

/** Minúsculas, sin diacríticos y sin puntuación. */
function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase();
}

/** Palabras normalizadas de un texto. */
function words(text: string): string[] {
  return normalize(text).split(/[^a-z0-9]+/u).filter(Boolean);
}

/** Palabras útiles de la consulta: 3+ letras, sin repetir y sin stopwords. */
function queryTerms(query: string | undefined): string[] {
  if (typeof query !== 'string' || query.length === 0) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const word of words(query)) {
    if (word.length < 3 || STOPWORDS.has(word) || seen.has(word)) continue;
    seen.add(word);
    terms.push(word);
  }
  return terms;
}

/** +2 por palabra completa y +1 por prefijo de 5+ letras. */
function factScore(text: string, terms: string[]): number {
  const tokens = words(text);
  const unique = new Set(tokens);
  let score = 0;
  for (const term of terms) {
    if (unique.has(term)) {
      score += 2;
    } else if (term.length >= 5 && tokens.some((token) => token.startsWith(term))) {
      score += 1;
    }
  }
  return score;
}
