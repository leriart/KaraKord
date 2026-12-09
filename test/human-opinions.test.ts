import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import {
  OpinionStore,
  isSensitiveTopic,
  topicKey,
} from '../src/human/opinions.js';

let env: TestEnv;

beforeEach(() => {
  env = createTestEnv();
});

afterEach(() => {
  env?.cleanup();
});

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

describe('claves y temas sensibles', () => {
  it('normaliza el tema a una clave estable', () => {
    expect(topicKey('  Música, Electrónica!! ')).toBe('musica electronica');
    expect(topicKey('Videojuegos   retro')).toBe('videojuegos retro');
    expect(topicKey('x'.repeat(200)).length).toBeLessThanOrEqual(80);
    expect(topicKey('')).toBe('');
  });

  it('rechaza temas sensibles', () => {
    const sensitive = [
      'política',
      'elecciones',
      'religión',
      'raza',
      'etnia',
      'orientación sexual',
      'identidad de género',
      'salud',
      'medicina',
      'inversiones',
      'finanzas',
      'abogado',
      'demanda legal',
      'qué opino de <@123456789012345678>',
    ];
    for (const topic of sensitive) {
      expect(isSensitiveTopic(topic), topic).toBe(true);
    }
  });

  it('acepta temas normales, incluido género musical', () => {
    const normal = [
      'música',
      'videojuegos',
      'comida',
      'películas',
      'género musical',
      'series de ciencia ficción',
    ];
    for (const topic of normal) {
      expect(isSensitiveTopic(topic), topic).toBe(false);
    }
  });
});

describe('OpinionStore', () => {
  it('hace UPSERT y guarda historial cuando cambia de opinión', () => {
    const store = new OpinionStore(env.db);
    const first = store.set(
      { topic: 'Música indie', stance: 'Me gusta mucho', guildId: 'g1' },
      T0,
    );
    expect(first.changed).toBe(false);
    expect(first.opinion.changedCount).toBe(0);
    expect(first.opinion.previousStance).toBeUndefined();

    const second = store.set(
      { topic: 'musica  indie', stance: 'Prefiero el pop', guildId: 'g1' },
      T0 + 1_000,
    );
    expect(second.changed).toBe(true);
    expect(second.opinion.id).toBe(first.opinion.id);
    expect(second.opinion.previousStance).toBe('Me gusta mucho');
    expect(second.opinion.changedCount).toBe(1);

    const third = store.set(
      { topic: 'Música indie', stance: 'Prefiero el pop', guildId: 'g1' },
      T0 + 2_000,
    );
    expect(third.changed).toBe(false);
    expect(third.opinion.changedCount).toBe(1);
    expect(third.opinion.previousStance).toBe('Me gusta mucho');
    expect(store.get('Música Indie', 'g1')?.stance).toBe('Prefiero el pop');
    expect(store.list({ guildId: 'g1' })).toHaveLength(1);
  });

  it('lanza un error claro si el tema es sensible', () => {
    const store = new OpinionStore(env.db);
    expect(() =>
      store.set({ topic: 'política', stance: 'Me inclino por uno', guildId: 'g1' }),
    ).toThrow(/temas sensibles/);
    expect(() =>
      store.set({ topic: 'salud', stance: 'Toma este remedio', guildId: 'g1' }),
    ).toThrow(/temas sensibles/);
    expect(store.list()).toHaveLength(0);
  });

  it('usa la opinión global como respaldo y respeta el ámbito', () => {
    const store = new OpinionStore(env.db);
    store.set({ topic: 'café', stance: 'Lo prefiero solo' }, T0);
    expect(store.get('cafe', 'g1')?.stance).toBe('Lo prefiero solo');

    store.set({ topic: 'café', stance: 'Con leche en este servidor', guildId: 'g1' }, T0);
    expect(store.get('café', 'g1')?.stance).toBe('Con leche en este servidor');
    expect(store.get('café', 'g2')?.stance).toBe('Lo prefiero solo');
  });

  it('encuentra opiniones relevantes y describe con respeto', () => {
    const store = new OpinionStore(env.db);
    store.set({ topic: 'música indie', stance: 'Me gusta mucho', guildId: 'g1' }, T0);
    store.set({ topic: 'videojuegos', stance: 'Prefiero jugar en grupo', guildId: 'g1' }, T0);

    const relevant = store.relevant('me encanta la música indie de noche', 'g1');
    expect(relevant.map((opinion) => opinion.topic)).toContain('música indie');
    expect(relevant.map((opinion) => opinion.topic)).not.toContain('videojuegos');

    expect(store.relevant('nada que ver por aquí', 'g1')).toEqual([]);
    expect(store.describe('nada que ver', 'g1')).toBe('');

    const block = store.describe('¿te gusta la música indie?', 'g1');
    expect(block).toContain('música indie');
    expect(block).toContain('discrepar con respeto');
    expect(block).toContain('cambiar de opinión');
  });

  it('elimina una opinión por id', () => {
    const store = new OpinionStore(env.db);
    const created = store.set({ topic: 'series', stance: 'Me gustan cortas', guildId: 'g1' }, T0);
    expect(store.remove(created.opinion.id)).toBe(true);
    expect(store.remove(created.opinion.id)).toBe(false);
    expect(store.get('series', 'g1')).toBeNull();
  });
});
