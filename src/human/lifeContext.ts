import { truncate } from '../util/text.js';
import { describeRoutine, type LifeJournal } from './life.js';
import type { EmotionService } from './emotions.js';
import type { OpinionStore } from './opinions.js';

/**
 * Constructor del bloque «Tu momento» para el prompt.
 *
 * Une rutina, ánimo, lo que el bot hizo de verdad hoy y opiniones relevantes.
 * Todo es contexto interno: no se recita y no se inventan experiencias
 * humanas. En MD solo se usan eventos y emociones globales, nunca los de un
 * servidor concreto.
 */

export interface LifeContextDeps {
  emotions?: EmotionService;
  opinions?: OpinionStore;
  journal?: LifeJournal;
  timeZone: string;
}

export interface LifeContextOptions {
  guildId?: string;
  isDm?: boolean;
  text?: string;
  now?: number;
  flags: {
    enabled: boolean;
    routine: boolean;
    emotions: boolean;
    opinions: boolean;
  };
}

const HEADER = '[Tu momento]';
const CLOSING =
  'Esto es contexto interno: úsalo solo si viene al caso y nunca lo recites. No inventes experiencias humanas que no tuviste.';
const MAX_CHARS = 700;

function section(label: string, body: string, max: number): string {
  return `- ${label}: ${truncate(body.replace(/\s+/g, ' ').trim(), max)}`;
}

export function buildLifeContext(
  deps: LifeContextDeps,
  options: LifeContextOptions,
): string {
  if (!options.flags.enabled) return '';
  const now = options.now ?? Date.now();
  const guildId = options.guildId ?? '';
  const isDm = options.isDm === true;
  const scope = isDm ? '' : guildId;
  const sections: string[] = [];

  if (options.flags.routine) {
    const routine = describeRoutine(now, deps.timeZone);
    if (routine) sections.push(section('Ritmo', routine, 200));
  }

  if (options.flags.emotions && deps.emotions) {
    const emotion = deps.emotions.describe(scope, now);
    if (emotion) sections.push(section('Ánimo', emotion, 200));
  }

  if (deps.journal) {
    // En MD solo eventos globales; en un servidor, los suyos más los globales.
    const day = deps.journal.describeDay({ guildId: scope }, now);
    if (day) sections.push(`- ${truncate(day, 260)}`);
  }

  if (options.flags.opinions && deps.opinions && options.text?.trim()) {
    const opinions = deps.opinions.describe(options.text, scope, 3);
    if (opinions) {
      const lines = opinions
        .split('\n')
        .map((line) => truncate(line.trim(), 220))
        .join('\n');
      sections.push(`- Opiniones:\n${truncate(lines, 320)}`);
    }
  }

  if (sections.length === 0) return '';

  const room = MAX_CHARS - HEADER.length - CLOSING.length - 2;
  let body = sections.join('\n');
  if (body.length > room) body = truncate(body, Math.max(0, room));
  const text = `${HEADER}\n${body}\n${CLOSING}`;
  return text.length <= MAX_CHARS ? text : text.slice(0, MAX_CHARS);
}
