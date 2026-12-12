import { describe, expect, it } from 'vitest';
import { createTestEnv } from './helpers/env.js';

describe('fichas de personajes', () => {
  it('guarda complexión y rasgos, y los devuelve por nombre', () => {
    const env = createTestEnv();
    try {
      env.memory.saveCharacter({
        scope: 'dm:1',
        name: 'Mili',
        traits: 'rellenita, muslos gruesos, busto grande, pelo negro largo',
        aliases: ['Mili-chi'],
      });
      const found = env.memory.getCharacter('dm:1', 'mili');
      expect(found?.traits).toContain('muslos gruesos');
      expect(found?.aliases).toEqual(['Mili-chi']);
    } finally {
      env.cleanup();
    }
  });

  it('actualiza la ficha existente en vez de duplicarla', () => {
    const env = createTestEnv();
    try {
      env.memory.saveCharacter({ scope: 'guild:9', name: 'Kai', traits: 'delgado' });
      env.memory.saveCharacter({ scope: 'guild:9', name: 'Kai', traits: 'delgado, alto, pelo rojo' });
      const list = env.memory.listCharacters('guild:9');
      expect(list).toHaveLength(1);
      expect(list[0]?.traits).toContain('pelo rojo');
    } finally {
      env.cleanup();
    }
  });

  it('encuentra personajes nombrados en el encargo, sin confundir con otras palabras', () => {
    const env = createTestEnv();
    try {
      env.memory.saveCharacter({ scope: 'guild:9', name: 'Mili', traits: 'rellenita' });
      env.memory.saveCharacter({ scope: 'guild:9', name: 'Ana', traits: 'alta' });
      const hit = env.memory.charactersInText('guild:9', 'dibuja a mili en la playa');
      expect(hit.map((item) => item.name)).toEqual(['Mili']);
      // «analizar» contiene «ana» pero no es el personaje.
      expect(env.memory.charactersInText('guild:9', 'vamos a analizar eso')).toHaveLength(0);
    } finally {
      env.cleanup();
    }
  });

  it('no mezcla lo de un MD con lo de un servidor', () => {
    const env = createTestEnv();
    try {
      env.memory.saveCharacter({ scope: 'dm:1', name: 'Mili', traits: 'secreto' });
      expect(env.memory.listCharacters('guild:9')).toHaveLength(0);
    } finally {
      env.cleanup();
    }
  });
});
