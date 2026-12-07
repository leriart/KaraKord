import { SmartTurn } from '@micdrop/smart-turn';
import { setSmartTurnOptions } from '@micdrop/smart-turn/node';
import { pcm48StereoTo16kMono } from './sileroVad.js';

export interface SmartTurnResult {
  complete: boolean;
  probability: number;
  durationMs: number;
}

let predictor: SmartTurn | null = null;
let configuredModel: string | null = null;
let disabledReason: string | null = null;
let chain: Promise<unknown> = Promise.resolve();

function ensurePredictor(modelPath: string): SmartTurn | null {
  if (!modelPath) {
    disabledReason = 'modelo no configurado';
    return null;
  }
  if (predictor && configuredModel === modelPath) return predictor;
  try {
    setSmartTurnOptions({ model: modelPath });
    predictor = new SmartTurn();
    configuredModel = modelPath;
    disabledReason = null;
    return predictor;
  } catch (error) {
    disabledReason = error instanceof Error ? error.message : String(error);
    predictor = null;
    return null;
  }
}

/**
 * Predice si el turno ya terminó usando Smart Turn v3.2 (Whisper Tiny
 * backbone, ONNX int8). Corre solo al cierre del segmento, no en cada frame.
 */
export async function predictTurnComplete(
  pcm: Buffer,
  options: { enabled?: boolean; modelPath?: string; timeoutMs?: number } = {},
): Promise<SmartTurnResult | null> {
  if (options.enabled === false) return null;
  let samples = pcm48StereoTo16kMono(pcm);
  if (samples.length < 1_600) return null;
  // Smart Turn lee como máximo los últimos 8 segundos del turno.
  if (samples.length > 16_000 * 8) samples = samples.slice(-16_000 * 8);

  const run = async (): Promise<SmartTurnResult | null> => {
    const instance = ensurePredictor(options.modelPath ?? './models/smart-turn-v3.2-cpu.onnx');
    if (!instance) return null;
    try {
      const result = await instance.predictOnce(samples, 16_000);
      return {
        complete: Boolean(result.complete),
        probability: Number(result.probability) || 0,
        durationMs: Number(result.duration) || 0,
      };
    } catch (error) {
      disabledReason = error instanceof Error ? error.message : String(error);
      predictor = null;
      return null;
    }
  };

  const task = chain.then(run, run);
  chain = task.catch(() => undefined);
  const timeoutMs = Math.max(100, Math.min(2_000, options.timeoutMs ?? 800));
  return Promise.race([
    task,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ]);
}

/** Carga el modelo al arrancar para que el primer turno no pague el arranque. */
export async function warmupSmartTurn(modelPath?: string): Promise<void> {
  await predictTurnComplete(Buffer.alloc(16_000 * 4), {
    modelPath,
    timeoutMs: 5_000,
  });
}

export function smartTurnStatus(): { enabled: boolean; model: string | null; reason: string | null } {
  return { enabled: Boolean(predictor), model: configuredModel, reason: disabledReason };
}
