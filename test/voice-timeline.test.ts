import { describe, expect, it } from 'vitest';
import { VoiceTimeline } from '../src/voice/timeline.js';

/** Medianoche UTC del 1 de enero de 2026, para relojes deterministas. */
function at(hours: number, minutes: number, seconds: number): number {
  return Date.UTC(2026, 0, 1, hours, minutes, seconds);
}

describe('VoiceTimeline', () => {
  it('ordena los turnos por endedAt y deduplica por id', () => {
    const timeline = new VoiceTimeline({ now: () => at(20, 0, 0) });

    const late = timeline.recordTurn({
      id: 'turno-b',
      speakerId: 'luis',
      speakerName: 'Luis',
      text: 'segundo',
      startedAt: at(19, 59, 50),
      endedAt: at(19, 59, 55),
    });
    const early = timeline.recordTurn({
      id: 'turno-a',
      speakerId: 'ana',
      speakerName: 'Ana',
      text: 'primero',
      startedAt: at(19, 59, 40),
      endedAt: at(19, 59, 45),
    });
    const duplicate = timeline.recordTurn({
      id: 'turno-b',
      speakerId: 'luis',
      speakerName: 'Luis',
      text: 'esto no debe reemplazar al original',
      startedAt: at(19, 59, 50),
      endedAt: at(20, 0, 0),
    });

    expect(late.id).toBe('turno-b');
    expect(early.id).toBe('turno-a');
    expect(timeline.recentTurns().map((turn) => turn.id)).toEqual(['turno-a', 'turno-b']);
    expect(timeline.recentTurns().map((turn) => turn.text)).toEqual(['primero', 'segundo']);
    expect(duplicate.text).toBe('segundo');
  });

  it('autogenera id cuando falta y recorta el texto a ~280 caracteres', () => {
    const timeline = new VoiceTimeline();
    const saved = timeline.recordTurn({
      speakerId: 'ana',
      speakerName: 'Ana',
      text: `  ${'x'.repeat(400)}  `,
      startedAt: 1_000,
      endedAt: 2_000,
    });

    expect(saved.id).toBeTruthy();
    expect(saved.text.length).toBeLessThanOrEqual(280);
    expect(saved.text.endsWith('…')).toBe(true);
    expect(timeline.recentTurns()).toHaveLength(1);
  });

  it('recorta a maxTurns conservando los turnos más recientes', () => {
    const timeline = new VoiceTimeline({ maxTurns: 2 });
    // Se insertan desordenados a propósito: manda endedAt, no el orden de llegada.
    timeline.recordTurn({
      id: 't3',
      speakerId: 'u',
      speakerName: 'U',
      text: 'tercero',
      startedAt: 3_000,
      endedAt: 3_100,
    });
    timeline.recordTurn({
      id: 't1',
      speakerId: 'u',
      speakerName: 'U',
      text: 'primero',
      startedAt: 1_000,
      endedAt: 1_100,
    });
    timeline.recordTurn({
      id: 't2',
      speakerId: 'u',
      speakerName: 'U',
      text: 'segundo',
      startedAt: 2_000,
      endedAt: 2_100,
    });

    expect(timeline.recentTurns(10).map((turn) => turn.id)).toEqual(['t2', 't3']);
    expect(timeline.recentTurns(1).map((turn) => turn.id)).toEqual(['t3']);
    expect(timeline.recentTurns(0)).toEqual([]);
  });

  it('sigue el estado de quién habla y calcula duraciones', () => {
    const timeline = new VoiceTimeline({ now: () => at(20, 0, 10) });

    timeline.startSpeaking('ana', 'Ana', at(20, 0, 0));
    timeline.startSpeaking('ana', 'Ana', at(20, 0, 5)); // no reinicia `since`
    timeline.startSpeaking('luis', 'Luis', at(20, 0, 2));

    const speakers = timeline.activeSpeakers(at(20, 0, 10));
    expect(speakers).toEqual([
      { userId: 'ana', speakerName: 'Ana', since: at(20, 0, 0), durationMs: 10_000 },
      { userId: 'luis', speakerName: 'Luis', since: at(20, 0, 2), durationMs: 8_000 },
    ]);
    // Mientras alguien habla no hay silencio humano.
    expect(timeline.silenceMs(at(20, 0, 10))).toBe(0);

    expect(timeline.stopSpeaking('ana', at(20, 0, 6))).toBe(true);
    expect(timeline.stopSpeaking('ana', at(20, 0, 7))).toBe(false);
    expect(timeline.activeSpeakers(at(20, 0, 10)).map((speaker) => speaker.userId)).toEqual([
      'luis',
    ]);

    timeline.stopSpeaking('luis', at(20, 0, 8));
    expect(timeline.activeSpeakers(at(20, 0, 10))).toEqual([]);
    expect(timeline.silenceMs(at(20, 0, 10))).toBe(2_000);
  });

  it('calcula el silencio desde el último fin de turno o de habla', () => {
    const timeline = new VoiceTimeline({ now: () => 10_000 });
    expect(timeline.silenceMs()).toBe(Number.POSITIVE_INFINITY);

    timeline.recordTurn({
      id: 'viejo',
      speakerId: 'ana',
      speakerName: 'Ana',
      text: 'hola',
      startedAt: 1_000,
      endedAt: 2_000,
    });
    expect(timeline.silenceMs(10_000)).toBe(8_000);

    // Un turno viejo que llega tarde no hace retroceder la última actividad.
    timeline.recordTurn({
      id: 'aun-mas-viejo',
      speakerId: 'luis',
      speakerName: 'Luis',
      text: 'hola',
      startedAt: 500,
      endedAt: 1_500,
    });
    expect(timeline.silenceMs(10_000)).toBe(8_000);

    // Fin de habla más reciente que el último turno.
    timeline.startSpeaking('ana', 'Ana', 9_000);
    timeline.stopSpeaking('ana', 9_500);
    expect(timeline.silenceMs(10_000)).toBe(500);
  });

  it('registra cuándo habló el bot y no retrocede con eventos viejos', () => {
    const timeline = new VoiceTimeline({ now: () => 10_000 });
    expect(timeline.botSilenceMs()).toBe(Number.POSITIVE_INFINITY);

    timeline.noteBotSpeech(1_000, 2_000);
    expect(timeline.botSilenceMs(10_000)).toBe(8_000);

    timeline.noteBotSpeech(500, 1_500);
    expect(timeline.botSilenceMs(10_000)).toBe(8_000);

    timeline.noteBotSpeech(7_000, 7_500);
    expect(timeline.botSilenceMs(10_000)).toBe(2_500);
  });

  it('guarda MD, deduplica por messageId, recorta y filtra por usuario', () => {
    const timeline = new VoiceTimeline({ maxDirectMessages: 2, now: () => 10_000 });

    timeline.recordDirectMessage({
      messageId: 'm1',
      userId: 'ana',
      authorName: 'Ana',
      content: 'uno',
      at: 1_000,
    });
    timeline.recordDirectMessage({
      messageId: 'm2',
      userId: 'luis',
      content: 'dos',
      at: 2_000,
    });
    timeline.recordDirectMessage({
      messageId: 'm3',
      userId: 'ana',
      authorName: 'Ana',
      content: 'tres',
      at: 3_000,
    });

    expect(timeline.recentDirectMessages().map((message) => message.messageId)).toEqual([
      'm2',
      'm3',
    ]);

    const duplicate = timeline.recordDirectMessage({
      messageId: 'm2',
      userId: 'otro',
      content: 'duplicado',
      at: 4_000,
    });
    expect(duplicate.content).toBe('dos');
    expect(duplicate.userId).toBe('luis');
    expect(timeline.recentDirectMessages(10).map((message) => message.messageId)).toEqual([
      'm2',
      'm3',
    ]);

    expect(
      timeline.recentDirectMessages(10, 'ana').map((message) => message.messageId),
    ).toEqual(['m3']);

    const long = timeline.recordDirectMessage({
      messageId: 'm4',
      userId: 'ana',
      authorName: 'Ana',
      content: 'y'.repeat(400),
      at: 5_000,
    });
    expect(long.content.length).toBeLessThanOrEqual(240);
    expect(long.content.endsWith('…')).toBe(true);
    // El tope de 2 ya desplazó m2 y m3.
    expect(timeline.recentDirectMessages().map((message) => message.messageId)).toEqual([
      'm3',
      'm4',
    ]);
  });

  it('incluye los turnos del bot sin contar como actividad humana', () => {
    const now = at(20, 0, 10);
    const timeline = new VoiceTimeline({ now: () => now });
    timeline.recordTurn({
      id: 'humano',
      speakerId: 'ana',
      speakerName: 'Ana',
      text: 'hola',
      startedAt: at(19, 58, 55),
      endedAt: at(19, 59, 0),
    });
    timeline.recordTurn({
      id: 'bot',
      speakerId: 'bot',
      speakerName: 'KaraKord',
      text: 'respuesta del bot',
      startedAt: at(20, 0, 4),
      endedAt: at(20, 0, 5),
      role: 'bot',
    });

    expect(timeline.recentTurns().map((turn) => turn.role)).toEqual(['human', 'bot']);
    // El turno del bot no reinicia el silencio humano.
    expect(timeline.silenceMs(now)).toBe(70_000);
    const panorama = timeline.describePanorama({ now, timeZone: 'UTC' });
    expect(panorama).toContain('KaraKord: respuesta del bot');
  });

  it('describe un panorama determinista con horas, hablantes y MD', () => {
    const now = at(20, 15, 30);
    const timeline = new VoiceTimeline({ now: () => now });

    timeline.recordTurn({
      id: 't1',
      speakerId: 'ana',
      speakerName: 'Ana',
      text: 'hola a todos',
      startedAt: at(20, 14, 58),
      endedAt: at(20, 15, 0),
    });
    timeline.recordTurn({
      id: 't2',
      speakerId: 'luis',
      speakerName: 'Luis',
      text: 'hola',
      startedAt: at(20, 15, 5),
      endedAt: at(20, 15, 10),
    });
    timeline.startSpeaking('ana', 'Ana', at(20, 15, 20));
    timeline.recordDirectMessage({
      messageId: 'dm1',
      userId: 'luis',
      authorName: 'Luis',
      content: '¿me escuchás?',
      at: at(20, 15, 5),
    });
    timeline.noteBotSpeech(at(20, 14, 0), at(20, 14, 5));

    const panorama = timeline.describePanorama({ now, timeZone: 'UTC' });

    expect(panorama).toBe(
      [
        'Panorama de la llamada de voz — hora local 20:15:30 (UTC):',
        'Hablan ahora (1):',
        '- Ana: desde hace 10s',
        'Silencio actual: 0s (hay alguien hablando).',
        'KaraKord habló por última vez hace 85s.',
        'Últimos turnos:',
        '[20:15:00] Ana: hola a todos (hace 30s)',
        '[20:15:10] Luis: hola (hace 20s)',
        'Mensajes privados recientes:',
        '[20:15:05] Luis te escribió por privado: "¿me escuchás?"',
      ].join('\n'),
    );
    // Mismo estado y mismo reloj: mismo texto, sin datos nuevos.
    expect(timeline.describePanorama({ now, timeZone: 'UTC' })).toBe(panorama);
  });

  it('respeta la zona horaria opcional del panorama', () => {
    const now = at(20, 15, 30);
    const timeline = new VoiceTimeline({ now: () => now });
    timeline.recordTurn({
      id: 't1',
      speakerId: 'ana',
      speakerName: 'Ana',
      text: 'hola',
      startedAt: at(20, 14, 58),
      endedAt: at(20, 15, 0),
    });

    const panorama = timeline.describePanorama({
      now,
      timeZone: 'America/Mexico_City',
    });

    expect(panorama).toContain('hora local 14:15:30 (America/Mexico_City)');
    expect(panorama).toContain('[14:15:00] Ana: hola (hace 30s)');
  });

  it('no incluye turnos fuera del límite ni inventa datos cuando está vacío', () => {
    const now = at(20, 2, 0);
    const timeline = new VoiceTimeline({ now: () => now });
    timeline.recordTurn({
      id: 'viejo',
      speakerId: 'viejo',
      speakerName: 'Viejo',
      text: 'turno viejo',
      startedAt: at(19, 59, 0),
      endedAt: at(20, 0, 0),
    });
    timeline.recordTurn({
      id: 'nuevo',
      speakerId: 'nuevo',
      speakerName: 'Nuevo',
      text: 'turno nuevo',
      startedAt: at(20, 0, 30),
      endedAt: at(20, 1, 0),
    });

    const panorama = timeline.describePanorama({
      now,
      timeZone: 'UTC',
      maxTurns: 1,
    });
    expect(panorama).toContain('[20:01:00] Nuevo: turno nuevo (hace 60s)');
    expect(panorama).not.toContain('Viejo');
    expect(panorama).not.toContain('turno viejo');

    const empty = new VoiceTimeline({ now: () => now });
    const emptyPanorama = empty.describePanorama({ now, timeZone: 'UTC' });
    expect(emptyPanorama).toContain('Nadie está hablando ahora.');
    expect(emptyPanorama).toContain('Silencio actual: sin actividad humana registrada.');
    expect(emptyPanorama).toContain('KaraKord todavía no habló en esta llamada.');
    expect(emptyPanorama).toContain('Sin turnos registrados todavía.');
    expect(emptyPanorama).not.toContain('te escribió por privado');
  });
});
