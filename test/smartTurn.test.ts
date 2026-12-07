import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { predictTurnComplete, smartTurnStatus } from '../src/voice/smartTurn.js';

const modelPath = './models/smart-turn-v3.2-cpu.onnx';

function tonePcm(seconds: number): Buffer {
  const frames = Math.round(48_000 * seconds);
  const pcm = Buffer.alloc(frames * 4);
  for (let frame = 0; frame < frames; frame += 1) {
    const value = Math.round(2000 * Math.sin((2 * Math.PI * 220 * frame) / 48_000));
    pcm.writeInt16LE(value, frame * 4);
    pcm.writeInt16LE(value, frame * 4 + 2);
  }
  return pcm;
}

describe('Smart Turn', () => {
  it.skipIf(!existsSync(modelPath))('devuelve una probabilidad de fin de turno', async () => {
    const result = await predictTurnComplete(tonePcm(1.5), { modelPath, timeoutMs: 2_000 });
    expect(result).not.toBeNull();
    expect(result?.probability).toBeGreaterThanOrEqual(0);
    expect(result?.probability).toBeLessThanOrEqual(1);
    expect(smartTurnStatus().model).toBe(modelPath);
  });
});
