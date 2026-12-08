import { describe, expect, it } from 'vitest';
import { mentionsOtherName, mentionsOtherPerson, mentionsVoiceVocative } from '../src/voice/manager.js';
import { mentionsBotName } from '../src/voice/stt.js';

describe('mentionsOtherPerson', () => {
  it('detecta un pedido dirigido a otra persona del VC', () => {
    expect(
      mentionsOtherPerson('eh Néstor, te puedes salir de la llamada', ['Néstor', 'Lerit']),
    ).toBe(true);
  });

  it('no se activa cuando el pedido es para el bot', () => {
    expect(mentionsOtherPerson('Kara, te puedes salir de la llamada', ['Néstor'])).toBe(false);
  });

  it('no se activa por una mención casual sin pedido', () => {
    expect(mentionsOtherPerson('Néstor es un crack', ['Néstor'])).toBe(false);
  });

  it('tolera acentos y mayúsculas', () => {
    expect(mentionsOtherPerson('NESTOR, SALTE DE LA LLAMADA', ['Néstor'])).toBe(true);
  });
});

describe('mentionsOtherName', () => {
  it('detecta el nombre de otra persona al inicio de una pregunta', () => {
    expect(mentionsOtherName('Néstor, ¿te vas?', ['Néstor'])).toBe(true);
    expect(mentionsOtherName('¿Qué opinas?', ['Néstor'])).toBe(false);
  });
});

describe('mentionsBotName con variantes del STT', () => {
  it('reconoce variantes con prefijo y sufijo', () => {
    expect(mentionsBotName('Hola Karakor', { botName: 'KaraKord' })).toBe(true);
    expect(mentionsBotName('Hola Karo', { botName: 'KaraKord', aliases: ['Karo'] })).toBe(true);
  });

  it('no confunde una mención casual a otra persona', () => {
    expect(mentionsBotName('Hola Néstor', { botName: 'KaraKord' })).toBe(false);
  });
});

describe('mentionsVoiceVocative', () => {
  it('acepta variantes comunes solo como vocativo', () => {
    expect(mentionsVoiceVocative('Mesa, ¿cómo estás?', ['mesa'])).toBe(true);
    expect(mentionsVoiceVocative('Hola mesa', ['mesa'])).toBe(true);
    expect(mentionsVoiceVocative('la mesa está sucia', ['mesa'])).toBe(false);
  });
});
