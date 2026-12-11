/**
 * Política de turnos para la voz de KaraKord.
 *
 * Decide si conviene hablar, esperar o callarse en una llamada. Es lógica pura:
 * no programa timers ni conoce Discord. El llamador vuelve a evaluar cuando
 * pase `waitMs`, de modo que el comportamiento es determinista y testeable.
 */

export type FloorAction = 'speak' | 'wait' | 'skip';

export interface FloorInput {
  /** Instante de la evaluación (epoch ms); sirve para correlacionar logs. */
  now: number;
  /** La última frase menciona a KaraKord por nombre o alias. */
  addressed: boolean;
  /** Configuración: responder a cualquier frase de la llamada. */
  respondToAll: boolean;
  /** En llamada 1:1 no hace falta que la nombren. */
  soloCall: boolean;
  /** Clasificación del enunciado (question, greeting, statement...). */
  kind: string;
  /** El enunciado es una muletilla de escucha ("mmm", "ajá"). */
  backchannel: boolean;
  /** Cantidad de humanos hablando en este momento. */
  activeSpeakers: number;
  /** ms desde la última actividad de voz humana. */
  msSinceHumanSpeech: number;
  /** ms desde que KaraKord terminó de hablar. */
  msSinceBotSpeech: number;
  /** Turnos humanos en los últimos ~15 s. */
  recentHumanTurns: number;
  /** Humanos presentes en la llamada. */
  groupSize: number;
  /** Silencio mínimo antes de tomar la palabra. Default 900 ms. */
  quietMs?: number;
}

export interface FloorDecision {
  action: FloorAction;
  /** Explicación legible para logs y dashboard. */
  reason: string;
  /** Espera sugerida antes de reevaluar; solo presente cuando action es `wait`. */
  waitMs?: number;
}

/** Silencio por defecto antes de tomar la palabra. */
const DEFAULT_QUIET_MS = 900;
/** Rechequeo corto mientras otro humano está hablando. */
const ACTIVE_SPEAKER_WAIT_MS = 300;
/** Margen para no encadenar una respuesta con la frase anterior de KaraKord. */
const MIN_BOT_GAP_MS = 600;
/** Turnos humanos recientes que indican una conversación grupal ajena activa. */
const BUSY_GROUP_TURNS = 4;
/** Tamaño de grupo a partir del cual aplica el freno anterior. */
const BUSY_GROUP_SIZE = 3;

function speak(reason: string): FloorDecision {
  return { action: 'speak', reason };
}

function wait(waitMs: number, reason: string): FloorDecision {
  return { action: 'wait', reason, waitMs: Math.max(1, Math.ceil(waitMs)) };
}

function skip(reason: string): FloorDecision {
  return { action: 'skip', reason };
}

