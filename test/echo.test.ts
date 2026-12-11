import { describe, expect, it } from 'vitest';
import { asksToRepeatQuery, isLikelyEcho } from '../src/voice/echo.js';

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

  it('detecta el eco medido desde el fin de la reproducción', () => {
    // La ventana se ancla al audio terminado, no a la síntesis.
    expect(
      isLikelyEcho('La verdad es que no lo sé.', 'La verdad es que no lo sé.', 200),
    ).toBe(true);
    expect(
      isLikelyEcho('La verdad es que no lo sé.', 'La verdad es que no lo sé.', 6_000),
    ).toBe(false);
  });
});

describe('peticiones de repetir', () => {
  it('reconoce las formas habituales, con acentos y mayúsculas', () => {
    expect(asksToRepeatQuery('repítelo')).toBe(true);
    expect(asksToRepeatQuery('Repiteme eso, por favor.')).toBe(true);
    expect(asksToRepeatQuery('OTRA VEZ, NO TE OÍ')).toBe(true);
    expect(asksToRepeatQuery('dilo de nuevo, no te escuché')).toBe(true);
    expect(asksToRepeatQuery('no entendí nada')).toBe(true);
    expect(asksToRepeatQuery('repite conmigo')).toBe(true);
  });

  it('no confunde una negación con una petición', () => {
    expect(asksToRepeatQuery('no lo repitas')).toBe(false);
    expect(asksToRepeatQuery('mejor no me lo repitas ahora')).toBe(false);
  });
});
