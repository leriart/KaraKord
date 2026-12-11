import { describe, expect, it } from 'vitest';
import { repeatedDmReason, unansweredDmReason } from '../src/util/repeat.js';

const now = Date.UTC(2026, 11, 11, 16, 37, 22);

describe('no repetir el mismo DM en caliente', () => {
  it('bloquea un segundo saludo casi igual en la misma hora', () => {
    const first = {
      content:
        'Hola Mili, soy Neisa, la bot de Leri. Me habló de ti con mucho cariño y me dio ganas de conocerte, sin prisas y sin que tengas que contarme nada que no quieras. ¿Cómo estás hoy?',
      createdAt: now - 46_000,
    };
    const second =
      'Hola, Mili. Soy Neisa, una bot amiga de Lerit. Me habló de ti con mucho cariño y me pidió que te escribiera para conocerte y acompañarte si alguna vez necesitas hablar.';
    expect(repeatedDmReason(first, second, now)).toContain('no repitas');
  });

  it('deja pasar un mensaje distinto', () => {
    const first = {
      content: 'Hola Mili, soy Neisa, la bot de Leri. ¿Cómo estás hoy?',
      createdAt: now - 46_000,
    };
    expect(repeatedDmReason(first, 'Oye, ¿ya viste lo del concierto del sábado?', now)).toBeNull();
  });

  it('no bloquea si la última vez fue hace horas', () => {
    const old = {
      content: 'Hola Mili, soy Neisa, la bot de Leri. ¿Cómo estás hoy?',
      createdAt: now - 3 * 60 * 60_000,
    };
    expect(repeatedDmReason(old, 'Hola Mili, soy Neisa, la bot de Leri. ¿Cómo estás hoy?', now)).toBeNull();
  });
});

describe('no insistir a quien no respondió', () => {
  const hour = 3_600_000;
  it('bloquea un segundo MD si el primero sigue sin respuesta', () => {
    const transcript = [{ role: 'assistant', createdAt: now - 2 * hour }];
    expect(unansweredDmReason(transcript, now)).toContain('no te responde');
  });
  it('permite escribir si la persona ya respondió', () => {
    const transcript = [
      { role: 'assistant', createdAt: now - 3 * hour },
      { role: 'user', createdAt: now - 2 * hour },
    ];
    expect(unansweredDmReason(transcript, now)).toBeNull();
  });
  it('permite escribir pasadas 24 horas', () => {
    expect(unansweredDmReason([{ role: 'assistant', createdAt: now - 30 * hour }], now)).toBeNull();
  });
});