/** Normaliza conteos: enteros no negativos; valores inválidos cuentan como 0. */
function asCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** Normaliza tiempos transcurridos: no negativos; valores inválidos cuentan como 0. */
function asElapsed(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/** `quietMs` debe ser un número finito y no negativo; si no, se usa el default. */
function quietThreshold(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_QUIET_MS;
}

/** Etiqueta legible del tipo de enunciado para las razones. */
function kindLabel(kind: string): string {
  switch (typeof kind === 'string' ? kind.trim().toLowerCase() : '') {
    case 'question':
      return 'pregunta';
    case 'greeting':
      return 'saludo';
    case 'farewell':
      return 'despedida';
    case 'affection':
      return 'muestra de cariño';
    case 'complaint':
      return 'queja';
    case 'insult':
      return 'insulto';
    case 'laughter':
      return 'risa';
    case 'backchannel':
      return 'muletilla';
    default:
      return 'frase';
  }
}

/**
 * Planifica el próximo turno de voz.
 *
 * Precedencia:
 * 1. Muletilla no dirigida: se descarta.
 * 2. Alguien hablando: espera corta.
 * 3. Falta silencio: espera el remanente.
 * 4. KaraKord acaba de hablar y no la nombran: espera el margen.
 * 5. Con silencio: decide por mención, llamada 1:1 o `respondToAll`.
 */
export function planVoiceFloor(input: FloorInput): FloorDecision {
  const quietMs = quietThreshold(input.quietMs);
  const activeSpeakers = asCount(input.activeSpeakers);
  const groupSize = asCount(input.groupSize);
  const recentHumanTurns = asCount(input.recentHumanTurns);
  const sinceHuman = asElapsed(input.msSinceHumanSpeech);
  const sinceBot = asElapsed(input.msSinceBotSpeech);
  const label = kindLabel(input.kind);

  // 1. Una muletilla que no va dirigida a KaraKord no merece un turno.
  if (input.backchannel && !input.addressed) {
    return skip('muletilla de escucha sin dirigirse a KaraKord');
  }

  // 2. Si alguien está hablando, no se pisa: espera corta y reevalúa.
  if (activeSpeakers > 0) {
    const who = activeSpeakers === 1 ? 'persona hablando' : 'personas hablando';
    return wait(ACTIVE_SPEAKER_WAIT_MS, `hay ${activeSpeakers} ${who}; conviene esperar`);
  }

  // 3. Todavía no hay silencio suficiente tras la última voz humana.
  if (sinceHuman < quietMs) {
    const remaining = quietMs - sinceHuman;
    return wait(remaining, `faltan ${Math.ceil(remaining)} ms de silencio (quietMs ${quietMs})`);
  }

  // 4. KaraKord acaba de hablar: no se contesta a sí misma.
  if (!input.addressed && sinceBot < MIN_BOT_GAP_MS) {
    return wait(
      MIN_BOT_GAP_MS - sinceBot,
      'KaraKord acaba de hablar; conviene no encadenar otra respuesta',
    );
  }

  // 5. La nombraron y ya hay silencio.
  if (input.addressed) {
    return speak(`${label} dirigida a KaraKord con silencio suficiente`);
  }

  // 6. En 1:1 puede responder aunque no la nombre.
  if (input.soloCall) {
    return speak(`llamada 1:1: ${label} sin necesidad de mención`);
  }

  // 7. `respondToAll`, salvo que se esté pisando una conversación grupal ajena.
  if (input.respondToAll) {
    if (recentHumanTurns >= BUSY_GROUP_TURNS && groupSize >= BUSY_GROUP_SIZE) {
      return skip(
        `conversación grupal ajena muy activa (${recentHumanTurns} turnos recientes entre ${groupSize} personas)`,
      );
    }
    return speak(`respondToAll activo: ${label} sin mención explícita`);
  }

  // 8. Grupo sin mención ni respondToAll: no corresponde intervenir.
  return skip('grupo sin mención a KaraKord y sin respondToAll');
}

/** Ventana durante la que no se encadenan respuestas no dirigidas. */
export const CHAINED_REPLY_WINDOW_MS = 15_000;

export interface ChainedReplyGuardInput {
  /** Hay una respuesta que se iba a decir. */
  spoken: boolean;
  /** El turno nombró a KaraKord. */
  addressed: boolean;
  /** Llamada 1:1: el humano habla con ella aunque no la nombre. */
  soloCall: boolean;
  /** La respuesta incluye una orden de salir. */
  leaveRequested: boolean;
  /** Tiempo desde que KaraKord empezó a decir su última frase. */
  sinceBotSpeechMs: number;
  /** La última frase del bot fue una pregunta. */
  botAskedQuestion: boolean;
  /** El bot fue interrumpido por la persona (barge-in). */
  interrupted: boolean;
  windowMs?: number;
}

/**
 * Evita que KaraKord encadene respuestas cuando acaba de hablar, pero no
 * bloquea una contestación legítima: en 1:1 siempre está hablando con ella,
 * y una pregunta del bot o un barge-in también piden turno.
 */
export function shouldSkipChainedReply(input: ChainedReplyGuardInput): boolean {
  if (!input.spoken || input.leaveRequested) return false;
  if (input.addressed || input.soloCall) return false;
  if (input.botAskedQuestion || input.interrupted) return false;
  return input.sinceBotSpeechMs < (input.windowMs ?? CHAINED_REPLY_WINDOW_MS);
}
