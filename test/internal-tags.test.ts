import { describe, expect, it } from 'vitest';
import { stripInternalTags } from '../src/util/humanity.js';

describe('etiquetas internas fuera del chat', () => {
  it('quita el aviso de permiso del owner y su motivo', () => {
    const raw =
      '[KaraKord] Necesito tu permiso: ¿Le mando un mensaje por MD a Diego retomando la posada?\nMotivo: pulso de iniciativa';
    expect(stripInternalTags(raw)).toBe(
      '¿Le mando un mensaje por MD a Diego retomando la posada?',
    );
  });

  it('deja intacto un mensaje normal', () => {
    const normal = 'Motivo: te lo cuento luego, ahora ando corriendo.';
    expect(stripInternalTags(normal)).toBe(normal);
  });

  it('no toca corchetes que no son la etiqueta', () => {
    expect(stripInternalTags('[foto] mira esto')).toBe('[foto] mira esto');
  });
});
