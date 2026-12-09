import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import {
  LifeJournal,
  dayPhase,
  describeRoutine,
} from '../src/human/life.js';
import { buildLifeContext } from '../src/human/lifeContext.js';
import { EmotionService } from '../src/human/emotions.js';
import { OpinionStore } from '../src/human/opinions.js';

let env: TestEnv;

beforeEach(() => {
  env = createTestEnv();
});

afterEach(() => {
  env?.cleanup();
});

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const CLOSING =
  'Esto es contexto interno: úsalo solo si viene al caso y nunca lo recites. No inventes experiencias humanas que no tuviste.';

describe('fases del día y rutina', () => {
  it('calcula la fase en distintas zonas horarias', () => {
    const noonUtc = Date.UTC(2026, 0, 1, 12, 0, 0);
    expect(dayPhase(noonUtc, 'UTC')).toBe('mediodía');
    expect(dayPhase(noonUtc, 'America/Mexico_City')).toBe('mañana');
    expect(dayPhase(noonUtc, 'Asia/Tokyo')).toBe('noche');

    const earlyUtc = Date.UTC(2026, 0, 1, 2, 0, 0);
    expect(dayPhase(earlyUtc, 'UTC')).toBe('madrugada');
    expect(dayPhase(earlyUtc, 'America/Mexico_City')).toBe('noche');
    expect(dayPhase(earlyUtc, 'Asia/Tokyo')).toBe('mañana');

    const eveningUtc = Date.UTC(2026, 0, 1, 18, 0, 0);
    expect(dayPhase(eveningUtc, 'UTC')).toBe('tarde');
    expect(dayPhase(eveningUtc, 'America/Mexico_City')).toBe('mediodía');
    expect(dayPhase(eveningUtc, 'Asia/Tokyo')).toBe('madrugada');
  });

  it('describe la rutina de forma coherente con la energía', () => {
    const madrugada = describeRoutine(Date.UTC(2026, 0, 1, 9, 0, 0), 'America/Mexico_City');
    expect(madrugada).toMatch(/poco energía|sueño/);

    const mediodia = describeRoutine(T0, 'UTC');
    expect(mediodia).toMatch(/despierta|energía/);
  });
});

describe('LifeJournal', () => {
  it('no duplica el mismo evento del día y limpia menciones e IDs', () => {
    const journal = new LifeJournal(env.db, 'UTC');
    const first = journal.record(
      {
        kind: 'conversation',
        summary: 'hablé con <@123456789012345678> sobre el id 987654321098765432',
        guildId: 'g1',
      },
      T0,
    );
    expect(first?.summary).toBe('hablé con sobre el id');
    expect(first?.summary).not.toContain('<@');
    expect(first?.summary).not.toMatch(/\d{17,20}/);

    const duplicate = journal.record(
      { kind: 'conversation', summary: first?.summary ?? '', guildId: 'g1' },
      T0,
    );
    expect(duplicate).toBeNull();
    expect(journal.today({ guildId: 'g1' }, T0)).toHaveLength(1);
  });

  it('limita a 40 eventos por día y ámbito descartando el más antiguo', () => {
    const journal = new LifeJournal(env.db, 'UTC');
    for (let i = 1; i <= 41; i += 1) {
      journal.record({ kind: 'discovery', summary: `evento ${i}`, guildId: 'g1' }, T0);
    }
    const today = journal.today({ guildId: 'g1', limit: 100 }, T0);
    expect(today).toHaveLength(40);
    expect(today.map((event) => event.summary)).toContain('evento 41');
    expect(today.map((event) => event.summary)).not.toContain('evento 1');
  });

  it('aísla servidores y no mezcla eventos con MD', () => {
    const journal = new LifeJournal(env.db, 'UTC');
    journal.record({ kind: 'conversation', summary: 'charla global' }, T0);
    journal.record({ kind: 'game', summary: 'trivia en g1', guildId: 'g1' }, T0);
    journal.record({ kind: 'game', summary: 'trivia en g2', guildId: 'g2' }, T0);

    const g1 = journal.today({ guildId: 'g1' }, T0).map((event) => event.summary);
    expect(g1).toContain('trivia en g1');
    expect(g1).toContain('charla global');
    expect(g1).not.toContain('trivia en g2');

    expect(
      journal.today({ guildId: '' }, T0).map((event) => event.summary),
    ).toEqual(['charla global']);

    expect(journal.today({}, T0)).toHaveLength(3);

    const recent = journal.recent(7, { guildId: 'g2' }, T0).map((event) => event.summary);
    expect(recent).toContain('trivia en g2');
    expect(recent).not.toContain('trivia en g1');
  });

  it('describe el día con eventos reales y poda los antiguos', () => {
    const journal = new LifeJournal(env.db, 'UTC');
    expect(journal.describeDay({ guildId: 'g1' }, T0)).toBe('');

    journal.record({ kind: 'music', summary: 'puse música tranquila', guildId: 'g1' }, T0);
    journal.record({ kind: 'drawing', summary: 'hice un dibujo', guildId: 'g1' }, T0 + 1_000);
    const day = journal.describeDay({ guildId: 'g1' }, T0 + 1_000);
    expect(day.startsWith('Hoy:')).toBe(true);
    expect(day).toContain('puse música tranquila');
    expect(day).toContain('hice un dibujo');

    journal.record(
      { kind: 'milestone', summary: 'evento viejo', guildId: 'g1' },
      T0 - 10 * 86_400_000,
    );
    const removed = journal.prune(3, T0);
    expect(removed).toBe(1);
    expect(
      journal.recent(30, { guildId: 'g1' }, T0).map((event) => event.summary),
    ).not.toContain('evento viejo');
  });
});

