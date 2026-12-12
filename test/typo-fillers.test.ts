import { describe, expect, it } from 'vitest';
import { maybeTypo } from '../src/util/text.js';

describe('erratas medidas', () => {
  it('cambia una palabra y devuelve la corrección', () => {
    const original = 'Esto es una frase larga con palabras suficientes para probar el invento';
    const result = maybeTypo(original, { chance: 1, rng: () => 0.5, force: true });
    expect(result.corrected).toBeTruthy();
    expect(result.text).not.toBe(original);
    expect(original).toContain(result.corrected as string);
  });

  it('no toca URLs ni palabras cortas', () => {
    const text = 'mira https://ejemplo.com/ruta/larga ahora';
    const result = maybeTypo(text, { chance: 1, rng: () => 0.5, force: true });
    expect(result.text).toContain('https://ejemplo.com/ruta/larga');
  });

  it('sin suerte no cambia nada', () => {
    const text = 'Esto es una frase larga con palabras suficientes para probar';
    const result = maybeTypo(text, { chance: 0, rng: () => 0.5, force: true });
    expect(result.text).toBe(text);
    expect(result.corrected).toBeUndefined();
  });
});
