import { describe, expect, it } from 'vitest';
import {
  computeReadDelay,
  computeTypingMs,
  createSeededRng,
  planResponseTurn,
  planSegments,
  shouldDoubleText,
  shouldLateReply,
  shouldSelfCorrect,
  type ChannelActivity,
  type TimingConfig,
} from '../src/human/rhythm.js';

function timing(overrides: Partial<TimingConfig> = {}): TimingConfig {
  return {
    enabled: true,
    readDelayMinMs: 500,
    readDelayMaxMs: 2_500,
    perCharMs: 12,
    typingCharsPerSecond: 18,
    maxTypingMs: 8_000,
    segmentPauseMs: 650,
    burstChance: 0.18,
    maxBurstMessages: 3,
    doubleTextChance: 0.05,
    selfCorrectChance: 0.03,
    lateReplyChance: 0.08,
    lateReplyMinMs: 60_000,
    lateReplyMaxMs: 600_000,
    ...overrides,
  };
}

const fixed = (value: number): (() => number) => () => value;

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

describe('RNG determinista', () => {
  it('repite la misma secuencia para la misma semilla', () => {
    const first = createSeededRng(123_456);
    const second = createSeededRng(123_456);
    const values = Array.from({ length: 8 }, () => first());
    expect(values).toEqual(Array.from({ length: 8 }, () => second()));
    for (const value of values) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('produce planes idénticos con la misma semilla', () => {
    const input = {
      text: 'Primera frase corta. Segunda frase con algo más de contenido. Tercera frase para cerrar.',
      config: timing({ burstChance: 0.9, lateReplyChance: 0.5, doubleTextChance: 0.5 }),
      incomingText: 'Hey, ¿me cuentas algo?',
      warmth: 0.8,
      localHour: 21,
      activity: 'normal' as ChannelActivity,
    };
    const first = planResponseTurn({ ...input, rng: createSeededRng(42) });
    const second = planResponseTurn({ ...input, rng: createSeededRng(42) });
    expect(first).toEqual(second);
  });
});

describe('retardo de lectura', () => {
  it('siempre queda dentro del rango configurado', () => {
    const config = timing();
    const cases = [
      { chars: 0, mentioned: false, activity: 'quiet' as const, warmth: 0, localHour: 3 },
      { chars: 40, mentioned: true, activity: 'normal' as const, warmth: 0.5, localHour: 14 },
      { chars: 400, mentioned: false, activity: 'active' as const, warmth: 1, localHour: 18 },
      { chars: 5_000, mentioned: false, activity: 'quiet' as const, warmth: 1, localHour: 23 },
    ];

    for (const entry of cases) {
      const delay = computeReadDelay({ ...entry, config, rng: fixed(0.5) });
      expect(delay).toBeGreaterThanOrEqual(config.readDelayMinMs);
      expect(delay).toBeLessThanOrEqual(config.readDelayMaxMs);
      expect(delay).toBeGreaterThanOrEqual(0);
    }
  });

  it('reacciona a mención, actividad, calidez y hora', () => {
    const config = timing();
    const common = {
      chars: 400,
      config,
      rng: fixed(0.5),
      activity: 'normal' as const,
      warmth: 0.5,
      localHour: 14,
    };

    expect(computeReadDelay({ ...common, mentioned: true })).toBeLessThan(
      computeReadDelay({ ...common, mentioned: false }),
    );

    const quiet = computeReadDelay({ ...common, activity: 'quiet' });
    const active = computeReadDelay({ ...common, activity: 'active' });
    expect(quiet).toBeGreaterThan(active);

    expect(computeReadDelay({ ...common, warmth: 1 })).toBeLessThan(
      computeReadDelay({ ...common, warmth: 0 }),
    );
    expect(computeReadDelay({ ...common, localHour: 3 })).toBeGreaterThan(
      computeReadDelay({ ...common, localHour: 14 }),
    );
  });

  it('no devuelve negativos aunque la configuración venga mal', () => {
    const delay = computeReadDelay({
      chars: -50,
      config: timing({ readDelayMinMs: -500, readDelayMaxMs: -100, perCharMs: -3 }),
      rng: fixed(0.99),
      warmth: 5,
      localHour: 99,
    });
    expect(delay).toBeGreaterThanOrEqual(0);
  });

  it('se apaga con el bloque de ritmo desactivado', () => {
    const delay = computeReadDelay({
      chars: 500,
      config: timing({ enabled: false }),
      rng: fixed(0),
    });
    expect(delay).toBe(0);
  });
});

describe('tiempo de escritura', () => {
  it('calcula la velocidad con jitter y respeta el máximo', () => {
    const config = timing({ typingCharsPerSecond: 10, maxTypingMs: 10_000 });
    expect(computeTypingMs(50, config, fixed(0.5))).toBe(5_000);

    const slow = computeTypingMs(50, config, fixed(0));
    const fast = computeTypingMs(50, config, fixed(0.999));
    expect(slow).toBeGreaterThanOrEqual(4_250);
    expect(fast).toBeLessThanOrEqual(5_750);

    expect(computeTypingMs(100_000, config, fixed(0.99))).toBe(config.maxTypingMs);
  });

  it('no escribe nada si no hay caracteres o está desactivado', () => {
    const config = timing();
    expect(computeTypingMs(0, config, fixed(0.5))).toBe(0);
    expect(computeTypingMs(-40, config, fixed(0.5))).toBe(0);
    expect(computeTypingMs(100, timing({ enabled: false }), fixed(0.5))).toBe(0);
  });
});

describe('segmentación de respuestas', () => {
  it('devuelve un plan vacío para texto vacío', () => {
    const plan = planSegments('   \n\n ', timing(), fixed(0.5));
    expect(plan.segments).toEqual([]);
    expect(plan.typingMs).toBe(0);
    expect(plan.pauseMs).toBe(0);
    expect(plan.burst).toBe(false);
  });

  it('mantiene una respuesta corta en un solo mensaje', () => {
    const text = 'Hola, todo bien.';
    const plan = planSegments(text, timing({ burstChance: 1 }), fixed(0));
    expect(plan.segments).toHaveLength(1);
    expect(plan.segments[0]?.text).toBe(text);
    expect(plan.burst).toBe(false);
    expect(plan.segments[0]?.pauseAfterMs).toBe(0);
    expect(plan.typingMs).toBeGreaterThan(0);
  });

  it('hace ráfagas de 1..maxBurstMessages sin perder texto', () => {
    const text = Array.from(
      { length: 12 },
      (_, index) => `Esta es la frase ${index + 1} y tiene algo de contenido para probar el ritmo.`,
    ).join(' ');
    const config = timing({ burstChance: 1, maxBurstMessages: 3 });
    const plan = planSegments(text, config, createSeededRng(3));

    expect(plan.segments.length).toBeGreaterThanOrEqual(1);
    expect(plan.segments.length).toBeLessThanOrEqual(3);
    expect(plan.burst).toBe(true);
    for (const segment of plan.segments) {
      expect(segment.text.length).toBeGreaterThan(0);
      expect(segment.text.length).toBeLessThanOrEqual(1_900);
      expect(segment.typingMs).toBeGreaterThanOrEqual(0);
      expect(segment.pauseAfterMs).toBeGreaterThanOrEqual(0);
    }
    expect(plan.segments.at(-1)?.pauseAfterMs).toBe(0);
    expect(normalizeWhitespace(plan.segments.map((segment) => segment.text).join(' '))).toBe(
      normalizeWhitespace(text),
    );
  });

  it('parte un texto largo en el máximo de mensajes sin pasarse de Discord', () => {
    const text = Array.from(
      { length: 18 },
      (_, index) => `Parrafo largo numero ${index + 1} con varias ideas y suficiente relleno natural.`,
    ).join(' ');
    const config = timing({ burstChance: 0, maxBurstMessages: 2 });
    const plan = planSegments(text, config, fixed(0.5));

    expect(plan.segments.length).toBeGreaterThanOrEqual(1);
    expect(plan.segments.length).toBeLessThanOrEqual(2);
    for (const segment of plan.segments) {
      expect(segment.text.length).toBeLessThanOrEqual(1_900);
    }
    expect(normalizeWhitespace(plan.segments.map((segment) => segment.text).join(' '))).toBe(
      normalizeWhitespace(text),
    );
  });

  it('no rompe URLs, enlaces, negritas ni código inline', () => {
    const url = 'https://example.com/ruta?x=1&y=2';
    const inline = '`const x = 1;`';
    const italic = '*no me partas. gracias*';
    const spoiler = '||secreto. no lo cuentes||';
    const text = `**Ojo**. Mira esto: ${url}, luego dime ${inline} con ${italic} y ${spoiler}. ¿Te sirve?`;
    const config = timing({ burstChance: 1, maxBurstMessages: 3 });
    const plan = planSegments(text, config, createSeededRng(5));
    const joined = plan.segments.map((segment) => segment.text).join(' ');

    expect(plan.segments.length).toBeGreaterThanOrEqual(2);
    expect(plan.segments.length).toBeLessThanOrEqual(3);
    expect(joined).toContain(url);
    expect(joined).toContain('**Ojo**');
    expect(joined).toContain(inline);
    expect(joined).toContain(italic);
    expect(joined).toContain(spoiler);

    for (const segment of plan.segments) {
      if (segment.text.includes('http')) expect(segment.text).toContain(url);
      const marks = segment.text.match(/\*\*/g)?.length ?? 0;
      expect(marks % 2).toBe(0);
    }
  });

  it('respeta el máximo de mensajes cuando la ráfaga pide más', () => {
    const text = Array.from(
      { length: 20 },
      (_, index) => `Frase corta ${index + 1}.`,
    ).join(' ');
    const plan = planSegments(
      text,
      timing({ burstChance: 1, maxBurstMessages: 2 }),
      fixed(0),
    );
    expect(plan.segments.length).toBeGreaterThanOrEqual(1);
    expect(plan.segments.length).toBeLessThanOrEqual(2);
  });

  it('no genera tiempos negativos aunque la configuración sea inválida', () => {
    const plan = planSegments(
      'Una frase. Otra frase. Y una tercera para probar.',
      timing({
        readDelayMinMs: -10,
        readDelayMaxMs: -5,
        perCharMs: -1,
        typingCharsPerSecond: -3,
        maxTypingMs: -100,
        segmentPauseMs: -50,
        burstChance: -1,
        maxBurstMessages: 3,
      }),
      fixed(0.5),
    );
    expect(plan.typingMs).toBeGreaterThanOrEqual(0);
    expect(plan.pauseMs).toBeGreaterThanOrEqual(0);
    for (const segment of plan.segments) {
      expect(segment.typingMs).toBeGreaterThanOrEqual(0);
      expect(segment.pauseAfterMs).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('probabilidades', () => {
  it('respuesta tardía respeta el umbral y los límites', () => {
    const config = timing({ lateReplyChance: 0.5 });
    expect(shouldLateReply(config, fixed(0.49))).toBe(true);
    expect(shouldLateReply(config, fixed(0.5))).toBe(false);
    expect(shouldLateReply(config, fixed(0.99))).toBe(false);
    expect(shouldLateReply(timing({ lateReplyChance: 0 }), fixed(0))).toBe(false);
    expect(shouldLateReply(timing({ enabled: false, lateReplyChance: 1 }), fixed(0))).toBe(false);
    expect(
      shouldLateReply(
        timing({ lateReplyChance: 1, lateReplyMinMs: 0, lateReplyMaxMs: 0 }),
        fixed(0),
      ),
    ).toBe(false);
  });

  it('double text exige conversación cálida cuando se conoce la calidez', () => {
    const config = timing({ doubleTextChance: 1 });
    expect(shouldDoubleText(config, fixed(0), { warmth: 0.8 })).toBe(true);
    expect(shouldDoubleText(config, fixed(0), { warmth: 0.2 })).toBe(false);
    expect(shouldDoubleText(config, fixed(0), { warmth: 0.8, allowed: false })).toBe(false);
    expect(shouldDoubleText(timing({ doubleTextChance: 0 }), fixed(0), { warmth: 1 })).toBe(false);
  });

  it('autocorrección respeta probabilidad y permiso', () => {
    const config = timing({ selfCorrectChance: 0.5 });
    expect(shouldSelfCorrect(config, fixed(0.49))).toBe(true);
    expect(shouldSelfCorrect(config, fixed(0.5))).toBe(false);
    expect(shouldSelfCorrect(config, fixed(0.1), false)).toBe(false);
    expect(shouldSelfCorrect(timing({ selfCorrectChance: 0 }), fixed(0))).toBe(false);
  });
});

describe('planificación del turno', () => {
  it('devuelve un plan vacío para una respuesta vacía', () => {
    const plan = planResponseTurn({
      text: '   ',
      config: timing(),
      rng: fixed(0.5),
    });
    expect(plan.segments).toEqual([]);
    expect(plan.readDelayMs).toBe(0);
    expect(plan.typingMs).toBe(0);
    expect(plan.totalDelayMs).toBe(0);
    expect(plan.lateReplyMs).toBeUndefined();
    expect(plan.doubleText).toBeUndefined();
    expect(plan.selfCorrect).toBeUndefined();
    expect(plan.reason).toBe('sin texto');
  });

  it('suma lectura, escritura, pausas y respuesta tardía', () => {
    const config = timing({
      burstChance: 1,
      maxBurstMessages: 3,
      lateReplyChance: 1,
      lateReplyMinMs: 60_000,
      lateReplyMaxMs: 120_000,
      doubleTextChance: 0,
      selfCorrectChance: 0,
    });
    const plan = planResponseTurn({
      text: 'Primera frase corta. Segunda frase con más contenido. Tercera frase para terminar.',
      config,
      rng: createSeededRng(9),
      incomingText: '¿Me respondes esto?',
      localHour: 20,
    });

    expect(plan.lateReplyMs).toBeDefined();
    expect(plan.lateReplyMs).toBeGreaterThanOrEqual(60_000);
    expect(plan.lateReplyMs).toBeLessThanOrEqual(120_000);

    const pauses = plan.segments.reduce((sum, segment) => sum + segment.pauseAfterMs, 0);
    expect(plan.typingMs).toBe(
      plan.segments.reduce((sum, segment) => sum + segment.typingMs, 0),
    );
    expect(plan.totalDelayMs).toBe(plan.readDelayMs + plan.typingMs + pauses + plan.lateReplyMs!);
    expect(plan.totalDelayMs).toBeGreaterThanOrEqual(0);
    expect(plan.reason).toContain('respuesta tardía');
  });

  it('activa double text y autocorrección solo cuando corresponde', () => {
    const config = timing({
      burstChance: 0,
      lateReplyChance: 0,
      doubleTextChance: 1,
      selfCorrectChance: 1,
    });
    const warm = planResponseTurn({
      text: 'Hola, me alegra leerte.',
      config,
      rng: fixed(0),
      warmth: 0.8,
    });
    expect(warm.doubleText).toBe(true);
    expect(warm.selfCorrect).toBe(true);
    expect(warm.reason).toContain('doble mensaje');
    expect(warm.reason).toContain('autocorrección');

    const cold = planResponseTurn({
      text: 'Hola, me alegra leerte.',
      config,
      rng: fixed(0),
      warmth: 0.2,
    });
    expect(cold.doubleText).toBeUndefined();
    expect(cold.selfCorrect).toBe(true);
  });

  it('respeta doubleTextChance en cero al planificar el turno', () => {
    const plan = planResponseTurn({
      text: 'Hola, me alegra leerte.',
      config: timing({ burstChance: 0, lateReplyChance: 0, doubleTextChance: 0 }),
      rng: fixed(0),
      warmth: 1,
    });
    expect(plan.doubleText).toBeUndefined();
    expect(plan.reason).not.toContain('doble mensaje');
  });

  it('puede cancelar las decisiones desde el llamador', () => {
    const config = timing({
      burstChance: 0,
      lateReplyChance: 1,
      doubleTextChance: 1,
      selfCorrectChance: 1,
    });
    const plan = planResponseTurn({
      text: 'Una respuesta cualquiera.',
      config,
      rng: fixed(0),
      warmth: 1,
      allowLateReply: false,
      allowDoubleText: false,
      allowSelfCorrect: false,
    });
    expect(plan.lateReplyMs).toBeUndefined();
    expect(plan.doubleText).toBeUndefined();
    expect(plan.selfCorrect).toBeUndefined();
  });

  it('con el ritmo desactivado no añade esperas ni decisiones', () => {
    const plan = planResponseTurn({
      text: 'Una respuesta cualquiera.',
      config: timing({
        enabled: false,
        burstChance: 1,
        lateReplyChance: 1,
        doubleTextChance: 1,
        selfCorrectChance: 1,
      }),
      rng: fixed(0),
      warmth: 1,
    });
    expect(plan.readDelayMs).toBe(0);
    expect(plan.typingMs).toBe(0);
    expect(plan.totalDelayMs).toBe(0);
    expect(plan.lateReplyMs).toBeUndefined();
    expect(plan.doubleText).toBeUndefined();
    expect(plan.selfCorrect).toBeUndefined();
    expect(plan.reason).toContain('ritmo desactivado');
  });
});

describe('respuestas largas', () => {
  it('se parten en varios mensajes aunque la rafaga sea por azar', () => {
    const text =
      'Primer parrafo con bastante contenido para que la respuesta sea larga y natural de leer. '.repeat(4) +
      '\n\n' +
      'Segundo parrafo con mas contenido y una idea distinta que merece su propio mensaje.';
    const plan = planSegments(text, timing({ burstChance: 0 }));
    expect(plan.segments.length).toBeGreaterThanOrEqual(2);
  });
});
