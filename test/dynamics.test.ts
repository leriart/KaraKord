import { describe, expect, it } from 'vitest';
import {
  analyzeConversationDynamics,
  type DynamicsCurrentMessage,
} from '../src/filter/dynamics.js';
import type { MessageRecord } from '../src/memory/store.js';

let seq = 0;
let clock = 1_000_000;

/** Fábrica local de mensajes ficticios; nunca usa nombres o IDs reales. */
function rec(
  role: MessageRecord['role'],
  userId: string,
  createdAt: number,
  options: { id?: string; name?: string; replyToId?: string; content?: string } = {},
): MessageRecord {
  seq += 1;
  return {
    id: options.id ?? `m${seq}`,
    channelId: 'channel-1',
    userId: role === 'assistant' ? 'bot' : userId,
    authorName: options.name ?? (role === 'assistant' ? 'bot' : userId),
    role,
    content: options.content ?? 'hola',
    createdAt,
    isDm: false,
    replyToId: options.replyToId,
  };
}

function current(overrides: Partial<DynamicsCurrentMessage> = {}): DynamicsCurrentMessage {
  return {
    userId: 'ana',
    content: '¿y cuánto tenías?',
    mentionsBot: false,
    replyToBot: false,
    mentionsOnlyOthers: false,
    isDM: false,
    ...overrides,
  };
}

describe('addressee', () => {
  it('detecta una respuesta de Discord a otra persona con su nombre', () => {
    const beto = rec('user', 'beto', clock - 300_000, { id: 'h-beto', name: 'Beto' });
    const dyn = analyzeConversationDynamics(
      [beto],
      current({ replyToId: 'h-beto' }),
      { now: clock },
    );
    expect(dyn.addressee).toEqual({
      target: 'human',
      confidence: 'explicit',
      name: 'Beto',
      userId: 'beto',
    });
    expect(dyn.minProactiveScore).toBeGreaterThanOrEqual(0.38 + 0.3);
    expect(dyn.notes.some((note) => note.includes('Beto'))).toBe(true);
  });

  it('trata mención o respuesta al bot como llamada explícita', () => {
    const history = [rec('user', 'ana', clock - 60_000)];
    const byMention = analyzeConversationDynamics(
      history,
      current({ mentionsBot: true }),
      { now: clock },
    );
    expect(byMention.addressee).toEqual({ target: 'bot', confidence: 'explicit' });
    expect(byMention.pressure).toBe(0);
    expect(byMention.minProactiveScore).toBe(0.38);

    const byReply = analyzeConversationDynamics(
      history,
      current({ replyToBot: true, replyToId: 'x' }),
      { now: clock },
    );
    expect(byReply.addressee).toEqual({ target: 'bot', confidence: 'explicit' });
    expect(byReply.pressure).toBe(0);
  });

  it('infiere que el autor sigue hablando con el bot tras una respuesta', () => {
    const history = [
      rec('user', 'ana', clock - 60_000, { id: 'a1' }),
      rec('assistant', 'bot', clock - 30_000),
    ];
    const dyn = analyzeConversationDynamics(history, current(), { now: clock });
    expect(dyn.addressee).toEqual({ target: 'bot', confidence: 'inferred' });
    expect(dyn.minProactiveScore).toBeLessThan(0.38);
  });

  it('infiere que la charla va con otro humano reciente', () => {
    const history = [rec('user', 'beto', clock - 60_000, { name: 'Beto' })];
    const dyn = analyzeConversationDynamics(history, current(), { now: clock });
    expect(dyn.addressee).toEqual({
      target: 'human',
      confidence: 'inferred',
      name: 'Beto',
      userId: 'beto',
    });
    expect(dyn.minProactiveScore).toBeGreaterThan(0.38);
  });
});

describe('conversación entre dos humanos con el bot contestando todo', () => {
  it('sube el umbral, marca racha y detecta que nadie retoma', () => {
    const t0 = clock - 120_000;
    const history = [
      rec('user', 'ana', t0, { id: 'h1', name: 'Ana' }),
      rec('assistant', 'bot', t0 + 10_000, { id: 'b1' }),
      rec('user', 'beto', t0 + 20_000, { id: 'h2', name: 'Beto', replyToId: 'h1' }),
      rec('assistant', 'bot', t0 + 30_000, { id: 'b2' }),
      rec('user', 'ana', t0 + 40_000, { id: 'h3', name: 'Ana', replyToId: 'h2' }),
      rec('assistant', 'bot', t0 + 50_000, { id: 'b3' }),
      rec('user', 'beto', t0 + 60_000, { id: 'h4', name: 'Beto', replyToId: 'h3' }),
      rec('assistant', 'bot', t0 + 70_000, { id: 'b4' }),
    ];
    const dyn = analyzeConversationDynamics(
      history,
      current({ replyToId: 'h4' }),
      { now: clock },
    );
    expect(dyn.addressee.target).toBe('human');
    expect(dyn.addressee.confidence).toBe('explicit');
    expect(dyn.botStreak).toBeGreaterThanOrEqual(3);
    expect(dyn.engagement).toBe(0);
    expect(dyn.humanExchange).toBe(true);
    expect(dyn.minProactiveScore).toBeGreaterThanOrEqual(0.85);
    expect(dyn.pressure).toBe(1);
    expect(dyn.notes.length).toBeGreaterThan(0);
    expect(dyn.notes.length).toBeLessThanOrEqual(6);
  });
});

