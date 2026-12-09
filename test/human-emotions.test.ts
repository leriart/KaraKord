import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import {
  EmotionService,
  detectEmotionSignals,
  emotionLabel,
  signalDelta,
  type EmotionSignal,
} from '../src/human/emotions.js';

let env: TestEnv;

beforeEach(() => {
  env = createTestEnv();
});

afterEach(() => {
  env?.cleanup();
});

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

describe('etiquetas y deltas emocionales', () => {
  it('traduce valencia y activación a etiquetas estables', () => {
    expect(emotionLabel(0.8, 0.9)).toBe('entusiasmada');
    expect(emotionLabel(0.5, 0.2)).toBe('contenta');
    expect(emotionLabel(0, 0.5)).toBe('tranquila');
    expect(emotionLabel(-0.5, 0.8)).toBe('molesta');
    expect(emotionLabel(-0.5, 0.3)).toBe('dolida');
    expect(emotionLabel(-0.1, 0.7)).toBe('preocupada');
    expect(emotionLabel(0, 0.2)).toBe('cansada');
    expect(emotionLabel(-0.06, 0.35)).toBe('aburrida');
  });

  it('mantiene deltas pequeños y acotados', () => {
    const signals: EmotionSignal[] = [
      'praise',
      'thanks',
      'affection',
      'joke',
      'insult',
      'ignored',
      'conflict',
      'sad_news',
      'good_news',
      'boredom',
    ];
    for (const signal of signals) {
      const delta = signalDelta(signal);
      expect(Math.abs(delta.valenceDelta)).toBeLessThanOrEqual(0.25);
      expect(Number.isFinite(delta.arousalDelta)).toBe(true);
    }
  });
});

describe('detección de señales', () => {
  it('detecta elogios, agradecimiento y bromas', () => {
    const signals = detectEmotionSignals('gracias, eres la mejor, me haces reír jaja');
    expect(signals).toContain('thanks');
    expect(signals).toContain('praise');
    expect(signals).toContain('joke');
  });

  it('detecta insultos y conflicto', () => {
    const signals = detectEmotionSignals('eres una idiota, no tienes razón');
    expect(signals).toContain('insult');
    expect(signals).toContain('conflict');
  });

  it('entiende inglés básico y no dispara con texto neutro', () => {
    expect(detectEmotionSignals("thanks, you're great")).toEqual(
      expect.arrayContaining(['thanks', 'praise']),
    );
    expect(detectEmotionSignals('¿qué hora es?')).toEqual([]);
    expect(detectEmotionSignals('')).toEqual([]);
  });
});

describe('EmotionService', () => {
  it('decae hacia neutro y respeta el suelo de valencia', () => {
    const emotions = new EmotionService(env.db);
    for (let i = 0; i < 20; i += 1) {
      emotions.applySignals(['insult'], '', 'alguien se pasó', T0);
    }
    const angry = emotions.get('', T0);
    expect(angry.valence).toBeGreaterThanOrEqual(-0.6);
    expect(angry.valence).toBeLessThan(-0.5);
    expect(angry.label).toBe('molesta');

    const later = emotions.get('', T0 + 24 * 3_600_000);
    expect(Math.abs(later.valence)).toBeLessThan(0.05);
    expect(Math.abs(later.arousal - 0.5)).toBeLessThan(0.05);
    expect(later.label).toBe('tranquila');
  });

  it('separa ámbitos: global y servidor', () => {
    const emotions = new EmotionService(env.db);
    emotions.applySignals(['praise'], 'g1', undefined, T0);
    expect(emotions.get('', T0).valence).toBe(0);
    expect(emotions.get('g1', T0).valence).toBeGreaterThan(0.1);
    emotions.reset('g1');
    expect(emotions.get('g1', T0).valence).toBe(0);
  });

  it('limpia menciones e IDs de la causa y la trunca', () => {
    const emotions = new EmotionService(env.db);
    const state = emotions.apply(
      {
        valenceDelta: -0.2,
        cause: 'me lo dijo <@123456789012345678> con el id 987654321098765432',
      },
      T0,
    );
    expect(state.cause).toBeDefined();
    expect(state.cause).not.toContain('<@');
    expect(state.cause).not.toMatch(/\d{17,20}/);
    expect(state.cause).toBe('me lo dijo con el id');

    const long = emotions.apply(
      { valenceDelta: 0.1, cause: 'a'.repeat(400) },
      T0,
    );
    expect(long.cause?.length).toBeLessThanOrEqual(160);
  });

  it('describe en tono neutro o con contención sin manipular', () => {
    const emotions = new EmotionService(env.db);
    expect(emotions.describe('', T0)).toBe('');

    emotions.applySignals(['praise'], '', undefined, T0);
    expect(emotions.describe('', T0)).toMatch(/ánimo|contenta/);

    emotions.reset('');
    emotions.applySignals(['insult'], '', undefined, T0);
    const negative = emotions.describe('', T0);
    expect(negative).toContain('sin atacar');

    emotions.reset('');
    expect(emotions.describe('', T0)).toBe('');
  });
});
