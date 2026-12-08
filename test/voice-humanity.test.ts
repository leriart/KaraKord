import { describe, expect, it } from 'vitest';
import {
  classifyUserUtterance,
  isBackchannelTranscript,
  isLaughterTranscript,
  pickVoiceStyle,
  shouldBackchannel,
} from '../src/voice/humanity.js';

describe('señales humanas de voz', () => {
  it('detecta risas puras sin confundirlas con frases', () => {
    expect(isLaughterTranscript('jaja')).toBe(true);
    expect(isLaughterTranscript('jajajaja')).toBe(true);
    expect(isLaughterTranscript('jeje')).toBe(true);
    expect(isLaughterTranscript('JA JA')).toBe(true);
    expect(isLaughterTranscript('xd')).toBe(true);
    expect(isLaughterTranscript('jaja, qué bueno')).toBe(false);
  });

  it('ignora muletillas de escucha pero no respuestas reales', () => {
    expect(isBackchannelTranscript('mmm')).toBe(true);
    expect(isBackchannelTranscript('ajá')).toBe(true);
    expect(isBackchannelTranscript('ya')).toBe(true);
    expect(isBackchannelTranscript('ok')).toBe(true);
    expect(isBackchannelTranscript('eh')).toBe(true);
    expect(isBackchannelTranscript('uh')).toBe(true);
    expect(isBackchannelTranscript('sí')).toBe(false);
    expect(isBackchannelTranscript('no')).toBe(false);
    expect(isBackchannelTranscript('¿en serio?')).toBe(false);
    expect(isBackchannelTranscript('ok, dale')).toBe(true);
  });

  it('clasifica el tipo de turno', () => {
    expect(classifyUserUtterance('¿me escuchás?')).toBe('question');
    expect(classifyUserUtterance('hola, buenas')).toBe('greeting');
    expect(classifyUserUtterance('me tengo que ir, chau')).toBe('farewell');
    expect(classifyUserUtterance('gracias, te quiero')).toBe('affection');
    expect(classifyUserUtterance('sos un boludo')).toBe('insult');
    expect(classifyUserUtterance('estoy triste y cansado')).toBe('complaint');
    expect(classifyUserUtterance('jajaja')).toBe('laughter');
    expect(classifyUserUtterance('mmm')).toBe('backchannel');
    expect(classifyUserUtterance('hoy jugué al fútbol')).toBe('statement');
  });

  it('decide muletillas de escucha solo en 1:1 y sin interrumpir', () => {
    const now = 1_000_000;
    expect(shouldBackchannel({ now, groupSize: 1 })).toBe(true);
    expect(shouldBackchannel({ now, groupSize: 2 })).toBe(false);
    expect(shouldBackchannel({ now, groupSize: 1, lastBackchannelAt: now - 5_000 })).toBe(
      false,
    );
    expect(shouldBackchannel({ now, groupSize: 1, lastBackchannelAt: now - 20_000 })).toBe(
      true,
    );
    expect(shouldBackchannel({ now, groupSize: 1, botSpeaking: true })).toBe(false);
    expect(shouldBackchannel({ now, groupSize: 1, lastKind: 'complaint' })).toBe(false);
    expect(shouldBackchannel({ now, groupSize: 1, lastKind: 'farewell' })).toBe(false);
  });

  it('elige entonación por clima, ánimo y relación', () => {
    expect(pickVoiceStyle({ transcript: 'jajaja' })).toBe('excited');
    expect(pickVoiceStyle({ transcript: 'bueno', conversationMood: 'tense' })).toBe('serious');
    expect(pickVoiceStyle({ transcript: 'bueno', conversationMood: 'warm' })).toBe('warm');
    expect(
      pickVoiceStyle({
        transcript: 'bueno',
        botMood: { valence: 0.5, energy: 0.1, irritation: 0.1 },
      }),
    ).toBe('tired');
    expect(
      pickVoiceStyle({
        transcript: 'bueno',
        botMood: { valence: 0.9, energy: 0.6, irritation: 0.1 },
        warmth: 0.8,
      }),
    ).toBe('warm');
  });

});
