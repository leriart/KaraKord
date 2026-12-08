import { describe, expect, it } from 'vitest';
import {
  CatchUpPlanner,
  TypingTracker,
  classifyEdit,
  describeSituation,
  formatMessageEdit,
  planCatchUpActions,
  selectCatchUpMessages,
  summarizeCatchUp,
  type CatchUpMessage,
} from '../src/human/perception.js';

const NOW = Date.UTC(2026, 11, 4, 10, 30, 0);

function message(overrides: Partial<CatchUpMessage> & { id: string }): CatchUpMessage {
  return {
    authorId: 'u1',
    authorName: 'Alex',
    content: 'hola',
    createdAt: NOW - 60_000,
    ...overrides,
  };
}

describe('selectCatchUpMessages', () => {
  const messages = [
    message({ id: 'future', content: 'todavía no pasó', createdAt: NOW + 1_000 }),
    message({ id: 'old', content: 'muy viejo', createdAt: NOW - 10 * 60_000 }),
    message({ id: 'a', content: 'primero', createdAt: NOW - 3 * 60_000 }),
    message({ id: 'bot', authorId: 'bot-1', authorIsBot: true, createdAt: NOW - 2 * 60_000 }),
    message({ id: 'assistant', role: 'assistant', createdAt: NOW - 90_000 }),
    message({ id: 'system', system: true, createdAt: NOW - 80_000 }),
    message({ id: 'b', authorId: 'u2', authorName: 'Marta', content: 'segundo', createdAt: NOW - 60_000 }),
  ];

  it('filtra bots/sistema/antiguos/futuros y ordena cronológicamente', () => {
    const selected = selectCatchUpMessages(messages, {
      since: NOW - 5 * 60_000,
      maxMessages: 10,
      now: NOW,
    });

    expect(selected.map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('recorta conservando los mensajes más recientes', () => {
    const selected = selectCatchUpMessages(messages, {
      since: NOW - 5 * 60_000,
      maxMessages: 1,
      now: NOW,
    });

    expect(selected.map((entry) => entry.id)).toEqual(['b']);
  });

  it('devuelve vacío con maxMessages 0 o sin candidatos', () => {
    expect(
      selectCatchUpMessages(messages, { since: NOW - 5 * 60_000, maxMessages: 0, now: NOW }),
    ).toEqual([]);
    expect(
      selectCatchUpMessages([], { since: NOW - 5 * 60_000, maxMessages: 5, now: NOW }),
    ).toEqual([]);
  });

  it('acepta la forma de MessageRecord y autores tipo Discord', () => {
    const records = [
      {
        id: 'record-1',
        channelId: 'c1',
        userId: 'u1',
        authorName: 'Alex',
        role: 'user',
        content: 'hola',
        createdAt: NOW - 2_000,
      },
      {
        id: 'record-bot',
        channelId: 'c1',
        userId: 'bot-1',
        authorName: 'Bot',
        role: 'user',
        content: 'spam',
        createdAt: NOW - 1_000,
        author: { id: 'bot-1', username: 'Bot', bot: true },
      },
    ];

    const selected = selectCatchUpMessages(records, {
      since: NOW - 10_000,
      maxMessages: 5,
      now: NOW,
    });

    expect(selected.map((entry) => entry.id)).toEqual(['record-1']);
    expect(summarizeCatchUp(selected, { maxChars: 200 })).toContain('Alex');
  });
});

describe('summarizeCatchUp', () => {
  const messages = [
    message({
      id: 'm1',
      authorId: 'u1',
      authorName: 'Alex',
      content: '¿alguien va al concierto de Rosalía? Tengo entradas extra',
      createdAt: NOW - 4 * 60_000,
    }),
    message({
      id: 'm2',
      authorId: 'u2',
      authorName: 'Marta',
      content: 'yo quiero una entrada, gracias',
      createdAt: NOW - 3 * 60_000,
    }),
    message({
      id: 'm3',
      authorId: 'u1',
      authorName: 'Alex',
      content: 'dale, te paso el enlace',
      createdAt: NOW - 2 * 60_000,
    }),
    message({
      id: 'bot',
      authorId: 'bot-1',
      authorIsBot: true,
      content: 'mensaje de bot que no debe salir',
      createdAt: NOW - 60_000,
    }),
  ];

  it('resume autores, temas y preguntas pendientes de forma determinista', () => {
    const first = summarizeCatchUp(messages, { maxChars: 800 });
    const second = summarizeCatchUp(messages, { maxChars: 800 });

    expect(first).toBe(second);
    expect(first).toContain('Participantes:');
    expect(first).toContain('Alex (2)');
    expect(first).toContain('Marta (1)');
    expect(first).toContain('Temas:');
    expect(first).toContain('concierto');
    expect(first).toContain('entradas');
    expect(first).toContain('Preguntas pendientes:');
    expect(first).toContain('¿alguien va al concierto de Rosalía?');
    expect(first).not.toContain('mensaje de bot');
  });

  it('respeta el límite de caracteres y los casos vacíos', () => {
    const short = summarizeCatchUp(messages, { maxChars: 90 });

    expect(short.length).toBeLessThanOrEqual(90);
    expect(short.length).toBeGreaterThan(0);
    expect(summarizeCatchUp([], { maxChars: 500 })).toBe('');
    expect(
      summarizeCatchUp([message({ id: 'bot', authorIsBot: true })], { maxChars: 500 }),
    ).toBe('');
    expect(summarizeCatchUp(messages, { maxChars: 0 })).toBe('');
  });
});

describe('describeSituation', () => {
  it('incluye todos los datos disponibles sin inventar', () => {
    const situation = describeSituation({
      now: NOW,
      timezone: 'Europe/Madrid',
      locale: 'es-ES',
      channel: { name: 'general', topic: 'Conciertos y planes' },
      guild: { name: 'KaraKord', description: 'Un servidor para hablar de música' },
      author: {
        displayName: 'Alex',
        username: 'alex',
        roles: ['Admin', { name: 'Mod' }],
        joinedAt: NOW - 5 * 24 * 60 * 60_000,
      },
      bot: { displayName: 'Kara', permissions: ['Ver canal', 'Enviar mensajes'] },
      attention: {
        state: 'active',
        since: NOW - 2 * 60_000,
        reason: 'leyendo el canal',
      },
    });

    expect(situation).toContain('Contexto de situación:');
    expect(situation).toContain('Europe/Madrid');
    expect(situation).toContain('2026');
    expect(situation).toContain('#general');
    expect(situation).toContain('Tema del canal: "Conciertos y planes"');
    expect(situation).toContain('Servidor: KaraKord');
    expect(situation).toContain('Descripción del servidor: "Un servidor para hablar de música"');
    expect(situation).toContain('Autor: Alex');
    expect(situation).toContain('Roles del autor: Admin, Mod');
    expect(situation).toContain('Antigüedad en el servidor: 5 días');
    expect(situation).toContain('Permisos del bot: Ver canal, Enviar mensajes');
    expect(situation).toContain('Atención: activa');
    expect(situation).toContain('leyendo el canal');
    expect(situation).not.toContain('undefined');
    expect(situation).not.toContain('null');
  });

  it('omite los campos ausentes y aun así entrega hora y fecha', () => {
    const situation = describeSituation({ now: NOW, timezone: 'UTC' });

    expect(situation).toContain('Contexto de situación:');
    expect(situation).toContain('Momento:');
    expect(situation).toContain('UTC');
    expect(situation).not.toContain('Tema del canal');
    expect(situation).not.toContain('Descripción del servidor');
    expect(situation).not.toContain('Roles del autor');
    expect(situation).not.toContain('Antigüedad en el servidor');
    expect(situation).not.toContain('Permisos del bot');
    expect(situation).not.toContain('Atención:');
    expect(situation).not.toContain('undefined');
    expect(situation).not.toContain('null');
  });

  it('no falla con una zona horaria inválida y cae a UTC', () => {
    const situation = describeSituation({ now: NOW, timezone: 'Zona/Inventada' });

    expect(situation).toContain('UTC');
    expect(situation).not.toContain('Zona/Inventada');
  });
});

describe('ediciones de mensajes', () => {
  it('detecta una edición que añade pregunta y mención', () => {
    const edition = classifyEdit('no voy al concierto', '¿no voy al concierto? <@123>', {
      botId: '123',
    });

    expect(edition.changed).toBe(true);
    expect(edition.addsQuestion).toBe(true);
    expect(edition.removesQuestion).toBe(false);
    expect(edition.addsMention).toBe(true);
    expect(edition.addedMentions).toEqual(['<@123>']);
    expect(edition.mentionsBot).toBe(true);
  });

  it('no marca pregunta ni mención en una edición normal', () => {
    const edition = classifyEdit('hola', 'hola, ¿todo bien?');

    expect(edition.changed).toBe(true);
    expect(edition.addsQuestion).toBe(true);
    expect(edition.addsMention).toBe(false);

    const plain = classifyEdit('hola', 'hola!');
    expect(plain.addsQuestion).toBe(false);
    expect(plain.addsMention).toBe(false);

    const removed = classifyEdit('¿vienes?', 'vienes');
    expect(removed.removesQuestion).toBe(true);
  });

  it('formatea antes/después y las señales de la edición', () => {
    const formatted = formatMessageEdit('no voy', '¿no voy? <@123>');

    expect(formatted).toContain('Mensaje editado:');
    expect(formatted).toContain('Antes: "no voy"');
    expect(formatted).toContain('Ahora: "¿no voy? <@123>"');
    expect(formatted).toContain('añade una pregunta');
    expect(formatted).toContain('añade una mención');
    expect(formatMessageEdit('igual', 'igual')).toContain('no cambió');
  });
});

describe('planCatchUpActions', () => {
  it('propone responder la pregunta pendiente más reciente', () => {
    const actions = planCatchUpActions(
      [
        message({ id: 'm1', content: 'hola a todos' }),
        message({
          id: 'm2',
          authorId: 'u2',
          authorName: 'Marta',
          content: '¿alguien va al concierto?',
        }),
      ],
      { maxActions: 1, relationshipWarmth: 0.1 },
    );

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      action: 'reply',
      messageId: 'm2',
      authorId: 'u2',
      authorName: 'Marta',
    });
    expect(actions[0]?.reason).toContain('pregunta');
  });

  it('prioriza una pregunta pendiente sobre una reacción más reciente', () => {
    const actions = planCatchUpActions(
      [
        message({ id: 'm1', authorId: 'u1', content: '¿alguien probó el nuevo canal?' }),
        message({ id: 'm2', authorId: 'u2', content: '¡buenas a todos!' }),
      ],
      { maxActions: 1, relationshipWarmth: 0.9 },
    );

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ action: 'reply', messageId: 'm1' });
  });

  it('reacciona a señales sociales cuando hay calidez', () => {
    const actions = planCatchUpActions([message({ id: 'm1', content: '¡hola a todos!' })], {
      maxActions: 3,
      relationshipWarmth: 0.8,
    });

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ action: 'react', emoji: '👋' });
  });

  it('opta por silencio con poca familiaridad y sin señales', () => {
    const actions = planCatchUpActions(
      [message({ id: 'm1', content: 'el servidor tiene diez canales' })],
      { maxActions: 2, relationshipWarmth: 0.1 },
    );

    expect(actions).toHaveLength(1);
    expect(actions[0]?.action).toBe('silent');
    expect(actions[0]?.reason).toContain('familiaridad');
  });

  it('respeta el máximo de acciones y no propone nada sin mensajes', () => {
    const actions = planCatchUpActions(
      [
        message({ id: 'm1', authorId: 'u1', content: 'gracias!' }),
        message({ id: 'm2', authorId: 'u2', content: 'felicidades!' }),
        message({ id: 'm3', authorId: 'u3', content: 'hola!' }),
      ],
      { maxActions: 2, relationshipWarmth: 0.9 },
    );

    expect(actions).toHaveLength(2);
    expect(actions.every((action) => action.action === 'react')).toBe(true);
    expect(planCatchUpActions([], { maxActions: 3 })).toEqual([]);
  });

  it('expone el planificador como clase con opciones fijas', () => {
    const planner = new CatchUpPlanner({ maxActions: 1, relationshipWarmth: 0.9 });
    const actions = planner.plan([message({ id: 'm1', content: '¡buenas!' })]);

    expect(actions).toHaveLength(1);
    expect(actions[0]?.action).toBe('react');
  });
});

