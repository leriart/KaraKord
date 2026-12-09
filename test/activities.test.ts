import { afterEach, describe, expect, it } from 'vitest';
import { ActivityService } from '../src/community/activities.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

const ALEX = '111111111111111111';
const ANA = '222222222222222222';
const GUILD = 'guild-1';
const CHANNEL = 'channel-1';
const DAY = 24 * 60 * 60_000;

let env: TestEnv;
afterEach(() => env?.cleanup());

function setup() {
  env = createTestEnv();
  return { env, activities: new ActivityService(env.db) };
}

describe('ActivityService', () => {
  it('inicia, lista y cierra una actividad', () => {
    const { activities } = setup();
    const activity = activities.start({
      guildId: GUILD,
      channelId: CHANNEL,
      kind: 'game',
      title: 'Ajedrez rápido',
      startedBy: ALEX,
    });
    expect(activity.status).toBe('open');
    expect(activity.state).toEqual({});
    expect(activities.get(activity.id)?.title).toBe('Ajedrez rápido');
    expect(activities.listOpen({ guildId: GUILD })).toHaveLength(1);

    const closed = activities.close(activity.id);
    expect(closed?.status).toBe('closed');
    expect(activities.listOpen({ guildId: GUILD })).toHaveLength(0);
  });

  it('exige servidor y canal válidos', () => {
    const { activities } = setup();
    expect(() =>
      activities.start({ guildId: '', channelId: CHANNEL, kind: 'plan', title: 'Plan' }),
    ).toThrow(/guildId/);
    expect(() =>
      activities.start({ guildId: GUILD, channelId: '', kind: 'plan', title: 'Plan' }),
    ).toThrow(/channelId/);
  });

  it('limita a cinco actividades abiertas por servidor', () => {
    const { activities } = setup();
    for (let index = 0; index < 5; index += 1) {
      activities.start({
        guildId: GUILD,
        channelId: CHANNEL,
        kind: 'challenge',
        title: `Reto ${index}`,
      });
    }
    expect(() =>
      activities.start({
        guildId: GUILD,
        channelId: CHANNEL,
        kind: 'challenge',
        title: 'Reto de más',
      }),
    ).toThrow(/5 actividades abiertas/);
  });

  it('ignora las vencidas y las cierra por vencimiento', () => {
    const { activities } = setup();
    const now = Date.UTC(2026, 0, 1, 12);
    const activity = activities.start(
      {
        guildId: GUILD,
        channelId: CHANNEL,
        kind: 'question',
        title: '¿Qué comemos?',
        closesAt: now + 60_000,
      },
      now,
    );
    expect(activities.listOpen({ guildId: GUILD }, now)).toHaveLength(1);
    expect(activities.listOpen({ guildId: GUILD }, now + DAY)).toHaveLength(0);
    expect(activities.closeExpired(now + DAY)).toBe(1);
    expect(activities.get(activity.id)?.status).toBe('closed');
  });

  it('rechaza un estado demasiado grande', () => {
    const { activities } = setup();
    expect(() =>
      activities.start({
        guildId: GUILD,
        channelId: CHANNEL,
        kind: 'plan',
        title: 'Plan enorme',
        state: { notas: 'x'.repeat(4_200) },
      }),
    ).toThrow(/state demasiado grande/);
  });

  it('mezcla el estado al actualizar y recorta el título', () => {
    const { activities } = setup();
    const activity = activities.start({
      guildId: GUILD,
      channelId: CHANNEL,
      kind: 'game',
      title: 'Juego',
      state: { ronda: 1, reglas: 'sin trampas' },
    });
    const updated = activities.update(activity.id, {
      title: 't'.repeat(300),
      state: { ronda: 2 },
    });
    expect(updated?.title.length).toBeLessThanOrEqual(120);
    expect(updated?.state).toEqual({ ronda: 2, reglas: 'sin trampas' });
  });

  it('une participantes sin duplicar y puntúa con límites', () => {
    const { activities } = setup();
    const activity = activities.start({
      guildId: GUILD,
      channelId: CHANNEL,
      kind: 'game',
      title: 'Trivia',
    });

    activities.join(activity.id, ALEX);
    activities.join(activity.id, ALEX);
    const joined = activities.join(activity.id, ANA);
    expect(joined?.state.participants).toEqual([ALEX, ANA]);

    const scored = activities.score(activity.id, ALEX, 250);
    expect((scored?.state.scores as Record<string, number>)[ALEX]).toBe(100);
    const lowered = activities.score(activity.id, ALEX, -300);
    expect((lowered?.state.scores as Record<string, number>)[ALEX]).toBe(0);
  });

  it('no permite unirse a una actividad cerrada', () => {
    const { activities } = setup();
    const activity = activities.start({
      guildId: GUILD,
      channelId: CHANNEL,
      kind: 'plan',
      title: 'Salida',
    });
    activities.close(activity.id);
    expect(activities.join(activity.id, ALEX)).toBeNull();
    expect(activities.score(activity.id, ALEX, 10)).toBeNull();
  });

  it('describe solo las actividades abiertas del servidor', () => {
    const { activities } = setup();
    activities.start({ guildId: GUILD, channelId: CHANNEL, kind: 'game', title: 'Bingo' });
    activities.start({ guildId: 'guild-2', channelId: CHANNEL, kind: 'game', title: 'Ajeno' });
    const text = activities.describe({ guildId: GUILD });
    expect(text).toContain('[Actividades abiertas]');
    expect(text).toContain('- Juego: Bingo');
    expect(text).not.toContain('Ajeno');
  });
});
