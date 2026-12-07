import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const DISCORD_SAMPLE_RATE = 48_000;
export const DISCORD_CHANNELS = 2;

/** Acumula PCM s16le y calcula duracion/RMS sin dependencias nativas. */
export class PcmAccumulator {
  private readonly chunks: Buffer[] = [];
  private bytes = 0;

  constructor(
    readonly maxBytes = DISCORD_SAMPLE_RATE * DISCORD_CHANNELS * 2 * 45,
  ) {}

  add(chunk: Buffer): boolean {
    if (this.bytes + chunk.length > this.maxBytes) return false;
    this.chunks.push(chunk);
    this.bytes += chunk.length;
    return true;
  }

  get size(): number {
    return this.bytes;
  }

  get durationMs(): number {
    return Math.round((this.bytes / (DISCORD_SAMPLE_RATE * DISCORD_CHANNELS * 2)) * 1_000);
  }

  get rms(): number {
    if (this.bytes < 2) return 0;
    let sum = 0;
    let samples = 0;
    for (const chunk of this.chunks) {
      const aligned = chunk.length - (chunk.length % 2);
      for (let i = 0; i < aligned; i += 2) {
        const value = chunk.readInt16LE(i) / 32768;
        sum += value * value;
        samples += 1;
      }
    }
    return samples > 0 ? Math.sqrt(sum / samples) : 0;
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks, this.bytes);
  }
}

export function pcmToWav(
  pcm: Buffer,
  sampleRate = DISCORD_SAMPLE_RATE,
  channels = DISCORD_CHANNELS,
): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * 2;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function computeRms(pcm: Buffer): number {
  const accumulator = new PcmAccumulator(Math.max(pcm.length, 2));
  accumulator.add(pcm);
  return accumulator.rms;
}

/**
 * Prepara PCM s16le estéreo para VAD/STT: elimina ruido grave (retumbo,
 * ventiladores) y sube el volumen de micrófonos bajos sin distortar.
 */
export function preprocessPcm(
  pcm: Buffer,
  options: { highPassHz?: number; targetRms?: number; maxGain?: number } = {},
): Buffer {
  if (pcm.length < 4) return Buffer.from(pcm);
  const highPassHz = Math.max(20, Math.min(300, options.highPassHz ?? 90));
  const targetRms = Math.max(0.01, Math.min(0.2, options.targetRms ?? 0.08));
  const maxGain = Math.max(1, Math.min(8, options.maxGain ?? 5));
  const alpha = Math.exp((-2 * Math.PI * highPassHz) / DISCORD_SAMPLE_RATE);
  const filtered = Buffer.alloc(pcm.length);
  const previousInput = [0, 0];
  const previousOutput = [0, 0];
  let sumSquares = 0;
  let samples = 0;

  for (let offset = 0; offset + 3 < pcm.length; offset += 4) {
    for (let channel = 0; channel < 2; channel += 1) {
      const index = offset + channel * 2;
      const input = pcm.readInt16LE(index) / 32768;
      const output = input - previousInput[channel] + alpha * previousOutput[channel];
      previousInput[channel] = input;
      previousOutput[channel] = output;
      const clipped = Math.max(-1, Math.min(1, output));
      filtered.writeInt16LE(Math.round(clipped * 32767), index);
      sumSquares += clipped * clipped;
      samples += 1;
    }
  }

  if (samples === 0) return filtered;
  const rms = Math.sqrt(sumSquares / samples);
  const gain = rms > 0 ? Math.max(1, Math.min(maxGain, targetRms / rms)) : 1;
  if (gain === 1) return filtered;

  for (let offset = 0; offset + 3 < filtered.length; offset += 4) {
    for (let channel = 0; channel < 2; channel += 1) {
      const index = offset + channel * 2;
      const value = (filtered.readInt16LE(index) / 32768) * gain;
      const clipped = Math.max(-1, Math.min(1, value));
      filtered.writeInt16LE(Math.round(clipped * 32767), index);
    }
  }
  return filtered;
}

