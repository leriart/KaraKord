import { describe, expect, it } from 'vitest';
import { formatDuration, jaccard, normalize, splitMessage, splitParagraphs, stripMarkdown, stripRepeatedPrefix, tokenize, trimIncompleteEnding, truncate } from '../src/util/text.js';
import { humanizeReplyText, stripMetaSilence } from '../src/util/humanity.js';
import { dayKey, isQuietNow, minutesInTimeZone, parseQuietHours } from '../src/util/ids.js';

describe('texto', () => {
  it('normaliza acentos y mayusculas', () => {
    expect(normalize('  Canción   ÑANDÚ ')).toBe('cancion nandu');
  });

  it('tokeniza sin stopwords', () => {
    const tokens = tokenize('Me gusta el anime y los videojuegos');
    expect(tokens).toContain('anime');
    expect(tokens).toContain('videojuegos');
    expect(tokens).not.toContain('el');
  });

  it('parte mensajes largos sin superar el limite', () => {
    const text = Array.from({ length: 200 }, (_, i) => `linea ${i} con texto`).join('\n');
    const chunks = splitMessage(text, 200);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(200);
    expect(chunks.join('\n').replace(/\s+/g, ' ').trim()).toBe(text.replace(/\s+/g, ' ').trim());
  });

  it('no rompe un mensaje corto', () => {
    expect(splitMessage('hola', 100)).toEqual(['hola']);
    expect(splitMessage('   ', 100)).toEqual([]);
  });

  it('calcula similitud jaccard', () => {
    expect(jaccard('hola mundo', 'hola mundo')).toBe(1);
    expect(jaccard('hola mundo', 'adios mundo')).toBeGreaterThan(0);
    expect(jaccard('hola', 'adios')).toBe(0);
  });

  it('limpia markdown y menciones', () => {
    expect(stripMarkdown('**hola** <@123> https://x.com `code`')).not.toContain('**');
    expect(stripMarkdown('**hola** <@123>')).toContain('hola');
  });

  it('trunca con sufijo', () => {
    expect(truncate('abcdefgh', 6)).toBe('abcde…');
    expect(truncate('abc', 10)).toBe('abc');
  });

  it('formatea duraciones', () => {
    expect(formatDuration(500)).toContain('ms');
    expect(formatDuration(2_000)).toContain('s');
    expect(formatDuration(120_000)).toContain('min');
  });

  it('quita aperturas de asistente y repeticiones de muletilla', () => {
    expect(humanizeReplyText('Como asistente, no puedo hacer eso.')).toBe(
      'no puedo hacer eso.',
    );
    expect(
      humanizeReplyText('Claro, ya está.', { previousBotText: 'Claro, lo dejé ahí.' }),
    ).toBe('ya está.');
    expect(
      humanizeReplyText('Listo, ya está.', { previousBotText: 'Listo, lo mandé.' }),
    ).toBe('ya está.');
  });

  it('no repite el nombre del autor si el mensaje anterior ya lo usó', () => {
    expect(
      humanizeReplyText('Alex, te dejo el audio.', {
        authorName: 'Alex',
        previousBotText: 'Listo, Alex. Ya lo mandé.',
      }),
    ).toBe('te dejo el audio.');
    expect(
      humanizeReplyText('Alex, ¿cómo estás?', {
        authorName: 'Alex',
        previousBotText: 'Buenos días a todos.',
      }),
    ).toBe('Alex, ¿cómo estás?');
  });

  it('quita explicaciones de silencio, incluso mezcladas con una respuesta', () => {
    expect(
      stripMetaSilence(
        'No hay nada que responder aquí: es un saludo suelto, no me menciona ni me busca.',
      ),
    ).toBe('');
    expect(
      stripMetaSilence(
        'Ahí va el saludo para Hans, directo al cafecito.\n\nNo hay nada que responder aquí: es un saludo para Juli, no para mí.',
      ),
    ).toBe('Ahí va el saludo para Hans, directo al cafecito.');
    expect(stripMetaSilence('Qué lindo, ¿cómo estás?')).toBe('Qué lindo, ¿cómo estás?');
  });
});

describe('horario', () => {
  it('parsea rangos validos', () => {
    expect(parseQuietHours('23:00-08:00')).toEqual({ start: 1_380, end: 480 });
    expect(parseQuietHours('mal')).toBeNull();
  });

  it('detecta el silencio nocturno', () => {
    expect(isQuietNow('23:00-08:00', new Date('2026-12-03T23:30:00Z'), 'UTC')).toBe(true);
    expect(isQuietNow('23:00-08:00', new Date('2026-12-03T12:00:00Z'), 'UTC')).toBe(false);
    expect(isQuietNow('23:00-08:00', new Date('2026-12-03T07:30:00Z'), 'UTC')).toBe(true);
  });

  it('calcula el dia y minutos en una zona', () => {
    expect(dayKey(new Date('2026-12-04T02:00:00Z'), 'UTC')).toBe('2026-12-04');
    expect(minutesInTimeZone(new Date('2026-12-04T02:00:00Z'), 'UTC')).toBe(120);
  });
});

describe('splitParagraphs', () => {
  it('separa parrafos en mensajes distintos', () => {
    expect(splitParagraphs('Uno.\n\nDos.')).toEqual(['Uno.', 'Dos.']);
  });

  it('no parte un mensaje sin parrafos', () => {
    expect(splitParagraphs('Una sola linea')).toEqual(['Una sola linea']);
  });

  it('limita a tres mensajes', () => {
    const result = splitParagraphs('a\n\nb\n\nc\n\nd');
    expect(result.length).toBe(3);
    expect(result[2]).toContain('c');
  });

  it('quita una apertura que repite el mensaje anterior', () => {
    const previo = 'Bueno, entonces ya andas listo para el día. ¿Te toca turno largo hoy o sales a buena hora?';
    const texto = previo + '\n\nSiete a tres, ni tan mal: a media mañana vas de salida.';
    expect(stripRepeatedPrefix(texto, previo)).toBe(
      'Siete a tres, ni tan mal: a media mañana vas de salida.',
    );
  });

  it('deja vacío si solo repite el mensaje anterior', () => {
    const previo = 'Bueno, entonces ya andas listo para el día. ¿Te toca turno largo hoy?';
    expect(stripRepeatedPrefix(previo, previo)).toBe('');
  });

  it('no toca una respuesta distinta', () => {
    const previo = 'Bueno, entonces ya andas listo para el día. ¿Te toca turno largo hoy?';
    expect(stripRepeatedPrefix('Siete a tres. ¿Mucho lío hoy?', previo)).toBe(
      'Siete a tres. ¿Mucho lío hoy?',
    );
  });
});

describe('trimIncompleteEnding', () => {
  it('recorta una respuesta cortada por falta de tokens', () => {
    const text =
      'Ya está. Misma pose, la sábana en el pecho, mi pelo rosa larguísimo y sin lentes. ¿Quedó como';
    expect(trimIncompleteEnding(text)).toBe(
      'Ya está. Misma pose, la sábana en el pecho, mi pelo rosa larguísimo y sin lentes.',
    );
  });

  it('no toca textos cortos ni frases completas', () => {
    expect(trimIncompleteEnding('jaja')).toBe('jaja');
    expect(trimIncompleteEnding('Hola.')).toBe('Hola.');
  });
});
