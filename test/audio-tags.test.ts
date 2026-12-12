import { describe, expect, it } from 'vitest';
import {
  normalizeAudioTags,
  stripAudioTags,
  supportsAudioTags,
} from '../src/voice/audioTags.js';
import { textForModel } from '../src/voice/tts.js';

describe('etiquetas de audio', () => {
  it('traduce las etiquetas en español al inglés canónico', () => {
    expect(normalizeAudioTags('No manches [risas] qué risa [suspiro]')).toBe(
      'No manches [laughs] qué risa [sighs]',
    );
    expect(normalizeAudioTags('[susurro] ven acá')).toBe('[whispers] ven acá');
    expect(normalizeAudioTags('[llorando] ya no')).toBe('[crying] ya no');
  });

  it('entiende el enojo y lo deja listo para el modelo', () => {
    expect(normalizeAudioTags('Estoy [enojada] de verdad')).toBe('Estoy [angry] de verdad');
    expect(stripAudioTags('Estoy [enojada] de verdad')).toBe('Estoy de verdad');
  });

  it('deja intactos los corchetes que no son etiquetas', () => {
    expect(normalizeAudioTags('dijo [entre corchetes] y siguió')).toBe(
      'dijo [entre corchetes] y siguió',
    );
  });

  it('quita las etiquetas del texto que va al chat', () => {
    expect(stripAudioTags('Hola [laughs] qué risa.')).toBe('Hola qué risa.');
    expect(stripAudioTags('[susurro] ven')).toBe('ven');
    expect(stripAudioTags('dijo [entre corchetes]')).toBe('dijo [entre corchetes]');
  });

  it('solo los modelos v3 y v4 entienden etiquetas', () => {
    expect(supportsAudioTags('eleven_v4')).toBe(true);
    expect(supportsAudioTags('eleven_v4_turbo')).toBe(true);
    expect(supportsAudioTags('eleven_v3')).toBe(true);
    expect(supportsAudioTags('eleven_multilingual_v2')).toBe(false);
  });
});

describe('texto para el modelo de voz', () => {
  it('con v4 manda la etiqueta traducida', () => {
    expect(textForModel('Hola [risas] qué risa', 'eleven_v4')).toBe(
      'Hola [laughs] qué risa',
    );
  });

  it('con un modelo viejo quita la etiqueta para que no la lea', () => {
    expect(textForModel('Hola [risas] qué risa', 'eleven_multilingual_v2')).toBe(
      'Hola qué risa',
    );
  });
});
