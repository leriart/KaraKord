import { describe, expect, it } from 'vitest';
import {
  detectHumor,
  humorLicense,
  humorReaction,
  type HumorDetection,
  type HumorLicense,
  type HumorLicenseInput,
} from '../src/human/humor.js';

/**
 * Fábrica local de entradas ficticias. Nunca usa nombres, IDs ni contenido real.
 * El humor se prueba con frases genéricas y deterministas, sin azar ni reloj.
 */
function license(overrides: Partial<HumorLicenseInput> = {}): HumorLicense {
  return humorLicense({ incoming: 'hola', direct: false, ...overrides });
}

/** Mensajes que sí contienen alguna marca de broma, ironía o exageración. */
const POSITIVE_SAMPLES: Array<{ text: string; joking: boolean }> = [
  { text: 'jajaja no puedo creerlo', joking: true },
  { text: 'JAJAJA qué bueno', joking: true },
  { text: 'xd', joking: true },
  { text: 'lol eso fue increíble', joking: true },
  { text: 'jsjsjs', joking: true },
  { text: 'me muero 😂', joking: true },
  { text: 'literalmente mil años esperando esto', joking: false },
  { text: 'es broma, respira', joking: true },
  { text: 'te crees gracioso?', joking: false },
  { text: 'qué "genial" todo, seguro que sí', joking: false },
  { text: 'nótese el sarcasmo: experto en nada', joking: false },
  { text: 'eso es como si un pingüino dirigiera un banco', joking: false },
  { text: 'no puede ser!!!', joking: false },
  { text: 'en serio?? me estás vacilando', joking: true },
  { text: 'eso fue… 😏 interesante', joking: false },
  { text: '/s claro que sí', joking: false },
  { text: 'just kidding, todo bien', joking: true },
];

/** Mensajes serios, neutros o con malas noticias: no son broma. */
const NEGATIVE_SAMPLES: string[] = [
  'hola, ¿cómo estás?',
  '¿me estás diciendo que no hay plazas?',
  'se murió mi abuelo ayer 😢',
  'despidieron a mi compañero hoy 😂',
  'tengo cáncer, estoy en tratamiento',
  'hubo un accidente en la carretera',
  'necesito que me expliques el informe antes del viernes',
  'la reunión es a las diez',
  'mi hermana está en el hospital',
  'no es broma, va en serio',
];

function expectDetectionShape(detection: HumorDetection): void {
  expect(detection.score).toBeGreaterThanOrEqual(0);
  expect(detection.score).toBeLessThanOrEqual(1);
  expect(Array.isArray(detection.signals)).toBe(true);
  expect(typeof detection.joking).toBe('boolean');
}

describe('detectHumor: mensajes que sí bromean', () => {
  it('detecta al menos doce ejemplos variados con alguna marca', () => {
    expect(POSITIVE_SAMPLES.length).toBeGreaterThanOrEqual(12);
    for (const sample of POSITIVE_SAMPLES) {
      const detection = detectHumor(sample.text);
      expectDetectionShape(detection);
      expect(detection.score).toBeGreaterThan(0);
      expect(detection.signals.length).toBeGreaterThan(0);
      expect(detection.joking).toBe(sample.joking);
    }
  });

  it('reconoce cada familia de señales', () => {
    expect(detectHumor('jajaja').signals).toContain('risas escritas');
    expect(detectHumor('me muero 😂').signals).toContain('emoji de risa');
    expect(detectHumor('me muero 😂').signals).toContain('exageración');
    expect(detectHumor('nótese el sarcasmo').signals).toContain('ironía');
    expect(detectHumor('es como si lloviera dinero').signals).toContain('comparación absurda');
    expect(detectHumor('no puede ser!!!').signals).toContain('puntuación expresiva');
    expect(detectHumor('es broma').signals).toContain('frase de broma');
    expect(detectHumor('qué "genial" todo').signals).toContain('comillas irónicas');
  });

  it('acumula varias señales hasta acercarse a 1', () => {
    const detection = detectHumor('literalmente me muero 😂 es como si todo fuera perfecto!!!');
    expect(detection.score).toBeGreaterThanOrEqual(0.8);
    expect(detection.joking).toBe(true);
  });
});

