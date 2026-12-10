import { describe, expect, it } from 'vitest';
import {
  decideFollowUp,
  validateFollowUpDraft,
  type FollowUpTrigger,
} from '../src/human/followUp.js';
import type { MessageRecord } from '../src/memory/store.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const CLOCK = 2_000_000_000_000;

let seq = 0;

/** Fábrica local de mensajes ficticios; nunca usa nombres o IDs reales. */
function rec(
  role: MessageRecord['role'],
  userId: string,
  createdAt: number,
  options: { id?: string; name?: string; content?: string; isDm?: boolean } = {},
): MessageRecord {
  seq += 1;
  return {
    id: options.id ?? `m${seq}`,
    channelId: 'channel-1',
    userId: role === 'assistant' ? 'bot' : userId,
    authorName: role === 'assistant' ? 'bot' : options.name ?? userId,
    role,
    content: options.content ?? 'hola',
    createdAt,
    isDm: options.isDm ?? false,
  };
}

function decide(
  history: MessageRecord[],
  trigger: FollowUpTrigger,
  extra: Partial<Parameters<typeof decideFollowUp>[0]> = {},
) {
  return decideFollowUp({ history, trigger, now: CLOCK, isDM: false, ...extra });
}

describe('el caso real: insistir sin respuesta', () => {
  it('bloquea el retome cuando ya insistió una vez', () => {
    const humanAt = CLOCK - 2 * HOUR - 30 * MIN;
    const history = [
      rec('user', 'ana', humanAt, { name: 'Ana', content: '¿Te cuento lo del trabajo?' }),
      rec('assistant', 'bot', humanAt + 1 * MIN, { content: 'Claro, cuéntame.' }),
      rec('assistant', 'bot', humanAt + 2 * MIN, { content: '¿Qué pasó al final?' }),
      rec('assistant', 'bot', humanAt + 30 * MIN, { content: 'Me quedé con la duda de cómo siguió.' }),
    ];

    const decision = decide(history, 'conversation_check');

    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('already_insisted');
    expect(decision.mode).toBe('none');
    expect(decision.priorAttempts).toBe(1);
    expect(decision.maxAttempts).toBe(1);
    expect(decision.unansweredBotMessages).toBe(3);
    expect(decision.openQuestion).toBe('¿Qué pasó al final?');
    expect(decision.notes.some((note) => note.includes('ya insististe 1 vez'))).toBe(true);
  });

  it('permite un chequeo amable antes del primer retome', () => {
    const humanAt = CLOCK - 31 * MIN;
    const history = [
      rec('user', 'ana', humanAt, { name: 'Ana', content: '¿Te cuento lo del trabajo?' }),
      rec('assistant', 'bot', humanAt + 1 * MIN, { content: 'Te escucho, cuéntame.' }),
      rec('assistant', 'bot', humanAt + 2 * MIN, {
        content: '¿Qué pasó con lo del trabajo?',
      }),
    ];

    const decision = decide(history, 'conversation_check');

    expect(decision.allowed).toBe(true);
    expect(decision.mode).toBe('gentle_check_in');
    expect(decision.reason).toBe('one_nudge');
    expect(decision.priorAttempts).toBe(0);
    expect(decision.openQuestion).toBe('¿Qué pasó con lo del trabajo?');
    expect(decision.notes.some((note) => note.includes('no repitas la pregunta'))).toBe(true);
  });
});

describe('espera mínima', () => {
  it('rechaza por pronto e indica cuándo podría retomar', () => {
    const botAt = CLOCK - 3 * MIN;
    const history = [
      rec('user', 'ana', CLOCK - 5 * MIN, { name: 'Ana', content: 'Vale, gracias.' }),
      rec('assistant', 'bot', botAt, { content: 'Un gusto.' }),
    ];

    const decision = decide(history, 'conversation_check', { isDM: true });

    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('too_soon');
    expect(decision.earliestAt).toBe(botAt + 10 * MIN);
  });

  it('duplica la espera cuando hubo un retome previo', () => {
    const botAt = CLOCK - 15 * MIN;
    const history = [
      rec('user', 'ana', CLOCK - 40 * MIN, { name: 'Ana', content: 'Luego te escribo.' }),
      rec('assistant', 'bot', CLOCK - 39 * MIN, { content: 'Te leo.' }),
      rec('assistant', 'bot', botAt, { content: '¿Seguimos con lo de ayer?' }),
    ];

    const decision = decide(history, 'conversation_check', { isDM: true, warmth: 0.7 });

    expect(decision.reason).toBe('too_soon');
    expect(decision.priorAttempts).toBe(1);
    expect(decision.earliestAt).toBe(botAt + 20 * MIN);
  });
});

