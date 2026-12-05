import { describe, expect, it } from 'vitest';
import { parseResponseEnvelope } from '../src/brain/format.js';

describe('parseResponseEnvelope', () => {
  it('repara comillas sin escapar dentro del texto', () => {
    const raw =
      '{"text":"Sí, ya me quedó claro: dice "hola" y sigue","voice":false,"mention":false,"mentions":[],"reason":"x"}';
    expect(parseResponseEnvelope(raw)).toEqual({
      text: 'Sí, ya me quedó claro: dice "hola" y sigue',
      voice: false,
      mention: false,
      mentions: [],
    });
  });

  it('lee texto y voz', () => {
    expect(parseResponseEnvelope('{"text":"Hola","voice":true}')).toEqual({ text: 'Hola', voice: true, mention: false, mentions: [] });
    expect(parseResponseEnvelope('{"message":"Hola","voice":false}')).toEqual({ text: 'Hola', voice: false, mention: false, mentions: [] });
  });

  it('tolera bloques de código', () => {
    expect(parseResponseEnvelope('\x60\x60\x60json\n{"text":"Hola","voice":false}\n\x60\x60\x60')).toEqual({
      text: 'Hola',
      voice: false,
      mention: false,
      mentions: [],
    });
  });

  it('devuelve null con texto plano', () => {
    expect(parseResponseEnvelope('Hola, ¿qué tal?')).toBeNull();
  });
});