describe('detectHumor: mensajes que no bromean', () => {
  it('no marca como broma ocho o más ejemplos serios o neutros', () => {
    expect(NEGATIVE_SAMPLES.length).toBeGreaterThanOrEqual(8);
    for (const text of NEGATIVE_SAMPLES) {
      const detection = detectHumor(text);
      expectDetectionShape(detection);
      expect(detection.joking).toBe(false);
      expect(detection.score).toBeLessThan(0.5);
    }
  });

  it('una mala noticia con emoji de risa sigue sin ser broma', () => {
    const detection = detectHumor('despidieron a mi compañero hoy 😂');
    expect(detection.joking).toBe(false);
    expect(detection.score).toBeLessThanOrEqual(0.4);
    expect(detection.signals).toContain('malas noticias');
  });

  it('una pregunta seria directa no se lee como broma', () => {
    const detection = detectHumor('¿me estás diciendo que no hay plazas?');
    expect(detection.joking).toBe(false);
    expect(detection.signals).toContain('pregunta seria');
  });
});

describe('detectHumor: umbral', () => {
  it('joking exige score ≥ 0.5 y ninguna condición que lo apague', () => {
    const joke = detectHumor('es broma');
    expect(joke.score).toBe(0.5);
    expect(joke.joking).toBe(true);

    const half = detectHumor('literalmente');
    expect(half.score).toBeLessThan(0.5);
    expect(half.joking).toBe(false);

    for (const sample of [...POSITIVE_SAMPLES.map((entry) => entry.text), ...NEGATIVE_SAMPLES]) {
      const detection = detectHumor(sample);
      if (detection.joking) expect(detection.score).toBeGreaterThanOrEqual(0.5);
      if (detection.signals.includes('malas noticias')) expect(detection.joking).toBe(false);
    }
  });

  it('una entrada vacía no tiene señales', () => {
    expect(detectHumor('')).toEqual({ score: 0, signals: [], joking: false });
    expect(detectHumor('   ').joking).toBe(false);
  });
});

describe('humorLicense: bloqueos', () => {
  const warm: Partial<HumorLicenseInput> = {
    incoming: 'jajaja, me muero',
    direct: true,
    warmth: 0.9,
    familiarity: 0.9,
  };

  it('nunca bromea en un momento serio', () => {
    const result = license({ ...warm, serious: true });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('serious');
    expect(result.instruction).toContain('serio');
  });

  it('se apaga con presión para callar', () => {
    const result = license({ ...warm, pressure: 0.6 });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('pressure');
  });

  it('se apaga ante un tema sensible', () => {
    const result = license({
      ...warm,
      incoming: 'jaja, ¿qué opinas de la política?',
    });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('sensitive_topic');
  });

  it('no encadena dos bromas seguidas', () => {
    const result = license({ ...warm, botJustJoked: true });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('just_joked');
    expect(result.instruction).not.toContain('humor');
  });

  it('se apaga ante una pregunta seria directa', () => {
    const result = license({
      ...warm,
      incoming: '¿me estás diciendo que no hay plazas?',
    });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('serious_question');
  });

  it('no bromea sobre menores ni sobre personas ausentes', () => {
    const minors = license({
      ...warm,
      incoming: 'jaja, qué gracioso el niño del vídeo',
    });
    expect(minors.allowed).toBe(false);
    expect(minors.reason).toBe('unsafe_topic');

    const absent = license({ ...warm, incoming: 'jaja, mi jefe es un desastre' });
    expect(absent.allowed).toBe(false);
    expect(absent.reason).toBe('unsafe_topic');
  });

  it('no bromea sobre salud o duelo', () => {
    const health = license({ ...warm, incoming: 'jaja, tengo cáncer' });
    expect(health.allowed).toBe(false);

    const grief = license({ ...warm, incoming: 'jaja, se murió mi abuelo' });
    expect(grief.allowed).toBe(false);
  });
});

