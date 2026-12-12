import { describe, expect, it } from 'vitest';
import { looksLikeRedoRequest } from '../src/agent/service.js';

describe('rehacer solo cuando se pide con palabras', () => {
  it('detecta la petición explícita', () => {
    for (const text of [
      'rehaz esta imagen con un micro bikini',
      'cambiale el color del pelo',
      'ponle una falda azul',
      'quiero otra versión de esta imagen',
      'retoca la cara',
    ]) {
      expect(looksLikeRedoRequest(text)).toBe(true);
    }
  });

  it('un encargo nuevo no se considera corrección', () => {
    for (const text of [
      'dibújame un gato astronauta',
      'quiero una ilustración de una ciudad lluviosa',
      'hazme un retrato de perfil',
      'una chica con pelo rojo en un estudio',
    ]) {
      expect(looksLikeRedoRequest(text)).toBe(false);
    }
  });
});
