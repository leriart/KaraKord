import { describe, expect, it } from 'vitest';
import { looksLikeRedoRequest } from '../src/agent/service.js';

describe('detección de «rehacer esta imagen»', () => {
  it('reconoce las formas reales de pedirlo', () => {
    for (const text of [
      'Neisa, puedes rehacer esta imagen, pero con un micro bikini',
      'hazlo otra vez pero rehaz la misma imagen',
      'cambiale el color del pelo',
      'ponle una falda azul',
      'quiero otra versión de esta imagen',
      'edita el dibujo anterior',
      'retoca la cara',
    ]) {
      expect(looksLikeRedoRequest(text)).toBe(true);
    }
  });

  it('no confunde un dibujo nuevo con una corrección', () => {
    for (const text of [
      'dibújame un gato astronauta',
      'quiero una ilustración de una ciudad lluviosa',
      'hazme un retrato de perfil',
    ]) {
      expect(looksLikeRedoRequest(text)).toBe(false);
    }
  });
});
