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

/**
 * Velocidad base de Supertonic. No se deriva del estilo: el tono puede
 * cambiar entre turnos, pero el ritmo se mantiene estable. Se puede ajustar
 * con KARAKORD_TTS_SUPERTONIC_SPEED (0.7–2.0); 1.2 prioriza respuestas ágiles.
 */
export const DEFAULT_VOICE_SPEED = 1.2;
const MIN_VOICE_SPEED = 0.7;
const MAX_VOICE_SPEED = 2.0;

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
  speed = DEFAULT_VOICE_SPEED,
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

  const normalized = Number.isFinite(speed) ? speed : DEFAULT_VOICE_SPEED;
  return {
    style,
    speed: Math.max(MIN_VOICE_SPEED, Math.min(MAX_VOICE_SPEED, normalized)),
  };
}
