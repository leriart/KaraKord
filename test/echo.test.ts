import { describe, expect, it } from 'vitest';
import { isLikelyEcho } from '../src/voice/echo.js';

describe('echo guard', () => {
  it('detecta el eco del propio TTS', () => {
    expect(
      isLikelyEcho(
        'claro que sí, te estaba esperando',
        'Claro que sí, te estaba esperando.',
        800,
      ),
    ).toBe(true);
  });

  it('no descarta una respuesta humana distinta', () => {
    expect(
      isLikelyEcho('no, eso no es lo que dije', 'Claro que sí, te estaba esperando.', 800),
    ).toBe(false);
    expect(isLikelyEcho('hola', 'hola', 100)).toBe(false);
  });

  it('ignora textos viejos', () => {
    expect(isLikelyEcho('claro que sí', 'claro que sí', 5_000)).toBe(false);
  });
});
