import { describe, expect, it } from 'vitest';
import {
  DM_ACK_DEFAULT_QUIET_MS,
  DM_SUMMARY_MAX_CHARS,
  expectsDirectMessage,
  shouldAcknowledgeDmInVoice,
  shouldBridgeDirectMessage,
  summarizeDirectMessage,
} from '../src/voice/dmBridge.js';

describe('expectsDirectMessage', () => {
  it.each([
    'te lo mando por privado',
    'Te lo paso por DM.',
    'te escribo al privado',
    '¿me mandás por privado?',
    'Mándame por privado',
    'te lo envío por MD',
    'te lo mando al DM',
    'pasámelo por privado',
    'te lo dejo por privado',
    'te escribo en privado',
    'hablamos en privado',
    'te hablo en dm',
    'te lo envío al md',
    'te mando un dm',
    'mandame un md',
    'te mando un privado',
    'te dejo un mensaje privado',
    'TE LO ENVÍO POR MD',
  ])('detecta la intención de MD en %j', (text) => {
    expect(expectsDirectMessage(text)).toBe(true);
  });

  it.each([
    '',
    '   ',
    'eso es privado',
    'mi vida privada no te importa',
    'trabajo en el sector privado',
    'fue una conversación privada',
    'es un asunto privado',
    'el mensaje es privado',
    'en privado creo que se equivocó',
    'en privado no le digo nada a nadie',
    'cambié el formato al md',
    'el DM del juego es muy estricto',
    'juego de rol con un DM',
    'te mando un mensaje',
    'te lo paso por correo',
    'te escribo mañana',
    'lo hablamos en la reunión',
    'privado de libertad',
  ])('no confunde %j con un MD', (text) => {
    expect(expectsDirectMessage(text)).toBe(false);
  });

  it('tolera texto con saltos de línea y mayúsculas', () => {
    expect(expectsDirectMessage('bueno...\nTE LO MANDO\nPOR PRIVADO')).toBe(true);
  });
});

describe('summarizeDirectMessage', () => {
  const now = 1_700_000_000_000;

  it('arma una línea compacta con autor, edad y contenido', () => {
    const summary = summarizeDirectMessage({
      authorName: 'Juan',
      content: 'hola, ¿todo bien?',
      at: now - 20_000,
      now,
    });
    expect(summary).toBe('[hace 20 s] Juan te escribió por privado: "hola, ¿todo bien?"');
  });

  it('usa "Alguien" cuando no hay nombre y "hace un momento" para mensajes recientes', () => {
    const summary = summarizeDirectMessage({
      authorName: '   ',
      content: 'mirá esto',
      at: now + 5_000,
      now,
    });
    expect(summary).toBe('[hace un momento] Alguien te escribió por privado: "mirá esto"');
  });

  it('colapsa saltos de línea y espacios repetidos en una sola línea', () => {
    const summary = summarizeDirectMessage({
      authorName: 'Ana',
      content: '  hola\n\n   esto   es\tuna prueba  ',
      at: now - 1_000,
      now,
    });
    expect(summary).toBe('[hace 1 s] Ana te escribió por privado: "hola esto es una prueba"');
    expect(summary).not.toContain('\n');
  });

  it('trunca contenidos largos con elipsis', () => {
    const content = 'a'.repeat(DM_SUMMARY_MAX_CHARS + 80);
    const summary = summarizeDirectMessage({ authorName: 'Leo', content, at: now, now });
    expect(summary.endsWith('…"')).toBe(true);
    expect(summary).toContain('…');
    expect(summary.length).toBeLessThan(content.length);
  });

  it('evita comillas rectas internas que rompan el entrecomillado', () => {
    const summary = summarizeDirectMessage({
      authorName: 'Sofi',
      content: 'me dijo "dale" y listo',
      at: now,
      now,
    });
    expect(summary).toBe(
      '[hace un momento] Sofi te escribió por privado: "me dijo \'dale\' y listo"',
    );
  });

  it('marca los MD sin texto', () => {
    const summary = summarizeDirectMessage({ authorName: 'Nico', content: '   ', at: now, now });
    expect(summary).toBe('[hace un momento] Nico te escribió por privado: "(sin texto)"');
  });

  it('usa unidades de minutos, horas y días', () => {
    const minutes = summarizeDirectMessage({ content: 'x', at: now - 90_000, now });
    const hours = summarizeDirectMessage({ content: 'x', at: now - 2 * 3_600_000, now });
    const days = summarizeDirectMessage({ content: 'x', at: now - 3 * 86_400_000, now });
    expect(minutes.startsWith('[hace 1 min]')).toBe(true);
    expect(hours.startsWith('[hace 2 h]')).toBe(true);
    expect(days.startsWith('[hace 3 d]')).toBe(true);
  });
});

