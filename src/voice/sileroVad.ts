import { createVad, type FluidVad } from '@fluidinference/fluidvad';
import { computeRms, type SpeechDetection } from './audio.js';

let vad: Promise<FluidVad> | null = null;
let vadThreshold = 0.5;

/** Convierte PCM s16le estéreo 48 kHz a mono float32 16 kHz. */
export function pcm48StereoTo16kMono(pcm: Buffer): Float32Array {
  const frames = Math.floor(pcm.length / 4);
  const outLength = Math.floor(frames / 3);
  const out = new Float32Array(outLength);
  let output = 0;
  for (let frame = 0; frame + 2 < frames && output < outLength; frame += 3) {
    let sum = 0;
    for (let offset = 0; offset < 3; offset += 1) {
      const index = (frame + offset) * 4;
      const left = pcm.readInt16LE(index) / 32768;
      const right = pcm.readInt16LE(index + 2) / 32768;
      sum += (left + right) / 2;
    }
    out[output] = sum / 3;
    output += 1;
  }
  return out;
}

function loadVad(threshold: number): Promise<FluidVad> {
  if (!vad || vadThreshold !== threshold) {
    vadThreshold = threshold;
    vad = createVad({ threshold, minSpeechDuration: 0.12, minSilenceDuration: 0.55 });
  }
  return vad;
}

/** Carga el WASM/modelo al arrancar para no pagarlo en el primer turno. */
export async function warmupSileroVad(threshold = 0.5): Promise<void> {
  const instance = await loadVad(threshold);
  instance.segment(new Float32Array(1_600));
}

/**
 * VAD con Silero: mucho más robusto que RMS para micrófonos bajos o ruido
 * constante. Devuelve el mismo contrato que `detectSpeech` para que el resto
 * del pipeline no cambie.
 */
export async function detectSpeechSilero(
  pcm: Buffer,
  options: { threshold?: number; minSpeechMs?: number } = {},
): Promise<SpeechDetection> {
  const samples = pcm48StereoTo16kMono(pcm);
  const durationMs = Math.round((samples.length / 16_000) * 1_000);
  const rms = computeRms(pcm);
  if (samples.length < 1_600) {
    return { speech: false, durationMs, rms, activeRatio: 0, reason: 'muy corto', provider: 'silero' };
  }

  const instance = await loadVad(options.threshold ?? 0.5);
  const segments = instance.segment(samples);
  let speechMs = 0;
  let longestSpeechMs = 0;
  for (const segment of segments) {
    const start = Number(segment.startTime);
    const end = Number(segment.endTime);
    const ms = Math.max(0, (end - start) * 1_000);
    speechMs += ms;
    longestSpeechMs = Math.max(longestSpeechMs, ms);
    segment.free();
  }

  const minSpeechMs = Math.max(60, options.minSpeechMs ?? 120);
  const speech = longestSpeechMs >= minSpeechMs;
  return {
    speech,
    durationMs,
    rms,
    activeRatio: durationMs > 0 ? Math.min(1, speechMs / durationMs) : 0,
    reason: speech ? undefined : 'silencio',
    provider: 'silero',
    speechMs,
    longestSpeechMs,
  };
}
