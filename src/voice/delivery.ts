/**
 * Plan de entrega de voz por turno.
 *
 * La decisión se toma una sola vez cuando termina de hablar la persona y se
 * mantiene para todos los trozos de la respuesta. Así el tono y la velocidad
 * no cambian a mitad de una frase ni entre frases sintetizadas por separado.
 */
import { detectStyle, type SpeechStyle } from './prosody.js';
import {
  classifyUserUtterance,
  pickVoiceStyle,
  type VoiceStyleInput,
} from './humanity.js';

export interface VoicePlan {
  style: SpeechStyle;
  /** Velocidad base de Supertonic, aplicada a todos los trozos del turno. */
  speed: number;
}

const SPEED_BY_STYLE: Record<SpeechStyle, number> = {
  neutral: 1.0,
  warm: 0.99,
  excited: 1.06,
  tired: 0.94,
  serious: 0.97,
};

const MIN_SPEED = 0.92;
const MAX_SPEED = 1.06;

function clampSpeed(value: number): number {
  return Math.max(MIN_SPEED, Math.min(MAX_SPEED, value));
}

/**
 * Una risa, un insulto, una queja o una muestra de cariño justifican cambiar
 * de tono. El resto de los turnos conserva el tono anterior para evitar que la
 * voz salte entre cálida, neutra y emocionada en cada mensaje.
 */
function hasStrongSignal(input: VoiceStyleInput): boolean {
  if (detectStyle(input.transcript) !== 'neutral') return true;
  const kind = input.kind ?? classifyUserUtterance(input.transcript);
  return (
    kind === 'laughter' ||
    kind === 'complaint' ||
    kind === 'insult' ||
    kind === 'affection'
  );
}

export function planVoiceDelivery(
  input: VoiceStyleInput,
  previous?: VoicePlan,
): VoicePlan {
  const candidate = pickVoiceStyle(input);
  let style = candidate;

  if (
    previous &&
    !hasStrongSignal(input) &&
    (candidate === 'neutral' || candidate === 'warm') &&
    (previous.style === 'excited' ||
      previous.style === 'serious' ||
      previous.style === 'tired')
  ) {
    style = previous.style;
  }

  const target = SPEED_BY_STYLE[style];
  const speed = previous
    ? clampSpeed(previous.speed + (target - previous.speed) * 0.35)
    : target;

  return { style, speed: Number(speed.toFixed(3)) };
}