describe('engagement', () => {
  it('sube cuando los humanos responden a los mensajes del bot', () => {
    const t0 = clock;
    const history = [
      rec('user', 'ana', t0, { id: 'a1' }),
      rec('assistant', 'bot', t0 + 10_000, { id: 'b1' }),
      rec('user', 'ana', t0 + 20_000, { id: 'a2', replyToId: 'b1' }),
      rec('user', 'beto', t0 + 30_000, { id: 'c1' }),
      rec('assistant', 'bot', t0 + 40_000, { id: 'b2' }),
      rec('user', 'beto', t0 + 50_000, { id: 'c2', replyToId: 'b2' }),
    ];
    const dyn = analyzeConversationDynamics(
      history,
      current({ userId: 'beto' }),
      { now: t0 + 120_000 },
    );
    expect(dyn.engagement).toBe(1);
    expect(dyn.notes.some((note) => note.includes('nadie retomó'))).toBe(false);
    expect(dyn.minProactiveScore).toBeLessThanOrEqual(0.38);
  });
});

describe('silencio del bot y canal tranquilo', () => {
  it('deja una pregunta abierta por debajo del umbral base', () => {
    const dyn = analyzeConversationDynamics([], current(), { now: clock });
    expect(dyn.addressee).toEqual({ target: 'open', confidence: 'inferred' });
    expect(dyn.minProactiveScore).toBeLessThanOrEqual(0.38);
    expect(dyn.botShare).toBe(0);
    expect(dyn.engagement).toBeNull();
    expect(dyn.notes.some((note) => note.includes('rato sin intervenir'))).toBe(true);
  });
});

describe('botStreak', () => {
  it('cuenta rachas consecutivas y salta el turno humano final', () => {
    const alternating = [
      rec('user', 'ana', clock - 600_000),
      rec('assistant', 'bot', clock - 500_000),
      rec('user', 'beto', clock - 400_000),
      rec('assistant', 'bot', clock - 300_000),
      rec('user', 'ana', clock - 200_000),
      rec('assistant', 'bot', clock - 100_000),
    ];
    expect(
      analyzeConversationDynamics(alternating, current(), { now: clock }).botStreak,
    ).toBe(3);

    const twoHumansThenBotThenHuman = [
      rec('user', 'ana', clock - 400_000),
      rec('user', 'beto', clock - 300_000),
      rec('assistant', 'bot', clock - 200_000),
      rec('user', 'ana', clock - 100_000),
    ];
    expect(
      analyzeConversationDynamics(twoHumansThenBotThenHuman, current(), { now: clock }).botStreak,
    ).toBe(1);

    const botThenTwoHumans = [
      rec('user', 'ana', clock - 400_000),
      rec('assistant', 'bot', clock - 300_000),
      rec('user', 'beto', clock - 200_000),
      rec('user', 'ana', clock - 100_000),
    ];
    expect(
      analyzeConversationDynamics(botThenTwoHumans, current(), { now: clock }).botStreak,
    ).toBe(1);
  });
});

describe('ventana y límites', () => {
  it('ignora entradas fuera de la ventana y tolera historial vacío', () => {
    const history = [
      rec('user', 'beto', clock - 20 * 60_000, { id: 'viejo' }),
      rec('assistant', 'bot', clock - 19 * 60_000),
    ];
    const dyn = analyzeConversationDynamics(history, current(), { now: clock });
    // Fuera de la ventana no hay turnos ni mensajes del bot.
    expect(dyn.addressee.target).toBe('open');
    expect(dyn.botMessages).toBe(0);
    expect(dyn.botShare).toBe(0);
    expect(dyn.engagement).toBeNull();

    const custom = analyzeConversationDynamics(
      [rec('user', 'beto', clock - 5 * 60_000)],
      current(),
      { now: clock, windowMs: 2 * 60_000 },
    );
    expect(custom.addressee.target).toBe('open');
    expect(custom.humans).toBe(1);
  });

  it('mantiene el umbral dentro de los límites y respeta baseScore', () => {
    const low = analyzeConversationDynamics([], current(), {
      now: clock,
      baseScore: 0.1,
    });
    expect(low.minProactiveScore).toBe(0.25);
    expect(low.pressure).toBeGreaterThanOrEqual(0);
    expect(low.pressure).toBeLessThanOrEqual(1);

    const high = analyzeConversationDynamics([], current({ mentionsBot: true }), {
      now: clock,
      baseScore: 0.99,
    });
    expect(high.minProactiveScore).toBe(0.92);
    expect(high.pressure).toBe(0);

    const custom = analyzeConversationDynamics([], current({ mentionsBot: true }), {
      now: clock,
      baseScore: 0.6,
    });
    expect(custom.minProactiveScore).toBe(0.6);
  });
});

describe('invitación directa', () => {
  it('un saludo al canal invita a responder', () => {
    const dyn = analyzeConversationDynamics([], current({ content: 'Buenos días a todos' }));
    expect(dyn.directInvitation).toBe(true);
    expect(dyn.minProactiveScore).toBeLessThan(0.38);
  });

  it('una pregunta abierta invita a responder', () => {
    const dyn = analyzeConversationDynamics([], current({ content: '¿alguien juega hoy?' }));
    expect(dyn.directInvitation).toBe(true);
  });

  it('un saludo para otra persona no invita', () => {
    const dyn = analyzeConversationDynamics(
      [],
      current({ content: 'hola Beto', mentionsOnlyOthers: true }),
    );
    expect(dyn.directInvitation).toBe(false);
  });
});