describe('segundo mensaje tras responder', () => {
  it('permite un pensamiento breve si el bloque es corto', () => {
    const history = [
      rec('user', 'ana', CLOCK - 2 * MIN, { name: 'Ana' }),
      rec('assistant', 'bot', CLOCK - 1 * MIN, { content: 'Buenas, ¿y tú cómo lo llevas?' }),
    ];

    const decision = decide(history, 'after_reply');

    expect(decision.allowed).toBe(true);
    expect(decision.mode).toBe('new_thought');
    expect(decision.reason).toBe('room_for_a_thought');
  });

  it('rechaza un bloque que ya tiene dos mensajes', () => {
    const history = [
      rec('user', 'ana', CLOCK - 3 * MIN, { name: 'Ana' }),
      rec('assistant', 'bot', CLOCK - 2 * MIN, { content: 'Una cosa.' }),
      rec('assistant', 'bot', CLOCK - 1 * MIN, { content: 'Y otra.' }),
    ];

    expect(decide(history, 'after_reply').reason).toBe('already_said_enough');
  });

  it('rechaza un bloque de más de 500 caracteres', () => {
    const history = [
      rec('user', 'ana', CLOCK - 2 * MIN, { name: 'Ana' }),
      rec('assistant', 'bot', CLOCK - 1 * MIN, { content: 'palabra '.repeat(63) }),
    ];

    expect(decide(history, 'after_reply').reason).toBe('already_said_enough');
  });

  it('rechaza cuando hay presión para callar', () => {
    const history = [
      rec('user', 'ana', CLOCK - 2 * MIN, { name: 'Ana' }),
      rec('assistant', 'bot', CLOCK - 1 * MIN, { content: 'Buenas.' }),
    ];

    expect(decide(history, 'after_reply', { pressure: 0.5 }).reason).toBe('talking_too_much');
  });

  it('el horario silencioso no impide cerrar la respuesta', () => {
    const history = [
      rec('user', 'ana', CLOCK - 2 * MIN, { name: 'Ana' }),
      rec('assistant', 'bot', CLOCK - 1 * MIN, { content: 'Buenas.' }),
    ];

    expect(decide(history, 'after_reply', { quietHours: true }).allowed).toBe(true);
  });
});

describe('cierres, silencio y conversación enfriada', () => {
  it('respeta un cierre humano', () => {
    const history = [
      rec('user', 'ana', CLOCK - 2 * MIN, { name: 'Ana', content: 'Gracias, hasta luego.' }),
      rec('assistant', 'bot', CLOCK - 1 * MIN, { content: '¿Algo más?' }),
    ];

    expect(decide(history, 'conversation_check', { closed: true }).reason).toBe('closed');
  });

  it('respeta el horario silencioso', () => {
    const history = [
      rec('user', 'ana', CLOCK - 5 * MIN, { name: 'Ana' }),
      rec('assistant', 'bot', CLOCK - 1 * MIN, { content: '¿Seguimos?' }),
    ];

    expect(decide(history, 'conversation_check', { quietHours: true }).reason).toBe('quiet_hours');
  });

  it('no retoma un tema de hace más de 6 h en servidor', () => {
    const history = [
      rec('user', 'ana', CLOCK - 7 * HOUR, { name: 'Ana', content: '¿Qué opinas?' }),
      rec('assistant', 'bot', CLOCK - 7 * HOUR + 10 * MIN, { content: 'Puede ser.' }),
    ];

    expect(decide(history, 'conversation_check').reason).toBe('stale');
  });

  it('no insiste si el último en hablar fue un humano', () => {
    const history = [
      rec('assistant', 'bot', CLOCK - 3 * HOUR, { content: 'Ahí lo dejo.' }),
      rec('user', 'beto', CLOCK - 1 * HOUR, { name: 'Beto', content: 'Ya lo vi.' }),
    ];

    expect(decide(history, 'silence').reason).toBe('not_last_speaker');
  });
});