describe('humorLicense: permiso', () => {
  it('permite bromear con familiaridad alta y ánimo tranquilo', () => {
    const result = license({ incoming: 'buenas', familiarity: 0.6 });
    expect(result.allowed).toBe(true);
    expect(result.strength).toBeGreaterThanOrEqual(0.5);
    expect(result.flavor).toBe('dry');
    expect(result.reason).toBe('room_to_joke');
  });

  it('permite bromear con calidez alta', () => {
    const result = license({
      incoming: 'qué lindo día',
      direct: true,
      warmth: 0.8,
      familiarity: 0.7,
    });
    expect(result.allowed).toBe(true);
    expect(result.strength).toBeGreaterThanOrEqual(0.5);
  });

  it('sigue la broma cuando el mensaje ya bromea', () => {
    const result = license({ incoming: 'jajaja, me muero', direct: true });
    expect(result.allowed).toBe(true);
    expect(result.reason).toBe('follow_the_joke');
    expect(result.strength).toBeGreaterThanOrEqual(0.5);
  });

  it('un mensaje directo sube la fuerza', () => {
    const group = license({ incoming: 'buenas', direct: false, familiarity: 0.5 });
    const direct = license({ incoming: 'buenas', direct: true, familiarity: 0.5 });
    expect(direct.strength).toBeGreaterThan(group.strength);
  });

  it('en un grupo con muchos turnos humanos baja la fuerza', () => {
    const quiet = license({ incoming: 'buenas', direct: false, familiarity: 0.8, warmth: 0.8 });
    const busy = license({
      incoming: 'buenas',
      direct: false,
      familiarity: 0.8,
      warmth: 0.8,
      humanTurns: 3,
    });
    expect(busy.strength).toBeLessThan(quiet.strength);
  });

  it('con ánimo bajo no se bromea y el tono es cálido', () => {
    const result = license({ incoming: 'jajaja', direct: true, warmth: 0.9, moodValence: -0.6 });
    expect(result.allowed).toBe(false);
    expect(result.flavor).toBe('wholesome');
  });

  it('sin confianza ni señales no hay permiso', () => {
    const result = license({ incoming: 'hola', direct: false });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('no_trust_yet');
  });
});

describe('humorLicense: sabor', () => {
  it('absurd solo con exageración y confianza', () => {
    const exaggerated = 'literalmente me muero, es como si el universo conspirara';
    const noTrust = license({ incoming: exaggerated, direct: true });
    expect(noTrust.allowed).toBe(true);
    expect(noTrust.flavor).not.toBe('absurd');

    const withTrust = license({ incoming: exaggerated, direct: false, familiarity: 0.8 });
    expect(withTrust.allowed).toBe(true);
    expect(withTrust.flavor).toBe('absurd');
  });

  it('playful cuando el mensaje trae energía o emojis', () => {
    const result = license({ incoming: 'jajaja 😂', direct: true, warmth: 0.6 });
    expect(result.flavor).toBe('playful');
  });

  it('wholesome cuando el mensaje es cálido y no bromea', () => {
    const result = license({
      incoming: 'gracias por acompañarme hoy',
      direct: true,
      warmth: 0.8,
      familiarity: 0.6,
    });
    expect(result.allowed).toBe(true);
    expect(result.flavor).toBe('wholesome');
  });
});