describe('buildLifeContext', () => {
  it('devuelve vacío con las banderas apagadas o sin nada que decir', () => {
    const emotions = new EmotionService(env.db);
    emotions.applySignals(['praise'], '', undefined, T0);
    expect(
      buildLifeContext(
        { emotions, timeZone: 'UTC' },
        {
          now: T0,
          flags: { enabled: false, routine: true, emotions: true, opinions: true },
        },
      ),
    ).toBe('');

    expect(
      buildLifeContext(
        { timeZone: 'UTC' },
        {
          now: T0,
          flags: { enabled: true, routine: false, emotions: false, opinions: false },
        },
      ),
    ).toBe('');
  });

  it('en MD usa solo eventos globales, nunca los de un servidor', () => {
    const journal = new LifeJournal(env.db, 'UTC');
    journal.record({ kind: 'conversation', summary: 'charla global' }, T0);
    journal.record({ kind: 'game', summary: 'trivia del servidor', guildId: 'g1' }, T0);

    const dm = buildLifeContext(
      { journal, timeZone: 'UTC' },
      {
        guildId: 'g1',
        isDm: true,
        now: T0,
        flags: { enabled: true, routine: false, emotions: false, opinions: false },
      },
    );
    expect(dm).toContain('[Tu momento]');
    expect(dm).toContain('charla global');
    expect(dm).not.toContain('trivia del servidor');
    expect(dm).toContain(CLOSING);

    const guild = buildLifeContext(
      { journal, timeZone: 'UTC' },
      {
        guildId: 'g1',
        now: T0,
        flags: { enabled: true, routine: false, emotions: false, opinions: false },
      },
    );
    expect(guild).toContain('charla global');
    expect(guild).toContain('trivia del servidor');
  });

  it('incluye ánimo y opiniones relevantes al texto', () => {
    const emotions = new EmotionService(env.db);
    emotions.applySignals(['praise'], 'g1', undefined, T0);
    const opinions = new OpinionStore(env.db);
    opinions.set(
      { topic: 'música indie', stance: 'Me gusta mucho', guildId: 'g1' },
      T0,
    );

    const context = buildLifeContext(
      { emotions, opinions, timeZone: 'UTC' },
      {
        guildId: 'g1',
        text: '¿te gusta la música indie?',
        now: T0,
        flags: { enabled: true, routine: false, emotions: true, opinions: true },
      },
    );
    expect(context).toContain('Ánimo');
    expect(context).toContain('música indie');
    expect(context).toContain('discrepar con respeto');
  });

  it('no supera el límite de longitud aunque haya mucho contexto', () => {
    const journal = new LifeJournal(env.db, 'UTC');
    const emotions = new EmotionService(env.db);
    emotions.applySignals(['praise', 'good_news', 'affection'], 'g1', undefined, T0);
    const opinions = new OpinionStore(env.db);
    opinions.set(
      {
        topic: 'música',
        stance: 'Me gustan las canciones largas y los conciertos pequeños',
        reason: 'Suenan más honestos que los escenarios enormes',
        guildId: 'g1',
      },
      T0,
    );

    for (let i = 0; i < 6; i += 1) {
      journal.record(
        {
          kind: 'conversation',
          summary: `conversación ${i} ${'palabra '.repeat(16)}`.trim(),
          guildId: 'g1',
        },
        T0 + i * 1_000,
      );
    }

    const context = buildLifeContext(
      { emotions, opinions, journal, timeZone: 'UTC' },
      {
        guildId: 'g1',
        text: 'háblame de música',
        now: T0,
        flags: { enabled: true, routine: true, emotions: true, opinions: true },
      },
    );
    expect(context.length).toBeLessThanOrEqual(700);
    expect(context).toContain(CLOSING);
  });
});
