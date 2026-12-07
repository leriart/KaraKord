import { describe, expect, it } from 'vitest';
import { splitConsecutiveMessages } from '../src/actions/responder.js';

describe('mensajes consecutivos', () => {
  it('separa por [[split]] y limita a tres mensajes', () => {
    expect(splitConsecutiveMessages('hola')).toEqual([]);
    expect(splitConsecutiveMessages('hola [[split]] qué tal')).toEqual(['hola', 'qué tal']);
    expect(splitConsecutiveMessages('uno [[split]] dos [[split]] tres [[split]] cuatro')).toEqual([
      'uno',
      'dos',
      'tres\ncuatro',
    ]);
    expect(splitConsecutiveMessages('Hola, ¿qué tal?\n\nYo bien, aquí ando.')).toEqual([
      'Hola, ¿qué tal?',
      'Yo bien, aquí ando.',
    ]);
    expect(splitConsecutiveMessages('Una lista:\n\n- uno\n- dos')).toEqual([]);
  });
});