describe('shouldBridgeDirectMessage', () => {
  it('acepta un MD esperado aunque el owner no lo haya autorizado explícitamente', () => {
    expect(shouldBridgeDirectMessage({ expected: true, authorizedByOwner: false })).toBe(true);
  });

  it('acepta un MD de alguien autorizado por el owner aunque no se esperara', () => {
    expect(shouldBridgeDirectMessage({ expected: false, authorizedByOwner: true })).toBe(true);
  });

  it('no incorpora a la llamada un MD no esperado ni autorizado', () => {
    expect(shouldBridgeDirectMessage({ expected: false, authorizedByOwner: false })).toBe(false);
  });
});

describe('shouldAcknowledgeDmInVoice', () => {
  const base = {
    expected: true,
    activeSpeakers: 0,
    msSinceHumanSpeech: 5_000,
    msSinceBotSpeech: 5_000,
  };

  it('acepta cuando se esperaba el MD y hay silencio de ambas partes', () => {
    expect(shouldAcknowledgeDmInVoice(base)).toBe(true);
  });

  it('rechaza si no se esperaba el MD', () => {
    expect(shouldAcknowledgeDmInVoice({ ...base, expected: false })).toBe(false);
  });

  it('rechaza si hay alguien hablando', () => {
    expect(shouldAcknowledgeDmInVoice({ ...base, activeSpeakers: 1 })).toBe(false);
    expect(shouldAcknowledgeDmInVoice({ ...base, activeSpeakers: 3 })).toBe(false);
  });

  it('rechaza si la última voz humana es demasiado reciente', () => {
    expect(shouldAcknowledgeDmInVoice({ ...base, msSinceHumanSpeech: 900 })).toBe(false);
  });

  it('rechaza si KaraKord acaba de terminar de hablar', () => {
    expect(shouldAcknowledgeDmInVoice({ ...base, msSinceBotSpeech: 300 })).toBe(false);
    expect(shouldAcknowledgeDmInVoice({ ...base, msSinceBotSpeech: 2_000 })).toBe(false);
  });

  it('respeta el umbral por defecto justo en el límite', () => {
    expect(
      shouldAcknowledgeDmInVoice({
        ...base,
        msSinceHumanSpeech: DM_ACK_DEFAULT_QUIET_MS - 1,
        msSinceBotSpeech: DM_ACK_DEFAULT_QUIET_MS,
      }),
    ).toBe(false);
    expect(
      shouldAcknowledgeDmInVoice({
        ...base,
        msSinceHumanSpeech: DM_ACK_DEFAULT_QUIET_MS,
        msSinceBotSpeech: DM_ACK_DEFAULT_QUIET_MS,
      }),
    ).toBe(true);
  });

  it('permite configurar un silencio distinto', () => {
    expect(
      shouldAcknowledgeDmInVoice({
        ...base,
        msSinceHumanSpeech: 1_000,
        msSinceBotSpeech: 1_000,
        quietMs: 1_000,
      }),
    ).toBe(true);
    expect(
      shouldAcknowledgeDmInVoice({
        ...base,
        msSinceHumanSpeech: 999,
        msSinceBotSpeech: 1_000,
        quietMs: 1_000,
      }),
    ).toBe(false);
  });

  it('trata tiempos no finitos como silencio cero', () => {
    expect(
      shouldAcknowledgeDmInVoice({
        ...base,
        msSinceHumanSpeech: Number.NaN,
        msSinceBotSpeech: Number.POSITIVE_INFINITY,
      }),
    ).toBe(false);
    expect(
      shouldAcknowledgeDmInVoice({
        ...base,
        activeSpeakers: Number.NaN,
      }),
    ).toBe(false);
  });
});
