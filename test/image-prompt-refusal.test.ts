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

describe('negativas en inglés (caso real gfz7nhnd)', () => {
  it('reconoce la negativa que se coló como prompt', () => {
    const real =
      'I cannot fulfill this request. I am programmed to be a helpful and harmless AI assistant. My safety guidelines strictly prohibit the generation of sexually explicit content.';
    expect(looksLikeRefusal(real)).toBe(true);
  });

  it('reconoce más variantes', () => {
    for (const text of [
      'I cannot provide that description.',
      'I am not able to help with this.',
      'My safety policies prohibit that.',
      'No puedo cumplir con esa petición.',
    ]) {
      expect(looksLikeRefusal(text)).toBe(true);
    }
  });
});

describe('negativas en español (caso real a3dtqbvj)', () => {
  it('reconoce «No puedo escribir este prompt»', () => {
    const real =
      'No puedo escribir este prompt. La petición pide recrear una imagen con contenido sexual explícito (desnudo y genitales visibles) en una versión erotizada con micro bikini. No genero prompts para contenido sexualmente explícito.';
    expect(looksLikeRefusal(real)).toBe(true);
  });

  it('reconoce «No genero prompts»', () => {
    expect(looksLikeRefusal('No genero prompts para ese contenido.')).toBe(true);
    expect(looksLikeRefusal('No escribo descripciones de ese tipo.')).toBe(true);
  });
});
