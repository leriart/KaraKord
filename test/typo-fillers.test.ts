import { describe, expect, it } from 'vitest';
import { pickTextFiller, TEXT_FILLERS } from '../src/human/textFillers.js';
import { maybeTypo } from '../src/util/text.js';

describe('muletillas de texto', () => {
  it('son cortas y no frases completas', () => {
    for (const filler of TEXT_FILLERS) {
      expect(filler.length).toBeLessThanOrEqual(12);
      expect(filler.split(' ').length).toBeLessThanOrEqual(2);
    }
    expect(TEXT_FILLERS).toContain('Mmm…');
  });

  it('elige una del conjunto', () => {
    const filler = pickTextFiller(() => 0.5);
    expect(TEXT_FILLERS).toContain(filler);
  });
});

describe('erratas medidas', () => {
  it('cambia una palabra y devuelve la corrección', () => {
    const original = 'Esto es una frase larga con palabras suficientes para probar el invento';
    const result = maybeTypo(original, { chance: 1, rng: () => 0.5 });
    expect(result.corrected).toBeTruthy();
    expect(result.text).not.toBe(original);
    expect(original).toContain(result.corrected as string);
  });

  it('no toca URLs ni palabras cortas', () => {
    const text = 'mira https://ejemplo.com/ruta/larga ahora';
    const result = maybeTypo(text, { chance: 1, rng: () => 0.5 });
    // La URL queda intacta; solo podría cambiar la palabra suelta.
    expect(result.text).toContain('https://ejemplo.com/ruta/larga');
  });

  it('sin suerte no cambia nada', () => {
    const text = 'Esto es una frase larga con palabras suficientes para probar';
    const result = maybeTypo(text, { chance: 0, rng: () => 0.5 });
    expect(result.text).toBe(text);
    expect(result.corrected).toBeUndefined();
  });
});
