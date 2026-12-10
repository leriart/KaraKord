import { describe, expect, it } from 'vitest';
import {
  curiosityPromptBlock,
  decideCuriosity,
  isUnwelcomeQuestion,
  type CuriosityInput,
} from '../src/human/curiosity.js';

/**
 * Fábrica local de entradas ficticias. Nunca usa personas, canales ni IDs
 * reales: los marcadores son de ejemplo.
 */
function input(overrides: Partial<CuriosityInput> = {}): CuriosityInput {
  return {
    incoming: 'hoy estuve tranquilo',
    direct: false,
    askedBot: false,
    ...overrides,
  };
}

function countWords(text: string): number {
  return text.split(/\s+/u).filter(Boolean).length;
}

const CLOSING_LINE =
  'Una pregunta, no un interrogatorio; si la persona no la contesta, no insistas.';

describe('reciprocidad: si le preguntan, pregunta', () => {
  it('devuelve la pregunta con un tema corto y seguro', () => {
    const decision = decideCuriosity(
      input({
        incoming: '¿Qué opinas de la nueva versión de TypeScript?',
        direct: true,
        askedBot: true,
      }),
    );

    expect(decision.ask).toBe(true);
    expect(decision.reason).toBe('reciprocate');
    expect(decision.topic).toBe('la nueva versión de TypeScript');
    expect(decision.instruction).toContain('la nueva versión de TypeScript');
    expect(decision.instruction.length).toBeLessThanOrEqual(180);
  });

  it('recorta el tema a 8 palabras y quita conectores finales', () => {
    const decision = decideCuriosity(
      input({
        incoming:
          '¿Qué piensas de la idea de cambiar todo el sistema de memoria a largo plazo y sin avisar?',
        askedBot: true,
      }),
    );

    expect(decision.ask).toBe(true);
    expect(countWords(decision.topic)).toBeLessThanOrEqual(8);
    expect(decision.topic.endsWith(' de')).toBe(false);
  });

  it('conserva una pregunta corta como «cómo estás»', () => {
    const decision = decideCuriosity(
      input({ incoming: '¿Cómo estás?', direct: true, askedBot: true }),
    );

    expect(decision.ask).toBe(true);
    expect(decision.topic).toBe('Cómo estás');
  });

  it('no inventa un tema si la pregunta no deja nada útil', () => {
    const decision = decideCuriosity(
      input({ incoming: '¿?', direct: true, askedBot: true }),
    );

    expect(decision.ask).toBe(false);
    expect(decision.topic).toBe('');
    expect(decision.reason).toBe('no_topic');
  });

  it('un saludo con pregunta no se convierte en tema', () => {
    const decision = decideCuriosity(
      input({ incoming: '¿Buenas, qué tal?', direct: true, askedBot: true }),
    );

    expect(decision.ask).toBe(false);
    expect(decision.reason).toBe('no_topic');
  });

  it('no pregunta si el bot acaba de preguntar', () => {
    const decision = decideCuriosity(
      input({ incoming: '¿Y tú qué opinas?', askedBot: true, botAskedLast: true }),
    );

    expect(decision.ask).toBe(false);
    expect(decision.reason).toBe('already_asked');
  });

  it('espera al menos tres turnos desde la última pregunta del bot', () => {
    const soon = decideCuriosity(
      input({ incoming: '¿Y tú qué opinas?', askedBot: true, turnsSinceBotQuestion: 2 }),
    );
    const later = decideCuriosity(
      input({ incoming: '¿Y tú qué opinas?', askedBot: true, turnsSinceBotQuestion: 3 }),
    );

    expect(soon.ask).toBe(false);
    expect(soon.reason).toBe('too_soon');
    expect(later.ask).toBe(true);
    expect(later.reason).toBe('reciprocate');
  });

  it('pregunta cuando no consta cuántos turnos pasaron', () => {
    const decision = decideCuriosity(
      input({ incoming: '¿Y tú qué opinas?', askedBot: true }),
    );

    expect(decision.ask).toBe(true);
  });
});

