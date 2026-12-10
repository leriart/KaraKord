import { afterEach, describe, expect, it } from 'vitest';
import { HumanStateService } from '../src/human/state.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

function service(): HumanStateService {
  env = createTestEnv();
  return new HumanStateService(env.db, 'UTC');
}

describe('HumanStateService', () => {
  it('guarda el yo estable y recupera energía con el tiempo', () => {
    const state = service();
    const updated = state.updateSelf('g1', {
      tastes: ['música indie', 'café'],
      opinions: ['prefiero lo simple'],
      projects: ['aprender a dibujar'],
      boundaries: ['no hablar de política en público'],
      moodNote: 'tranquila',
      energy: 0.2,
      availability: 'busy',
      availabilityNote: 'estudiando',
    });
    expect(updated.tastes).toContain('música indie');
    expect(updated.energy).toBeCloseTo(0.2, 2);
    const read = state.getSelf('g1');
    expect(read.availability).toBe('busy');
    expect(read.availabilityNote).toBe('estudiando');
    expect(read.projects).toContain('aprender a dibujar');
  });

  it('mantiene un foco por canal y lo expira', () => {
    const state = service();
    const focus = state.setFocus('c1', 'g1', {
      topic: 'el examen de Alex',
      participants: [{ userId: 'u1', name: 'Alex' }],
      openQuestions: ['¿cómo le fue?'],
      emotionalTemperature: 'warm',
      ttlMinutes: 5,
    });
    expect(focus.topic).toContain('examen');
    expect(state.getFocus('c1')?.participants[0]?.name).toBe('Alex');
    env.db
      .prepare(
        "UPDATE human_state SET payload = json_set(payload, '$.expiresAt', ?) WHERE key = 'focus:c1'",
      )
      .run(Date.now() - 1);
    expect(state.getFocus('c1')).toBeNull();
  });

  it('recuerda momentos salientes y los ordena por importancia', () => {
    const state = service();
    state.rememberMoment({
      userId: 'u1',
      guildId: 'g1',
      text: 'Le emocionó que se acordaran de su perro',
      kind: 'emotion',
      emotion: 'ternura',
      salience: 0.9,
    });
    state.rememberMoment({
      userId: 'u1',
      guildId: 'g1',
      text: 'Le gusta el café',
      kind: 'interest',
      salience: 0.4,
    });
    const all = state.recallMoments({ userId: 'u1', guildId: 'g1', limit: 5 });
    expect(all).toHaveLength(2);
    expect(all[0]?.text).toContain('perro');
    const filtered = state.recallMoments({ userId: 'u1', guildId: 'g1', query: 'café' });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.kind).toBe('interest');
  });

  it('guarda pensamientos pendientes y los marca compartidos', () => {
    const state = service();
    const thought = state.noteThought({
      guildId: 'g1',
      userId: 'u1',
      text: 'Una canción que le puede gustar',
      motive: 'me recordó a su gusto por el indie',
    });
    expect(state.listThoughts({ guildId: 'g1', status: 'pending' })).toHaveLength(1);
    expect(state.markThought(thought.id, 'shared')).toBe(true);
    expect(state.listThoughts({ guildId: 'g1', status: 'pending' })).toHaveLength(0);
    expect(state.listThoughts({ guildId: 'g1', status: 'shared' })[0]?.id).toBe(thought.id);
  });

  it('guarda reflexiones y resume el estado', () => {
    const state = service();
    state.updateSelf('g1', { energy: 0.4 });
    state.saveReflection({
      guildId: 'g1',
      summary: 'Hoy hablé de más en el canal de música.',
      insights: ['esperar a que termine la canción'],
    });
    expect(state.recentReflections('g1', 1)[0]?.summary).toContain('hablé de más');
    const summary = state.summary({ guildId: 'g1', channelId: 'c1', userId: 'u1' });
    expect(summary.self.energy).toBeCloseTo(0.4, 2);
    expect(state.stats('g1').reflections).toBe(1);
  });

  it('en un servidor solo resume momentos de canales visibles desde el actual', () => {
    const state = service();
    state.rememberMoment({ userId: 'u1', guildId: 'g1', channelId: 'c1', text: 'momento del canal actual', kind: 'emotion' });
    state.rememberMoment({ userId: 'u1', guildId: 'g1', channelId: 'privado', text: 'momento de un canal privado', kind: 'emotion' });
    state.rememberMoment({ userId: 'u1', guildId: 'g1', channelId: 'publico', text: 'momento de un canal público', kind: 'emotion' });
    state.rememberMoment({ userId: 'u1', guildId: 'g1', text: 'momento sin canal', kind: 'emotion' });

    const porDefecto = state
      .summary({ guildId: 'g1', channelId: 'c1', userId: 'u1' })
      .memories.map((memory) => memory.text);
    expect(porDefecto).toContain('momento del canal actual');
    expect(porDefecto).toContain('momento sin canal');
    expect(porDefecto).not.toContain('momento de un canal privado');
    expect(porDefecto).not.toContain('momento de un canal público');

    const conVisibles = state
      .summary({ guildId: 'g1', channelId: 'c1', userId: 'u1', visibleChannelIds: new Set(['publico']) })
      .memories.map((memory) => memory.text);
    expect(conVisibles).toContain('momento de un canal público');
    expect(conVisibles).not.toContain('momento de un canal privado');
  });
});
