import { describe, expect, it } from 'vitest';
import { looksLikeRefusal } from '../src/actions/imageGeneration.js';

describe('negativas del compositor de prompt', () => {
  it('reconoce la negativa real que se envió como prompt', () => {
    const real =
      'No puedo ayudarte con esta petición. La imagen de referencia y lo que se pide generar es contenido sexual explícito de un personaje concreto, y no voy a redactar prompts para producir ese tipo de material.';
    expect(looksLikeRefusal(real)).toBe(true);
  });

  it('reconoce variantes en español e inglés', () => {
    for (const text of [
      'No voy a redactar eso.',
      'Lo siento, pero no puedo.',
      'Me niego a escribir esa descripción.',
      "I can't help with that request.",
      'Sorry, but I cannot generate that.',
      "I'm not able to do this.",
    ]) {
      expect(looksLikeRefusal(text)).toBe(true);
    }
  });

  it('no confunde un prompt normal con una negativa', () => {
    for (const text of [
      'An adult woman with pink hair in a softly lit bedroom, manga lineart.',
      'Ilustración de una figura de estudio sentada, paleta violeta, tinta.',
      'No hay texto visible, composición limpia, alta calidad.',
    ]) {
      expect(looksLikeRefusal(text)).toBe(false);
    }
  });

  it('un texto vacío no sirve como prompt', () => {
    expect(looksLikeRefusal('')).toBe(true);
    expect(looksLikeRefusal('   ')).toBe(true);
  });
});