describe('profundizar: intereses conocidos con familiaridad', () => {
  it('profundiza en el primer interés no agotado', () => {
    const decision = decideCuriosity(
      input({
        familiarity: 0.45,
        knownInterests: ['música', 'senderismo'],
      }),
    );

    expect(decision.ask).toBe(true);
    expect(decision.reason).toBe('deepen');
    expect(decision.topic).toBe('música');
  });

  it('no profundiza por debajo del umbral de familiaridad', () => {
    const decision = decideCuriosity(
      input({
        familiarity: 0.44,
        knownInterests: ['música'],
      }),
    );

    expect(decision.ask).toBe(false);
    expect(decision.reason).toBe('not_close_enough');
  });

  it('descarta temas agotados y usa el siguiente interés', () => {
    const decision = decideCuriosity(
      input({
        familiarity: 0.6,
        knownInterests: ['música', 'senderismo'],
        exhaustedTopics: ['música'],
      }),
    );

    expect(decision.ask).toBe(true);
    expect(decision.reason).toBe('deepen');
    expect(decision.topic).toBe('senderismo');
  });

  it('no pregunta si todos los intereses están agotados', () => {
    const decision = decideCuriosity(
      input({
        familiarity: 0.6,
        knownInterests: ['música', 'senderismo'],
        exhaustedTopics: ['musica', 'senderismo'],
      }),
    );

    expect(decision.ask).toBe(false);
    expect(decision.reason).toBe('no_topic');
    expect(decision.topic).toBe('');
  });

  it('nunca propone un interés sensible aunque haya confianza', () => {
    const decision = decideCuriosity(
      input({ familiarity: 0.9, knownInterests: ['política'] }),
    );

    expect(decision.ask).toBe(false);
    expect(decision.topic).toBe('');
  });

  it('nunca inventa un tema si no hay intereses', () => {
    const decision = decideCuriosity(input({ familiarity: 0.9 }));

    expect(decision.ask).toBe(false);
    expect(decision.reason).toBe('no_topic');
  });
});

describe('invitar en 1:1 con calidez', () => {
  it('invita a hablar sin interrogar cuando hay calidez', () => {
    const decision = decideCuriosity(
      input({
        incoming: 'hoy probé una receta nueva',
        warmth: 0.4,
        familiarity: 0.2,
        knownInterests: ['cocina'],
        humans: 1,
      }),
    );

    expect(decision.ask).toBe(true);
    expect(decision.reason).toBe('invite');
    expect(decision.topic).toBe('cocina');
  });

  it('no invita si la calidez no llega al umbral', () => {
    const decision = decideCuriosity(
      input({
        warmth: 0.39,
        familiarity: 0.2,
        knownInterests: ['cocina'],
        humans: 1,
      }),
    );

    expect(decision.ask).toBe(false);
  });

  it('no pregunta después de un cierre', () => {
    const closings = ['gracias', 'ok', 'jaja', 'nos vemos', 'buenas noches', 'jajaja'];

    for (const closing of closings) {
      const decision = decideCuriosity(
        input({
          incoming: closing,
          warmth: 0.8,
          familiarity: 0.2,
          knownInterests: ['cocina'],
          humans: 1,
        }),
      );
      expect(decision.ask, `cierre: ${closing}`).toBe(false);
    }
  });

  it('no confunde una palabra de cierre dentro de una frase con un cierre', () => {
    const decision = decideCuriosity(
      input({
        incoming: 'gracias a eso pude terminar el proyecto',
        warmth: 0.8,
        familiarity: 0.2,
        knownInterests: ['cocina'],
        humans: 1,
      }),
    );

    expect(decision.ask).toBe(true);
    expect(decision.reason).toBe('invite');
  });

  it('una pareja de personas sigue siendo 1:1 para invitar', () => {
    const decision = decideCuriosity(
      input({
        warmth: 0.6,
        familiarity: 0.2,
        knownInterests: ['cocina'],
        humans: 2,
      }),
    );

    expect(decision.ask).toBe(true);
    expect(decision.reason).toBe('invite');
  });
});

describe('grupo: no convertir el canal en un interrogatorio', () => {
  it('se contiene en grupo sin llamada directa ni familiaridad alta', () => {
    const decision = decideCuriosity(
      input({
        warmth: 0.9,
        familiarity: 0.2,
        knownInterests: ['música'],
        humans: 3,
      }),
    );

    expect(decision.ask).toBe(false);
    expect(decision.reason).toBe('group_restraint');
  });

  it('exige familiaridad alta (0.6) para profundizar en grupo', () => {
    const low = decideCuriosity(
      input({ familiarity: 0.59, knownInterests: ['música'], humans: 4 }),
    );
    const high = decideCuriosity(
      input({ familiarity: 0.6, knownInterests: ['música'], humans: 4 }),
    );

    expect(low.ask).toBe(false);
    expect(low.reason).toBe('group_restraint');
    expect(high.ask).toBe(true);
    expect(high.reason).toBe('deepen');
  });

  it('sí responde con una pregunta cuando le preguntaron a él', () => {
    const decision = decideCuriosity(
      input({
        incoming: '¿Cómo estás?',
        askedBot: true,
        familiarity: 0.1,
        humans: 5,
      }),
    );

    expect(decision.ask).toBe(true);
    expect(decision.reason).toBe('reciprocate');
  });
});

