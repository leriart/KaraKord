import { describe, expect, it } from 'vitest';
import {
  decideReplyShape,
  detectSignals,
  median,
  type ReplyShapeInput,
} from '../src/human/replyShape.js';

/**
 * Fábrica local de entradas ficticias. Nunca usa nombres, IDs ni contenido real.
 * Los largos por defecto simulan una charla tranquila de mensajes medianos.
 */
function input(overrides: Partial<ReplyShapeInput> = {}): ReplyShapeInput {
  return {
    incoming: 'hola',
    isDM: false,
    direct: false,
    recentHumanLengths: [12, 18, 20],
    recentBotLengths: [],
    ...overrides,
  };
}

/** Texto de charla corta, sin señales fuertes, de 39 caracteres. */
const CASUAL_LINE = 'jaja qué bueno, todo tranquilo por acá';

/** Pregunta reflexiva larga (>220 caracteres) sin pedir detalle explícito. */
const REFLECTIVE_QUESTION =
  'Últimamente pienso mucho en cómo cambia la gente con los años. No sé si será la edad ' +
  'o las experiencias, pero noto que mis amistades y yo ya no hablamos de las mismas ' +
  'cosas que antes. A veces me pregunto si uno se vuelve más selectivo con el tiempo o ' +
  'si simplemente deja de tener paciencia para ciertas cosas. ¿Crees que es normal que ' +
  'las conversaciones se vuelvan más tranquilas y menos intensas?';

describe('registro base y espejo', () => {
  it('responde con una línea a un mensaje casual muy corto', () => {
    const shape = decideReplyShape(input({ incoming: 'jaja sí', recentHumanLengths: [] }));
    expect(shape.register).toBe('one_liner');
    expect(shape.maxMessages).toBe(1);
    expect(shape.targetChars).toBeGreaterThanOrEqual(50);
    expect(shape.targetChars).toBeLessThanOrEqual(60);
    expect(shape.signals.casual).toBe(true);
  });

  it('no permite doble mensaje ni partición en una charla corta de servidor sin mención', () => {
    const shape = decideReplyShape(
      input({ incoming: CASUAL_LINE, lastBotTurnMessages: 3 }),
    );
    expect(shape.allowDoubleText).toBe(false);
    expect(shape.maxMessages).toBe(1);
    expect(shape.register).toBe('short');
  });

  it('desarrolla una pregunta de fondo en un solo mensaje', () => {
    const shape = decideReplyShape(input({ incoming: REFLECTIVE_QUESTION, direct: true }));
    expect(REFLECTIVE_QUESTION.length).toBeGreaterThan(220);
    expect(shape.register).toBe('medium');
    expect(shape.maxMessages).toBe(1);
    expect(shape.allowDoubleText).toBe(false);
    expect(shape.guidance).toContain('un solo mensaje');
  });

  it('se extiende cuando le piden detalle explícito', () => {
    const shape = decideReplyShape(
      input({ incoming: 'Explícame paso a paso cómo funciona X', direct: true }),
    );
    expect(shape.register).toBe('long');
    expect(shape.maxMessages).toBeGreaterThanOrEqual(2);
    expect(shape.signals.asksForDetail).toBe(true);
  });

  it('acompaña sin sermonear ante un desahogo corto', () => {
    const shape = decideReplyShape(input({ incoming: 'me siento muy triste y no puedo más' }));
    expect(shape.register).toBe('short');
    expect(shape.signals.emotional).toBe(true);
    expect(shape.guidance).toMatch(/acompañ/i);
  });
});

describe('ajustes dinámicos', () => {
  it('baja un registro y recorta cuando hay presión para callar', () => {
    const base = decideReplyShape(input({ incoming: CASUAL_LINE }));
    const pressured = decideReplyShape(input({ incoming: CASUAL_LINE, pressure: 0.6 }));

    expect(base.register).toBe('short');
    expect(pressured.register).toBe('one_liner');
    expect(pressured.targetChars).toBeLessThan(base.targetChars);
  });

  it('baja un registro cuando el bot escribe mucho más que los humanos', () => {
    const base = decideReplyShape(
      input({ incoming: CASUAL_LINE, recentHumanLengths: [30, 30, 30] }),
    );
    const talkative = decideReplyShape(
      input({
        incoming: CASUAL_LINE,
        recentHumanLengths: [30, 30, 30],
        recentBotLengths: [120, 120, 120],
      }),
    );

    expect(base.register).toBe('short');
    expect(talkative.register).toBe('one_liner');
  });

  it('limita a short en un grupo de 3 o más sin mención', () => {
    const shape = decideReplyShape(
      input({ incoming: REFLECTIVE_QUESTION, humans: 4, direct: false }),
    );
    expect(['one_liner', 'short']).toContain(shape.register);
  });

  it('recorta con la energía baja y respeta la llamada directa de fondo', () => {
    const base = decideReplyShape(input({ incoming: CASUAL_LINE }));
    const tired = decideReplyShape(input({ incoming: CASUAL_LINE, energy: 0.2 }));
    expect(tired.targetChars).toBeLessThan(base.targetChars);

    const deepDirect = decideReplyShape(
      input({ incoming: REFLECTIVE_QUESTION, direct: true, energy: 0.1 }),
    );
    expect(deepDirect.register).toBe('medium');
  });

  it('acota maxChars con el tope configurado y mantiene targetChars dentro', () => {
    const shape = decideReplyShape(
      input({ incoming: 'Explícame paso a paso cómo funciona X', hardMaxChars: 120 }),
    );
    expect(shape.maxChars).toBeLessThanOrEqual(120);
    expect(shape.targetChars).toBeLessThanOrEqual(shape.maxChars);

    const tight = decideReplyShape(
      input({ incoming: 'Explícame paso a paso cómo funciona X', hardMaxChars: 60 }),
    );
    expect(tight.maxChars).toBeLessThanOrEqual(60);
    expect(tight.targetChars).toBeGreaterThanOrEqual(50);
    expect(tight.targetChars).toBeLessThanOrEqual(tight.maxChars);
  });

  it('no marca hablador a un bot normal frente a mensajes humanos muy cortos', () => {
    const shape = decideReplyShape(
      input({
        incoming: CASUAL_LINE,
        recentHumanLengths: [20, 30, 15],
        recentBotLengths: [90, 120, 80],
      }),
    );
    // 90 / max(20, 40) = 2.25, por debajo del umbral de 2.5.
    expect(shape.register).toBe('short');
    expect(shape.notes.some((note) => note.includes('los de los demás'))).toBe(false);
  });

  it('mantiene el desarrollo en una pregunta de fondo dirigida al bot', () => {
    const shape = decideReplyShape(
      input({
        incoming: REFLECTIVE_QUESTION,
        direct: true,
        recentHumanLengths: [20, 30, 15],
        recentBotLengths: [90, 120, 80],
      }),
    );
    expect(shape.register).toBe('medium');
    expect(shape.maxMessages).toBe(1);
  });

  it('recorta por presión sin bajar el registro de una pregunta de fondo dirigida', () => {
    const base = decideReplyShape(
      input({
        incoming: REFLECTIVE_QUESTION,
        direct: true,
        recentHumanLengths: [20, 30, 15],
        recentBotLengths: [90, 120, 80],
      }),
    );
    const pressured = decideReplyShape(
      input({
        incoming: REFLECTIVE_QUESTION,
        direct: true,
        recentHumanLengths: [20, 30, 15],
        recentBotLengths: [90, 120, 80],
        pressure: 0.6,
      }),
    );
    expect(pressured.register).toBe('medium');
    expect(pressured.targetChars).toBeLessThan(base.targetChars);
  });
});