describe('humorLicense: forma de la salida', () => {
  const variants: HumorLicenseInput[] = [
    { incoming: 'jajaja', direct: true },
    { incoming: 'jajaja', direct: true, serious: true },
    { incoming: 'hola', direct: false },
    {
      incoming: 'literalmente me muero, es como si el universo conspirara',
      direct: false,
      familiarity: 0.8,
    },
    { incoming: 'buenas', direct: true, warmth: 0.8 },
    { incoming: 'jaja, mi jefe es un desastre', direct: true, warmth: 0.9 },
    { incoming: '¿me estás diciendo que no hay plazas?', direct: true, warmth: 0.9 },
    { incoming: 'jajaja', direct: true, warmth: 0.9, moodValence: -0.6 },
  ];

  it('instrucción corta y sin la palabra técnica «humor»', () => {
    for (const variant of variants) {
      const result = license(variant);
      expect(result.instruction.length).toBeLessThanOrEqual(220);
      expect(result.instruction.toLowerCase()).not.toContain('humor');
      expect(['dry', 'playful', 'absurd', 'wholesome']).toContain(result.flavor);
      expect(result.strength).toBeGreaterThanOrEqual(0);
      expect(result.strength).toBeLessThanOrEqual(1);
      expect(result.reason.length).toBeGreaterThan(0);
    }
  });

  it('da una instrucción útil cuando permite y una seria cuando bloquea', () => {
    expect(license({ incoming: 'jaja', direct: true }).instruction.length).toBeGreaterThan(0);
    expect(license({ incoming: 'jaja', direct: true, serious: true }).instruction).toContain(
      'serio',
    );
  });
});

describe('humorReaction', () => {
  it('sugiere reírse cuando hay risas escritas', () => {
    const result = humorReaction({
      incoming: 'jajaja qué bueno',
      direct: true,
      hasReply: false,
      warmth: 0.6,
    });
    expect(result).toEqual({ suggest: true, kind: 'laugh', reason: 'laugh_along' });
  });

  it('sugiere emoji cuando solo hay ironía o exageración', () => {
    const result = humorReaction({
      incoming: 'claro, "genial" /s',
      direct: true,
      hasReply: false,
      warmth: 0.6,
    });
    expect(result.suggest).toBe(true);
    expect(result.kind).toBe('emoji');
  });

  it('no sugiere nada si no hay broma', () => {
    const result = humorReaction({
      incoming: 'hola, todo bien',
      direct: true,
      hasReply: false,
      warmth: 0.8,
    });
    expect(result).toEqual({ suggest: false, kind: 'none', reason: 'no_joke' });
  });

  it('no reacciona con confianza baja', () => {
    const result = humorReaction({
      incoming: 'jajaja',
      direct: false,
      hasReply: false,
      warmth: 0.1,
    });
    expect(result.suggest).toBe(false);
    expect(result.reason).toBe('low_trust');
  });

  it('no reacciona si el mensaje pide una acción concreta', () => {
    const result = humorReaction({
      incoming: 'jaja, ¿me pasas el enlace?',
      direct: true,
      hasReply: false,
      warmth: 0.7,
    });
    expect(result.suggest).toBe(false);
    expect(result.reason).toBe('asks_action');
  });

  it('no reacciona si ya hay una respuesta con contenido', () => {
    const result = humorReaction({
      incoming: 'jajaja qué bueno',
      direct: true,
      hasReply: true,
      warmth: 0.7,
    });
    expect(result.suggest).toBe(false);
    expect(result.reason).toBe('reply_planned');
  });

  it('sí reacciona si la respuesta sería puramente social', () => {
    const result = humorReaction({
      incoming: 'jajaja 😂',
      direct: true,
      hasReply: true,
      warmth: 0.7,
    });
    expect(result.suggest).toBe(true);
    expect(result.kind).toBe('laugh');
  });
});

describe('determinismo', () => {
  it('la misma entrada da la misma salida', () => {
    const input: HumorLicenseInput = {
      incoming: 'literalmente me muero, es como si todo fuera perfecto 😂',
      direct: true,
      warmth: 0.7,
      familiarity: 0.6,
      moodValence: 0.2,
      moodArousal: 0.6,
      humanTurns: 2,
    };
    expect(humorLicense(input)).toEqual(humorLicense(input));
    expect(detectHumor('jajaja')).toEqual(detectHumor('jajaja'));
    expect(
      humorReaction({ incoming: 'jajaja', direct: true, hasReply: false, warmth: 0.6 }),
    ).toEqual(humorReaction({ incoming: 'jajaja', direct: true, hasReply: false, warmth: 0.6 }));
  });
});