describe('tope de retomes', () => {
  const recent = (): MessageRecord[] => [
    rec('user', 'ana', CLOCK - 5 * MIN, { name: 'Ana', content: 'Vale.' }),
    rec('assistant', 'bot', CLOCK - 3 * MIN, { content: '¿Te cuento algo más?' }),
  ];

  it('cero retomes con presión alta', () => {
    const decision = decide(recent(), 'conversation_check', { pressure: 0.7 });

    expect(decision.maxAttempts).toBe(0);
    expect(decision.reason).toBe('not_welcome_now');
  });

  it('cero retomes si nadie retoma al bot', () => {
    const decision = decide(recent(), 'conversation_check', { engagement: 0.1 });

    expect(decision.maxAttempts).toBe(0);
    expect(decision.reason).toBe('not_welcome_now');
  });

  it('permite un segundo retome en MD con calidez alta', () => {
    const history = [
      rec('user', 'ana', CLOCK - 40 * MIN, { name: 'Ana', content: 'Luego hablamos.' }),
      rec('assistant', 'bot', CLOCK - 39 * MIN, { content: 'Te leo.' }),
      rec('assistant', 'bot', CLOCK - 21 * MIN, {
        content: '¿Cómo te fue con lo de la mudanza?',
      }),
    ];

    const decision = decide(history, 'conversation_check', { isDM: true, warmth: 0.7 });

    expect(decision.maxAttempts).toBe(2);
    expect(decision.priorAttempts).toBe(1);
    expect(decision.allowed).toBe(true);
    expect(decision.mode).toBe('gentle_check_in');
  });
});

describe('retome programado', () => {
  it('puede hablar de algo nuevo si el último fue humano', () => {
    const history = [
      rec('assistant', 'bot', CLOCK - 2 * HOUR, { content: 'Que tengas buen día.' }),
      rec('user', 'ana', CLOCK - 10 * MIN, { name: 'Ana', content: '¡Igualmente!' }),
    ];

    const decision = decide(history, 'scheduled');

    expect(decision.allowed).toBe(true);
    expect(decision.mode).toBe('new_thought');
    expect(decision.reason).toBe('scheduled_topic');
  });
});

describe('validador del borrador', () => {
  const botHistory = (): MessageRecord[] => [
    rec('assistant', 'bot', CLOCK - 30 * MIN, {
      content: '¿Viste la película que te recomendé el otro día?',
    }),
    rec('assistant', 'bot', CLOCK - 20 * MIN, {
      content:
        'Al final me quedé pensando en lo que dijiste del viaje y creo que tienes razón en casi todo.',
    }),
  ];

  const check = (draft: string, history = botHistory()) =>
    validateFollowUpDraft(draft, history, { now: CLOCK });

  it('rechaza una excusa de corte inventada', () => {
    expect(check('Se me cortó la pregunta y la dejo entera: ¿qué tal el finde?').reason).toBe(
      'fake_excuse',
    );
    expect(check('Me quedó una frase a medias y quería cerrarla.').reason).toBe('fake_excuse');
  });

  it('rechaza la misma pregunta con una palabra cambiada', () => {
    expect(check('¿Viste la serie que te recomendé el otro día?').reason).toBe(
      'repeated_question',
    );
  });

  it('rechaza un texto casi idéntico a uno previo', () => {
    expect(
      check(
        'Al final me quedé pensando en lo que dijiste del viaje y creo que tienes razón en casi todas las cosas.',
      ).reason,
    ).toBe('duplicate');
  });

  it('rechaza un borrador vacío', () => {
    expect(check('   ').reason).toBe('empty');
  });

  it('acepta un comentario nuevo', () => {
    expect(check('Me acordé de que mañana dan lluvia por tu zona; abrígate.').ok).toBe(true);
  });
});

describe('casos límite', () => {
  it('no revienta con historial vacío', () => {
    const decision = decideFollowUp({
      history: [],
      trigger: 'conversation_check',
      now: CLOCK,
      isDM: false,
    });

    expect(decision.allowed).toBe(true);
    expect(decision.reason).toBe('one_nudge');
    expect(decision.unansweredBotMessages).toBe(0);
    expect(decision.priorAttempts).toBe(0);
    expect(validateFollowUpDraft('Un comentario nuevo.', [], { now: CLOCK }).ok).toBe(true);
  });

  it('ignora mensajes de sistema', () => {
    const history = [
      rec('system', 'system', CLOCK - 10 * MIN, { content: 'canal creado' }),
      rec('user', 'ana', CLOCK - 5 * MIN, { name: 'Ana', content: 'Hola.' }),
      rec('assistant', 'bot', CLOCK - 1 * MIN, { content: '¿Qué tal?' }),
    ];

    const decision = decide(history, 'conversation_check');

    expect(decision.unansweredBotMessages).toBe(1);
    expect(decision.openQuestion).toBe('¿Qué tal?');
  });
});
