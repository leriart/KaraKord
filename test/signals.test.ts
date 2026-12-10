import { describe, expect, it } from 'vitest';
import { estimateDueAt, extractCommitments, extractConsentHints, extractProfileHints } from '../src/human/signals.js';

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0); // viernes 4 de diciembre de 2026

describe('señales sociales', () => {
  it('extrae cumpleaños, gustos, disgustos y límites', () => {
    const hints = extractProfileHints(
      'Mi cumpleaños es el 12 de marzo. Me gustan el café y los gatos. No me gusta el spam. No me hables de política.',
    );
    expect(hints.birthday).toBe('03-12');
    expect(hints.interests).toEqual(expect.arrayContaining(['el café y los gatos']));
    expect(hints.dislikes).toEqual(expect.arrayContaining(['el spam']));
    expect(hints.boundaries).toBe('política');
  });

  it('extrae zona horaria y pronombres', () => {
    const hints = extractProfileHints(
      'Mi zona horaria es America/Mexico_City y mis pronombres son ella/elle. Prefiero que me hables informal.',
    );
    expect(hints.timezone).toBe('America/Mexico_City');
    expect(hints.pronouns).toBe('ella/elle');
    expect(hints.communicationStyle).toContain('informal');
  });

  it('no convierte "me gusta que me digan" en un interés', () => {
    const hints = extractProfileHints('Me gusta que me digan Ale.');
    expect(hints.interests ?? []).not.toContain('que me digan Ale');
    expect(hints.pronouns).toBe('Ale');
  });

  it('detecta promesas y calcula seguimiento', () => {
    const commitments = extractCommitments('Te aviso mañana cómo me fue con el examen.', NOW);
    expect(commitments).toHaveLength(1);
    expect(commitments[0]?.kind).toBe('promise');
    expect(commitments[0]?.followUpAt).toBe(NOW + 86_400_000);
  });

  it('detecta tiempos relativos', () => {
    expect(estimateDueAt('te cuento en 2 horas', NOW)).toBe(NOW + 2 * 3_600_000);
    expect(estimateDueAt('te aviso el lunes', NOW)).toBe(NOW + 3 * 86_400_000);
    expect(estimateDueAt('en un rato te digo', NOW)).toBe(NOW + 45 * 60_000);
    expect(estimateDueAt('esta noche te cuento', NOW)).toBe(NOW + 6 * 3_600_000);
    expect(estimateDueAt('esta tarde te aviso', NOW)).toBe(NOW + 4 * 3_600_000);
  });

  it('entiende horas exactas en la zona horaria', () => {
    const noon = Date.UTC(2026, 11, 8, 18, 0); // 12:00 en Ciudad de México
    const tz = 'America/Mexico_City';
    expect(estimateDueAt('te aviso a las 8 de la noche', noon, tz)).toBe(
      Date.UTC(2026, 11, 9, 2, 0),
    );
    expect(estimateDueAt('te escribo a las 7:30 de la mañana', noon, tz)).toBe(
      Date.UTC(2026, 11, 9, 13, 30),
    );
    expect(estimateDueAt('te llamo después de comer', noon, tz)).toBe(
      Date.UTC(2026, 11, 8, 21, 0),
    );
  });

  it('usa los minutos actuales al buscar la proxima hora local', () => {
    const tz = 'America/Mexico_City';
    const beforeNine = Date.UTC(2026, 11, 8, 14, 45); // 08:45 local
    expect(estimateDueAt('te aviso a las 9', beforeNine, tz)).toBe(
      Date.UTC(2026, 11, 8, 15, 0), // 15 minutos después, no 09:45
    );
    const afterNine = Date.UTC(2026, 11, 8, 15, 1); // 09:01 local
    expect(estimateDueAt('te aviso a las 9', afterNine, tz)).toBe(
      Date.UTC(2026, 11, 9, 15, 0),
    );
  });

  it('respeta el horario de verano al calcular la proxima hora local', () => {
    const tz = 'America/New_York';
    // 7 de marzo de 2026, 23:30 EST -> el día siguiente empieza el DST.
    const springForward = Date.UTC(2026, 2, 8, 4, 30);
    expect(estimateDueAt('te aviso a las 9', springForward, tz)).toBe(
      Date.UTC(2026, 2, 8, 13, 0), // 09:00 EDT
    );
    // 1 de noviembre de 2026, 00:30 EDT -> ese día termina el DST.
    const fallBack = Date.UTC(2026, 10, 1, 4, 30);
    expect(estimateDueAt('te aviso a las 9', fallBack, tz)).toBe(
      Date.UTC(2026, 10, 1, 14, 0), // 09:00 EST
    );
  });

  it('distingue mañana de pasado mañana', () => {
    expect(estimateDueAt('te aviso mañana', NOW)).toBe(NOW + 86_400_000);
    expect(estimateDueAt('te aviso pasado mañana', NOW)).toBe(NOW + 2 * 86_400_000);
  });

  it('detecta promesas de continuar la charla', () => {
    for (const phrase of [
      'te escribo luego con lo que me digas',
      'mañana te paso el archivo',
      'al rato te cuento cómo salió',
      'te aviso cuando llegue',
      'luego te digo',
    ]) {
      expect(extractCommitments(phrase, NOW).length).toBeGreaterThan(0);
    }
    const hint = extractCommitments('mañana te paso el archivo', NOW)[0];
    expect(hint?.followUpAt).toBeGreaterThan(NOW);
  });

  it('recuerda un "al rato" como charla pendiente', () => {
    const [bare] = extractCommitments('al rato', NOW);
    expect(bare?.kind).toBe('open_loop');
    expect(bare?.followUpAt).toBe(NOW + 90 * 60_000);

    const [phrase] = extractCommitments('al rato hablamos', NOW);
    expect(phrase?.kind).toBe('open_loop');
    expect(phrase?.followUpAt).toBe(NOW + 90 * 60_000);

    expect(extractCommitments('luego', NOW)[0]?.followUpAt).toBe(NOW + 2 * 3_600_000);
  });

  it('ignora mensajes sin señales', () => {
    expect(extractProfileHints('hola, todo bien?')).toEqual({});
    expect(extractCommitments('jajaja', NOW)).toEqual([]);
  });

  it('detecta consentimiento explícito y su revocación', () => {
    expect(extractConsentHints('Puedes escribirme por privado cuando quieras.')).toEqual({
      dmConsent: true,
    });
    expect(extractConsentHints('No me escribas por DM, por favor.')).toEqual({ dmConsent: false });
    expect(extractConsentHints('Puedes tomar la iniciativa y hablarme tú.')).toEqual({
      proactiveConsent: true,
    });
    expect(extractConsentHints('No guardes nada de mí.')).toEqual({ memoryConsent: false });
    expect(extractConsentHints('Olvídame, borra mis datos.')).toEqual({ memoryConsent: false });
    expect(extractConsentHints('No me recuerdes.')).toEqual({ memoryConsent: false });
    expect(extractConsentHints('Puedes recordarme.')).toEqual({ memoryConsent: true });
    expect(extractConsentHints('Puedes guardar lo que te digo.')).toEqual({
      memoryConsent: true,
    });
    expect(extractConsentHints('Sí, recuérdame.')).toEqual({ memoryConsent: true });
    expect(extractConsentHints('Guarda mis datos, porfa.')).toEqual({ memoryConsent: true });
  });

  it('no confunde hablar de sus cosas con dar permiso de memoria', () => {
    for (const text of [
      'Recuerda que mañana tengo examen.',
      'Recuerda esto: el sábado hay partido.',
      'Olvida eso, no importa.',
      'No importa, olvídalo.',
      'Puedes recordarme mañana a las 9 la cita.',
      'No guardes esto que te digo.',
    ]) {
      expect(extractConsentHints(text), text).toEqual({});
    }
  });
});
