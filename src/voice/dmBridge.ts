/**
 * Puente entre los mensajes directos y la voz.
 *
 * KaraKord puede estar en un canal de voz y, al mismo tiempo, recibir un MD.
 * Estos helpers son puros (no tocan Discord, SQLite ni el reproductor) y
 * resuelven tres preguntas pequeñas:
 *
 *  1. ¿La persona acaba de avisar de que mandará algo por privado?
 *  2. ¿Cómo resumimos ese MD en una sola línea apta para leer en voz alta?
 *  3. ¿Es un buen momento para decirlo en la llamada sin pisar a nadie?
 *
 * `VoiceManager` es quien mantiene el estado real (quién habla, cuándo habló
 * el bot, qué MD están pendientes) y llama a estas funciones antes de
 * sintetizar audio.
 */

import { truncate } from '../util/text.js';

/** Longitud máxima del cuerpo del MD que se lee en voz alta. */
export const DM_SUMMARY_MAX_CHARS = 140;

/**
 * Silencio mínimo por defecto antes de anunciar un MD en voz alta. Da margen
 * para que la persona termine una frase y para que no se pisen dos audios.
 */
export const DM_ACK_DEFAULT_QUIET_MS = 2_500;

export interface DirectMessageSummaryInput {
  authorName?: string;
  content: string;
  /** Timestamp del MD (ms). */
  at: number;
  /** Reloj de referencia; se inyecta en tests. */
  now?: number;
}

export interface DmAckInput {
  /** true si el MD se estaba esperando (p. ej. avisó "te lo mando por privado"). */
  expected: boolean;
  /** Personas hablando ahora mismo en el canal de voz. */
  activeSpeakers: number;
  /** Milisegundos desde que habló por última vez una persona. */
  msSinceHumanSpeech: number;
  /** Milisegundos desde que KaraKord terminó de hablar. */
  msSinceBotSpeech: number;
  /** Silencio mínimo exigido; por defecto `DM_ACK_DEFAULT_QUIET_MS`. */
  quietMs?: number;
}

export interface DmBridgePolicyInput {
  /** La persona avisó en voz/texto que mandaría un privado. */
  expected: boolean;
  /** El owner autorizó a esa persona (dmPolicy, whitelist o admin/owner). */
  authorizedByOwner: boolean;
}

/**
 * Política del puente MD→VC: un MD solo entra a la llamada si el puente lo
 * esperaba (la persona avisó) o si el owner autorizó explícitamente a ese
 * usuario. Cualquier otro MD sigue su curso normal y no se incorpora a la
 * llamada, para no exponer contenido privado delante de otras personas.
 */
export function shouldBridgeDirectMessage(input: DmBridgePolicyInput): boolean {
  return input.expected === true || input.authorizedByOwner === true;
}

/**
 * Normaliza para comparar: minúsculas, sin acentos y con espacios simples.
 * Así "ENVÍO", "envio" y "Envió" caen en el mismo patrón.
 */
function normalizeForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * "por privado", "al privado", "por DM", "por MD"... Son destinos de
 * mensajería inequívocos. La palabra "privado" suelta ("es un asunto
 * privado") NO entra aquí: hace falta la preposición de destino.
 *
 * "al MD" se deja fuera a propósito porque también puede referirse al formato
 * Markdown ("pasé el documento al MD"); se acepta solo con un verbo de envío.
 */
const PRIVATE_DESTINATION_PATTERN =
  /\b(?:por\s+(?:privado|dm|dms|md|mds)|al\s+(?:privado|dm|dms))\b/;

/**
 * Verbos de comunicación usados para aceptar "en privado" / "en DM". Sin uno
 * de ellos, "en privado" puede ser una simple forma de decir "en secreto".
 */
const COMMUNICATION_VERB =
  '(?:hablo|hablamos|hablar|hablarte|escribo|escribimos|escribirte|mando|mandamos|' +
  'paso|pasamos|envio|enviamos|digo|decimos|cuento|contamos|contesto|respondo|' +
  'charlo|converso|seguimos|sigo|mandame|pasame|enviame|escribime|decime|contame|' +
  'avisame|responde|respondeme)';

const EN_PRIVATE_PATTERN = new RegExp(
  `\\b${COMMUNICATION_VERB}\\b[^.!?;]{0,45}\\ben\\s+(?:privado|dm|md)\\b`,
);

/**
 * Verbos que pueden llevar un objeto directo tipo "un DM", "un privado" o
 * "un mensaje privado": "te mando un DM", "mándame un privado".
 */
const SEND_VERB =
  '(?:mando|mandar|manda|mandame|mandamelo|paso|pasar|pasa|pasame|pasamelo|' +
  'envio|enviar|envia|enviame|enviamelo|escribo|escribir|escribe|escribime|' +
  'tiro|tirar|tira|dejo|dejar|deja|comparto|compartir|compartime)';

const DM_OBJECT_PATTERN = new RegExp(
  `\\b${SEND_VERB}\\b[^.!?;]{0,30}\\b(?:un|una|el|la)\\s+` +
    '(?:dm|md|privado|mensaje\\s+privado)\\b',
);

/** "te lo envío al MD": el verbo de envío desambigua el formato Markdown. */
const AL_MD_PATTERN = new RegExp(`\\b${SEND_VERB}\\b[^.!?;]{0,25}\\bal\\s+md\\b`);

/**
 * Detecta si el texto anuncia o pide un mensaje directo.
 *
 * Cubre las variantes rioplatenses y neutras más habituales ("te lo mando por
 * privado", "te escribo al privado", "mándame por DM", "te envío un MD") sin
 * disparar con usos genéricos de "privado" ("mi vida privada", "sector
 * privado", "es un tema privado").
 */
export function expectsDirectMessage(text: string): boolean {
  if (typeof text !== 'string') return false;
  const normalized = normalizeForMatch(text);
  if (!normalized) return false;

  return (
    PRIVATE_DESTINATION_PATTERN.test(normalized) ||
    EN_PRIVATE_PATTERN.test(normalized) ||
    DM_OBJECT_PATTERN.test(normalized) ||
    AL_MD_PATTERN.test(normalized)
  );
}

/** Edad en formato compacto: "hace 20 s", "hace 3 min", "hace 2 h". */
function formatRelativeAge(ageMs: number): string {
  const seconds = Math.floor(Math.max(0, ageMs) / 1_000);
  if (seconds < 1) return 'hace un momento';
  if (seconds < 60) return `hace ${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  return `hace ${days} d`;
}

function cleanAuthor(authorName?: string): string {
  if (!authorName) return 'Alguien';
  const clean = authorName.replace(/\s+/g, ' ').trim();
  return clean.length > 0 ? truncate(clean, 40) : 'Alguien';
}

/**
 * Deja el cuerpo en una sola línea, sin comillas rectas internas (para no
 * romper el entrecomillado del resumen) y con un marcador si venía vacío.
 */
function cleanContent(content: string): string {
  if (typeof content !== 'string') return '(sin texto)';
  const clean = content
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > 0 ? truncate(clean, DM_SUMMARY_MAX_CHARS) : '(sin texto)';
}

/**
 * Resume un MD en una línea compacta lista para TTS:
 * `[hace 20 s] Juan te escribió por privado: "..."`.
 *
 * El truncado evita monólogos de audio cuando la persona manda un testamento.
 */
export function summarizeDirectMessage(input: DirectMessageSummaryInput): string {
  const now =
    input.now !== undefined && Number.isFinite(input.now) ? input.now : Date.now();
  const at = Number.isFinite(input.at) ? input.at : now;
  const age = Math.max(0, now - at);
  return `[${formatRelativeAge(age)}] ${cleanAuthor(input.authorName)} te escribió por privado: "${cleanContent(input.content)}"`;
}

/**
 * Decide si toca anunciar un MD en la llamada.
 *
 * Solo devuelve true cuando:
 *  - el MD se estaba esperando,
 *  - no hay ninguna persona hablando,
 *  - la última voz humana quedó atrás hace al menos `quietMs`,
 *  - y KaraKord tampoco acaba de terminar su propia frase.
 *
 * Valores no finitos se tratan como "acaba de ocurrir" (silencio 0), para
 * pecar de conservadores y no encimar audios.
 */
export function shouldAcknowledgeDmInVoice(input: DmAckInput): boolean {
  if (!input.expected) return false;
  if (!Number.isFinite(input.activeSpeakers) || input.activeSpeakers > 0) return false;

  const quietMs =
    input.quietMs !== undefined && Number.isFinite(input.quietMs)
      ? Math.max(0, input.quietMs)
      : DM_ACK_DEFAULT_QUIET_MS;

  const humanSilence =
    Number.isFinite(input.msSinceHumanSpeech) && input.msSinceHumanSpeech > 0
      ? input.msSinceHumanSpeech
      : 0;
  const botSilence =
    Number.isFinite(input.msSinceBotSpeech) && input.msSinceBotSpeech > 0
      ? input.msSinceBotSpeech
      : 0;

  return humanSilence >= quietMs && botSilence >= quietMs;
}
