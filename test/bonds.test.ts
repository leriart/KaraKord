import { afterEach, describe, expect, it } from 'vitest';
import { BondMemory } from '../src/memory/bonds.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

const ALEX = '111111111111111111';
const ANA = '222222222222222222';
const GUILD_A = 'guild-a';
const GUILD_B = 'guild-b';
const DAY = 24 * 60 * 60_000;

let env: TestEnv;
afterEach(() => env?.cleanup());

function setup() {
  env = createTestEnv();
  return { env, bonds: new BondMemory(env.db, env.social) };
}

describe('BondMemory', () => {
  it('guarda, recupera y lista vínculos del servidor', () => {
    const { bonds } = setup();
    const bond = bonds.add({
      guildId: GUILD_A,
      userId: ALEX,
      kind: 'inside_joke',
      title: 'El pan de los viernes',
      detail: 'Alex siempre llega con pan los viernes.',
      participants: [ANA],
    });
    expect(bond).not.toBeNull();
    expect(bond?.guildId).toBe(GUILD_A);
    expect(bond?.participants).toEqual([ANA]);
    expect(bonds.get(bond!.id)?.title).toBe('El pan de los viernes');
    expect(bonds.list({ guildId: GUILD_A, userId: ALEX })).toHaveLength(1);
  });

  it('actualiza el duplicado en vez de insertar otro', () => {
    const { bonds } = setup();
    const first = bonds.add({
      guildId: GUILD_A,
      userId: ALEX,
      kind: 'nickname',
      title: '  Capitán  ',
    });
    const second = bonds.add({
      guildId: GUILD_A,
      userId: ALEX,
      kind: 'nickname',
      title: 'capitán',
      detail: 'Le queda bien.',
    });
    expect(second?.id).toBe(first?.id);
    expect(second?.detail).toBe('Le queda bien.');
    expect(bonds.list({ guildId: GUILD_A, kind: 'nickname' })).toHaveLength(1);
  });

  it('respeta el consentimiento de la persona y de los participantes', () => {
    const { env, bonds } = setup();
    env.social.upsertProfile({ userId: ALEX, guildId: GUILD_A, memoryConsent: false });
    env.social.upsertProfile({ userId: ANA, guildId: GUILD_A, memoryConsent: false });

    expect(
      bonds.add({
        guildId: GUILD_A,
        userId: ALEX,
        kind: 'inside_joke',
        title: 'Algo que Alex no quiere recordar',
      }),
    ).toBeNull();

    expect(
      bonds.add({
        guildId: GUILD_A,
        userId: ANA,
        kind: 'ritual',
        title: 'Café de los sábados',
        participants: [ALEX],
      }),
    ).toBeNull();

    expect(bonds.list({ guildId: GUILD_A })).toHaveLength(0);
  });

  it('aísla los vínculos entre servidores', () => {
    const { bonds } = setup();
    bonds.add({ guildId: GUILD_A, userId: ALEX, kind: 'date', title: 'Cumple de Alex' });

    expect(bonds.relevant({ guildId: GUILD_B, userId: ALEX })).toHaveLength(0);
    expect(bonds.list({ guildId: GUILD_B })).toHaveLength(0);
    expect(bonds.relevant({ guildId: GUILD_A, userId: ALEX })).toHaveLength(1);
  });

  it('no devuelve vínculos de MD al consultar un servidor', () => {
    const { bonds } = setup();
    bonds.add({ guildId: '', userId: ALEX, kind: 'shared_moment', title: 'La noche del concierto' });

    expect(
      bonds.relevant({ guildId: GUILD_A, userId: ALEX, text: 'concierto' }),
    ).toHaveLength(0);
    expect(bonds.relevant({ guildId: '', userId: ANA })).toHaveLength(0);
    expect(bonds.relevant({ guildId: '', userId: ALEX, text: 'concierto' })).toHaveLength(1);
    // Sin ámbito explícito tampoco sale lo privado.
    expect(bonds.list({ userId: ALEX })).toHaveLength(0);
    // Consultar el ámbito privado sin la misma persona no devuelve nada.
    expect(bonds.list({ guildId: '' })).toHaveLength(0);
    expect(bonds.list({ guildId: '', userId: ALEX })).toHaveLength(1);
  });

  it('prioriza los vínculos de la persona y evita repetirlos antes de 6 h', () => {
    const { bonds } = setup();
    const now = Date.UTC(2026, 0, 10, 12, 0, 0);
    const personal = bonds.add(
      { guildId: GUILD_A, userId: ALEX, kind: 'nickname', title: 'Jefe' },
      now - 2 * DAY,
    );
    const thematic = bonds.add(
      {
        guildId: GUILD_A,
        userId: ANA,
        kind: 'inside_joke',
        title: 'La tortilla de papas',
        detail: 'Siempre aparece en las juntadas.',
        strength: 0.9,
      },
      now - 2 * DAY,
    );

    const first = bonds.relevant(
      { guildId: GUILD_A, userId: ALEX, text: '¿Traés tortilla?' },
      now,
    );
    expect(first.map((bond) => bond.id)).toEqual([personal?.id, thematic?.id]);

    bonds.touch(thematic!.id, now);
    const soon = bonds.relevant(
      { guildId: GUILD_A, userId: ALEX, text: '¿Traés tortilla?' },
      now + 60 * 60_000,
    );
    expect(soon.some((bond) => bond.id === thematic?.id)).toBe(false);

    const later = bonds.relevant(
      { guildId: GUILD_A, userId: ALEX, text: '¿Traés tortilla?' },
      now + 7 * 60 * 60_000,
    );
    expect(later.some((bond) => bond.id === thematic?.id)).toBe(true);
  });

  it('purga los vínculos de una persona y la quita de los participantes', () => {
    const { bonds } = setup();
    const own = bonds.add({
      guildId: GUILD_A,
      userId: ALEX,
      kind: 'inside_joke',
      title: 'Chiste de Alex',
    });
    const shared = bonds.add({
      guildId: GUILD_A,
      userId: ANA,
      kind: 'ritual',
      title: 'Ritual compartido',
      participants: [ALEX],
    });

    expect(bonds.purgeUser(ALEX, GUILD_A)).toBe(1);
    expect(bonds.get(own!.id)).toBeNull();
    expect(bonds.get(shared!.id)?.participants).toEqual([]);
  });

  it('recorta textos, limpia menciones masivas y limita participantes', () => {
    const { bonds } = setup();
    const bond = bonds.add({
      guildId: GUILD_A,
      userId: ALEX,
      kind: 'inside_joke',
      title: `@everyone ${'x'.repeat(300)}`,
      detail: `@here ${'y'.repeat(700)}`,
      participants: Array.from({ length: 20 }, (_, index) => `1000000000000000${index}`),
    });
    expect(bond?.title.length).toBeLessThanOrEqual(120);
    expect(bond?.title).not.toContain('@everyone');
    expect(bond?.detail?.length).toBeLessThanOrEqual(400);
    expect(bond?.detail).not.toContain('@here');
    expect(bond?.participants.length).toBe(12);
  });

  it('decae y borra los vínculos abandonados', () => {
    const { bonds } = setup();
    const base = Date.UTC(2026, 0, 1);
    const bond = bonds.add(
      { guildId: GUILD_A, userId: ALEX, kind: 'ritual', title: 'Viejo ritual', strength: 0.5 },
      base,
    );

    const later = base + 300 * DAY;
    expect(bonds.decay(300, later)).toBeGreaterThan(0);
    expect(bonds.get(bond!.id)).toBeNull();
  });

  it('describe arma un bloque corto con encabezado y cierre', () => {
    const { bonds } = setup();
    bonds.add({
      guildId: GUILD_A,
      userId: ALEX,
      kind: 'inside_joke',
      title: 'El fernet con coca',
    });
    const text = bonds.describe({ guildId: GUILD_A, userId: ALEX });
    expect(text).toContain('[Vínculos con esta gente]');
    expect(text).toContain('- Broma interna: El fernet con coca');
    expect(text).toContain(
      'Sácalos a colación solo si encaja de forma natural; no los forces ni los repitas.',
    );
    expect(bonds.describe({ guildId: GUILD_B })).toBe('');
  });
});
