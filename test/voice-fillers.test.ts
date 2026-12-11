import { describe, expect, it } from 'vitest';
import { VOICE_FILLERS, pickFiller } from '../src/voice/manager.js';

describe('muletillas de espera en voz', () => {
  it('hay al menos 14 expresiones y ninguna repetida', () => {
    expect(VOICE_FILLERS.length).toBeGreaterThanOrEqual(14);
    expect(new Set(VOICE_FILLERS).size).toBe(VOICE_FILLERS.length);
  });

  it('no repite la última muletilla', () => {
    for (let i = 0; i < 200; i += 1) {
      const last = VOICE_FILLERS[i % VOICE_FILLERS.length];
      expect(pickFiller(last)).not.toBe(last);
    }
  });

  it('siempre devuelve una frase del conjunto', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(VOICE_FILLERS).toContain(pickFiller());
    }
  });
});