describe('TypingTracker', () => {
  it('considera que alguien escribe solo dentro del TTL', () => {
    const tracker = new TypingTracker();

    expect(tracker.isTyping('u1', 'c1', NOW)).toBe(false);
    tracker.note('u1', 'c1', NOW);

    expect(tracker.isTyping('u1', 'c1', NOW)).toBe(true);
    expect(tracker.isTyping('u1', 'c1', NOW + 7_999)).toBe(true);
    expect(tracker.isTyping('u1', 'c1', NOW + 8_000)).toBe(false);
    expect(tracker.isTyping('u1', 'c2', NOW)).toBe(false);
  });

  it('detecta si alguien más está escribiendo en el canal', () => {
    const tracker = new TypingTracker();
    tracker.note('u1', 'c1', NOW);

    expect(tracker.isAnyoneTyping('c1', 'bot', NOW)).toBe(true);
    expect(tracker.isAnyoneTyping('c1', 'u1', NOW)).toBe(false);
    expect(tracker.isAnyoneTyping('c2', 'bot', NOW)).toBe(false);
    expect(tracker.isAnyoneTyping('c1', 'bot', NOW + 8_000)).toBe(false);
  });

  it('acepta un TTL personalizado y limpia por usuario, canal o todo', () => {
    const tracker = new TypingTracker();
    tracker.note('u1', 'c1', NOW);
    tracker.note('u1', 'c2', NOW);
    tracker.note('u2', 'c1', NOW);

    expect(tracker.isTyping('u1', 'c1', NOW, 1_000)).toBe(true);
    expect(tracker.isTyping('u1', 'c1', NOW + 1_000, 1_000)).toBe(false);

    tracker.clear('u1', 'c1');
    expect(tracker.isTyping('u1', 'c1', NOW)).toBe(false);
    expect(tracker.isTyping('u1', 'c2', NOW)).toBe(true);

    tracker.clear('u1');
    expect(tracker.isTyping('u1', 'c2', NOW)).toBe(false);
    expect(tracker.isTyping('u2', 'c1', NOW)).toBe(true);

    tracker.clear(undefined, 'c1');
    expect(tracker.isTyping('u2', 'c1', NOW)).toBe(false);

    tracker.note('u3', 'c3', NOW);
    tracker.clear();
    expect(tracker.isTyping('u3', 'c3', NOW)).toBe(false);
  });
});
