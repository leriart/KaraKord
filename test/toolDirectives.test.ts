import { describe, expect, it } from 'vitest';
import {
  parseTextualToolCalls,
  stripResidualDirectives,
} from '../src/actions/toolDirectives.js';

describe('directivas de herramientas escritas como texto', () => {
  it('extrae send_voice_note con argumentos y limpia el mensaje', () => {
    const raw =
      'Ah, entonces ese era el lío: ya le mando el audio sin problema.\n\n' +
      '[[send_voice_note text="Hola, Juana. Soy Kara, la que te escribió hace un rato." userId="123456789012345678" style="warm"]]';
    const { text, calls } = parseTextualToolCalls(raw, ['send_voice_note']);
    expect(text).toBe('Ah, entonces ese era el lío: ya le mando el audio sin problema.');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      name: 'send_voice_note',
      args: {
        text: 'Hola, Juana. Soy Kara, la que te escribió hace un rato.',
        userId: '123456789012345678',
        style: 'warm',
      },
    });
    expect(calls[0]?.raw).toContain('[[send_voice_note');
  });

  it('no toca las directivas conocidas del chat', () => {
    const raw = '[[send:#general|hola]] [[voice]] [[poll:a | b | c]]';
    const { text, calls } = parseTextualToolCalls(raw, ['send', 'voice', 'poll']);
    expect(calls).toHaveLength(0);
    expect(text).toBe(raw);
  });

  it('no extrae una herramienta que no está disponible', () => {
    const raw = '[[send_voice_note text="Hola"]]';
    const { text, calls } = parseTextualToolCalls(raw, ['send_media']);
    expect(calls).toHaveLength(0);
    expect(text).toBe(raw);
  });

  it('quita una llamada que quedó cruda antes de publicar', () => {
    expect(stripResidualDirectives('Hola [[send_voice_note text="x"]] mundo')).toBe(
      'Hola mundo',
    );
    expect(stripResidualDirectives('[[send_voice_note text="x" userId="1"')).toBe('');
    expect(stripResidualDirectives('[[voice]]')).toBe('');
    expect(stripResidualDirectives('Te aviso cuando salga.\n\n[[reply_to')).toBe(
      'Te aviso cuando salga.',
    );
    expect(stripResidualDirectives('hola [[reply_to:')).toBe('hola');
  });
});