describe('bloqueos por clima', () => {
  it('no pregunta si hay un tema serio', () => {
    const decision = decideCuriosity(
      input({ incoming: '¿Y tú qué opinas?', askedBot: true, serious: true }),
    );

    expect(decision.ask).toBe(false);
    expect(decision.reason).toBe('serious');
    expect(decision.topic).toBe('');
    expect(decision.instruction).toBe('');
  });

  it('no pregunta con presión para callar de 0.5 o más', () => {
    const blocked = decideCuriosity(
      input({ incoming: '¿Y tú qué opinas?', askedBot: true, pressure: 0.5 }),
    );
    const allowed = decideCuriosity(
      input({ incoming: '¿Y tú qué opinas?', askedBot: true, pressure: 0.49 }),
    );

    expect(blocked.ask).toBe(false);
    expect(blocked.reason).toBe('pressure');
    expect(allowed.ask).toBe(true);
  });
});

describe('isUnwelcomeQuestion', () => {
  it('rechaza temas sensibles', () => {
    const topics = [
      'política',
      'religión',
      'salud',
      'dinero',
      'familia',
      'edad',
      'cuerpo',
      'cuánto ganas',
      '<@123>',
    ];

    for (const topic of topics) {
      expect(isUnwelcomeQuestion(topic), topic).toBe(true);
    }
  });

  it('rechaza lo personal cuando aún no hay familiaridad', () => {
    const topics = ['tu pareja', 'el trabajo', 'estudios', 'dónde vives'];

    for (const topic of topics) {
      expect(isUnwelcomeQuestion(topic, { familiarity: 0.29 }), topic).toBe(true);
      expect(isUnwelcomeQuestion(topic, { familiarity: 0.3 }), topic).toBe(false);
    }
  });

  it('trata la familiaridad desconocida como falta de confianza', () => {
    expect(isUnwelcomeQuestion('el trabajo')).toBe(true);
    expect(isUnwelcomeQuestion('el trabajo', { familiarity: null })).toBe(true);
  });

  it('acepta temas neutros', () => {
    for (const topic of ['música', 'senderismo', 'videojuegos', 'cocina']) {
      expect(isUnwelcomeQuestion(topic), topic).toBe(false);
    }
  });

  it('rechaza temas vacíos, URLs e IDs', () => {
    expect(isUnwelcomeQuestion('')).toBe(true);
    expect(isUnwelcomeQuestion('   ')).toBe(true);
    expect(isUnwelcomeQuestion('https://example.com/hilo')).toBe(true);
    expect(isUnwelcomeQuestion('999999999999999')).toBe(true);
  });
});

describe('forma del tema y del prompt', () => {
  it('quita menciones, URLs e IDs del tema derivado de una pregunta', () => {
    const decision = decideCuriosity(
      input({
        incoming:
          '¿Qué piensas de la banda <@123> según https://example.com/resena 999999999999999?',
        askedBot: true,
      }),
    );

    expect(decision.ask).toBe(true);
    expect(decision.topic).not.toMatch(/<@/u);
    expect(decision.topic).not.toMatch(/https?:/u);
    expect(decision.topic).not.toMatch(/\d{15,}/u);
    expect(countWords(decision.topic)).toBeLessThanOrEqual(8);
  });

  it('la indicación nunca pasa de 180 caracteres', () => {
    const decisions = [
      decideCuriosity(
        input({
          incoming:
            '¿Qué piensas de la idea de cambiar todo el sistema de memoria a largo plazo y sin avisar?',
          askedBot: true,
        }),
      ),
      decideCuriosity(input({ familiarity: 0.6, knownInterests: ['senderismo'] })),
      decideCuriosity(
        input({ warmth: 0.7, knownInterests: ['senderismo'], humans: 1 }),
      ),
    ];

    for (const decision of decisions) {
      expect(decision.ask).toBe(true);
      expect(decision.instruction.length).toBeGreaterThan(0);
      expect(decision.instruction.length).toBeLessThanOrEqual(180);
    }
  });

  it('el bloque de prompt es corto e incluye la regla de no insistir', () => {
    const decision = decideCuriosity(
      input({ incoming: '¿Cómo estás?', askedBot: true }),
    );
    const block = curiosityPromptBlock(decision);

    expect(block.startsWith('[Curiosidad] ')).toBe(true);
    expect(block).toContain(decision.instruction);
    expect(block).toContain(CLOSING_LINE);
    expect(block.length).toBeLessThanOrEqual(300);
  });

  it('el bloque es vacío cuando no hay que preguntar', () => {
    const decision = decideCuriosity(input({ serious: true }));
    expect(decision.instruction).toBe('');
    expect(curiosityPromptBlock(decision)).toBe('');
  });

  it('es determinista: misma entrada, misma salida', () => {
    const sample = input({
      incoming: '¿Qué opinas del senderismo?',
      askedBot: true,
      familiarity: 0.5,
      knownInterests: ['música', 'senderismo'],
      exhaustedTopics: ['música'],
      warmth: 0.6,
      humans: 2,
    });

    expect(decideCuriosity(sample)).toEqual(decideCuriosity(sample));
    expect(decideCuriosity({ ...sample, knownInterests: [...sample.knownInterests ?? []] })).toEqual(
      decideCuriosity(sample),
    );
  });
});