export async function writeWav(
  path: string,
  pcm: Buffer,
  sampleRate = DISCORD_SAMPLE_RATE,
  channels = DISCORD_CHANNELS,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, pcmToWav(pcm, sampleRate, channels));
}

export interface SpeechDetection {
  speech: boolean;
  durationMs: number;
  rms: number;
  activeRatio: number;
  reason?: string;
  /** Estimación del ruido de fondo del clip. */
  noiseFloor?: number;
  /** Umbral adaptativo usado para separar voz de ruido. */
  threshold?: number;
  /** Motor que tomó la decisión: RMS propio o Silero. */
  provider?: 'rms' | 'silero';
  /** Milisegundos de voz detectados. */
  speechMs?: number;
  /** Duración del segmento de voz más largo. */
  longestSpeechMs?: number;
}

export function detectSpeech(
  accumulator: PcmAccumulator,
  options: {
    minRms?: number;
    minDurationMs?: number;
    minSpeechRatio?: number;
  } = {},
): SpeechDetection {
  const durationMs = accumulator.durationMs;
  const rms = accumulator.rms;
  const minRms = options.minRms ?? 0.012;
  // 300 ms permite frases cortas como "KaraKord, ¿me escuchas?"; el RMS sigue
  // filtrando ruido de fondo.
  const minDurationMs = options.minDurationMs ?? 300;
  const minSpeechRatio = options.minSpeechRatio ?? 0.12;
  const pcm = accumulator.toBuffer();
  const frameBytes = Math.max(2, Math.round((DISCORD_SAMPLE_RATE * DISCORD_CHANNELS * 2 * 20) / 1_000));
  const frameEnergies: number[] = [];
  let totalFrames = 0;
  for (let offset = 0; offset + 2 <= pcm.length; offset += frameBytes) {
    const end = Math.min(offset + frameBytes, pcm.length);
    let sum = 0;
    let samples = 0;
    for (let index = offset; index + 1 < end; index += 2) {
      const value = pcm.readInt16LE(index) / 32768;
      sum += value * value;
      samples += 1;
    }
    if (samples === 0) continue;
    totalFrames += 1;
    frameEnergies.push(Math.sqrt(sum / samples));
  }
  // Puerta de ruido adaptativa: el percentil bajo estima el fondo de la
  // habitación. Así un micrófono bajo no se confunde con silencio, pero un
  // ventilador o un golpe no se convierten en una frase.
  const sorted = [...frameEnergies].sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor(Math.max(0, sorted.length - 1) * 0.1)] ?? 0;
  const threshold = Math.max(0.004, Math.min(minRms, noiseFloor * 2 + 0.002));
  let activeFrames = 0;
  for (const energy of frameEnergies) {
    if (energy >= threshold) activeFrames += 1;
  }
  const activeRatio = totalFrames > 0 ? activeFrames / totalFrames : 0;
  if (durationMs < minDurationMs) {
    return { speech: false, durationMs, rms, activeRatio, reason: 'muy corto', noiseFloor, threshold };
  }
  if (rms < threshold) {
    return { speech: false, durationMs, rms, activeRatio, reason: 'silencio', noiseFloor, threshold };
  }
  // Un pico corto de ruido no debe parecer una frase: exigimos que una parte
  // razonable del audio tenga energía de voz, no solo el promedio global.
  if (activeRatio < minSpeechRatio) {
    return { speech: false, durationMs, rms, activeRatio, reason: 'ruido', noiseFloor, threshold };
  }
  return { speech: true, durationMs, rms, activeRatio, noiseFloor, threshold };
}

export function shouldBargeIn(options: {
  enabled: boolean;
  speakingUserId: string;
  botUserId?: string;
  playerPlaying: boolean;
}): boolean {
  if (!options.enabled || !options.playerPlaying) return false;
  return options.speakingUserId !== options.botUserId;
}