describe('doble mensaje', () => {
  it('lo permite solo en un MD casual con todo a favor', () => {
    const shape = decideReplyShape(
      input({ incoming: 'jaja sí', isDM: true, direct: true }),
    );
    expect(shape.allowDoubleText).toBe(true);
    expect(shape.maxMessages).toBe(1);
  });

  it('es independiente de la partición en mensajes', () => {
    const shape = decideReplyShape(
      input({ incoming: CASUAL_LINE, isDM: true, direct: true }),
    );
    expect(shape.register).toBe('short');
    expect(shape.maxMessages).toBe(2);
    expect(shape.allowDoubleText).toBe(true);
  });

  it('se apaga tras un turno del bot con varios mensajes', () => {
    const shape = decideReplyShape(
      input({ incoming: 'jaja sí', isDM: true, direct: true, lastBotTurnMessages: 2 }),
    );
    expect(shape.allowDoubleText).toBe(false);
  });
});

describe('señales', () => {
  it('detecta interrogativos sin signo, con acentos y mayúsculas', () => {
    expect(detectSignals('COMO funciona esto').question).toBe(true);
    expect(detectSignals('Dónde vives').question).toBe(true);
    expect(detectSignals('cuánto cuesta').question).toBe(true);
    expect(detectSignals('¿Qué tal?').question).toBe(true);
    expect(detectSignals('jaja qué bueno').question).toBe(false);
  });

  it('una sola pregunta no se convierte en planteo de fondo', () => {
    const signals = detectSignals('¿Qué tal?');
    expect(signals.question).toBe(true);
    expect(signals.deep).toBe(false);
    expect(signals.casual).toBe(true);
  });

  it('reconoce petición de detalle y desahogo con acentos y mayúsculas', () => {
    expect(detectSignals('EXPLÍCAME con detalle').asksForDetail).toBe(true);
    expect(detectSignals('Me siento fatal').emotional).toBe(true);
    expect(detectSignals('jaja sí').casual).toBe(true);
  });

  it('calcula la mediana sin mutar la entrada', () => {
    const values = [30, 10, 20];
    expect(median(values)).toBe(20);
    expect(values).toEqual([30, 10, 20]);
    expect(median([])).toBe(0);
    expect(median([10, 20])).toBe(15);
  });
});

describe('invariantes', () => {
  const variants: ReplyShapeInput[] = [
    input({ incoming: 'jaja sí' }),
    input({ incoming: '¿qué tal?', isDM: true, direct: true }),
    input({ incoming: 'me siento mal', pressure: 0.8, energy: 0.2 }),
    input({
      incoming: 'Explícame paso a paso cómo funciona el motor',
      hardMaxChars: 100,
      direct: true,
    }),
    input({ incoming: 'palabra '.repeat(40), humans: 4 }),
    input({
      incoming: '¿Por qué crees que pasa esto? Porque no lo entiendo, pero me gustaría saberlo.',
      recentHumanLengths: [],
      recentBotLengths: [200, 210, 220],
      pressure: 1,
    }),
    input({ incoming: REFLECTIVE_QUESTION, engagement: 0.9, direct: true }),
  ];

  it('mantiene cotas y textos útiles en todos los casos', () => {
    for (const variant of variants) {
      const shape = decideReplyShape(variant);
      expect(shape.maxMessages).toBeGreaterThanOrEqual(1);
      expect(shape.maxMessages).toBeLessThanOrEqual(3);
      expect(shape.targetChars).toBeGreaterThanOrEqual(50);
      expect(shape.targetChars).toBeLessThanOrEqual(shape.maxChars);
      expect(shape.guidance.length).toBeGreaterThan(0);
      expect(shape.notes.length).toBeGreaterThan(0);
      expect(shape.notes.length).toBeLessThanOrEqual(5);
    }
  });
});
