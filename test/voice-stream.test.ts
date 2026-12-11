import { describe, expect, it } from 'vitest';
import {
  AsyncTextQueue,
  SpeechChunker,
  isRepeatedVoiceChunk,
  speakIncrementally,
} from '../src/voice/stream.js';
import type { TtsResult } from '../src/voice/tts.js';

function audio(name: string): TtsResult {
  return {
    path: name,
    durationMs: 10,
    voiceMessage: true,
    provider: 'test',
    cached: false,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timeout esperando condicion');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe('SpeechChunker', () => {
  it('emite la primera frase en cuanto llega el signo de cierre', () => {
    const chunker = new SpeechChunker();
    expect(chunker.push('Hola, ¿cómo est')).toEqual([]);
    expect(chunker.push('ás? ')).toEqual(['Hola, ¿cómo estás?']);
    expect(chunker.push('Me alegro')).toEqual([]);
    expect(chunker.flush()).toEqual(['Me alegro']);
  });

  it('agrupa las frases de un párrafo en un solo trozo', () => {
    const chunker = new SpeechChunker({ paragraphMode: true });
    expect(chunker.push('Primera frase. ')).toEqual([]);
    expect(chunker.push('Segunda frase. ')).toEqual([]);
    expect(chunker.push('Tercera frase.\n\n')).toEqual([
      'Primera frase. Segunda frase. Tercera frase.',
    ]);
    expect(chunker.push('Otro párrafo')).toEqual([]);
    expect(chunker.flush()).toEqual(['Otro párrafo']);
  });

  it('emite la primera frase antes de cerrar el párrafo', () => {
    const chunker = new SpeechChunker({ paragraphMode: true, eagerFirstChunk: true });
    expect(chunker.push('Primera frase completa. ')).toEqual(['Primera frase completa.']);
    expect(chunker.push('Segunda frase.\n\n')).toEqual(['Segunda frase.']);
  });

  it('junta frases cortas para no cambiar de tono en cada una', () => {
    const chunker = new SpeechChunker();
    expect(chunker.push('Hola. ')).toEqual([]);
    expect(chunker.push('¿Cómo estás? ')).toEqual(['Hola. ¿Cómo estás?']);
  });

  it('corta una frase larga por coma para no acumular texto', () => {
    const chunker = new SpeechChunker({ minChars: 20, firstMinChars: 12, maxChars: 80 });
    const chunks = chunker.push('Esta es una frase bastante larga, y sigue con más palabras');
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatch(/,\s*$/);
    expect(chunker.flush().join(' ')).toContain('sigue con más palabras');
  });

  it('respeta el limite duro de caracteres', () => {
    const chunker = new SpeechChunker({ minChars: 10, maxChars: 30 });
    const chunks = chunker.push('palabra '.repeat(10));
    expect(chunks[0]?.length).toBeLessThanOrEqual(31);
    expect(chunks.join(' ')).not.toMatch(/\s{2,}/);
  });

  it('descarta directivas partidas entre tokens y NO_REPLY', () => {
    const chunker = new SpeechChunker();
    expect(chunker.push('Listo, ya me voy. ')).toEqual(['Listo, ya me voy.']);
    expect(chunker.push('[[le')).toEqual([]);
    expect(chunker.push('ave]]')).toEqual([]);
    expect(chunker.flush()).toEqual([]);

    const silent = new SpeechChunker();
    expect(silent.push('NO_REPLY')).toEqual([]);
    expect(silent.flush()).toEqual([]);
  });
});

describe('speakIncrementally', () => {
  it('sintetiza el siguiente trozo mientras suena el anterior', async () => {
    const queue = new AsyncTextQueue();
    const synthesized: string[] = [];
    const played: string[] = [];
    let releaseFirstPlay: () => void = () => undefined;

    const run = speakIncrementally({
      chunks: queue,
      synthesize: async (text) => {
        synthesized.push(text);
        return audio(text);
      },
      play: async (item) => {
        played.push(item.path);
        if (item.path === 'uno') {
          await new Promise<void>((resolve) => {
            releaseFirstPlay = resolve;
          });
        }
      },
    });

    queue.push('uno');
    queue.push('dos');
    queue.close();

    await waitFor(() => played.length === 1);
    // El segundo trozo ya se sintetizo aunque el primero siga sonando.
    expect(synthesized).toEqual(['uno', 'dos']);
    expect(played).toEqual(['uno']);

    releaseFirstPlay();
    await run;
    expect(played).toEqual(['uno', 'dos']);
  });

  it('pasa el texto anterior para mantener la prosodia entre trozos', async () => {
    const queue = new AsyncTextQueue();
    const contexts: Array<string | undefined> = [];
    const run = speakIncrementally({
      chunks: queue,
      synthesize: async (text, context) => {
        contexts.push(context?.previousText);
        return audio(text);
      },
      play: async () => undefined,
    });
    queue.push('uno');
    queue.push('dos');
    queue.close();
    await run;
    expect(contexts).toEqual([undefined, 'uno']);
  });

  it('se detiene al cancelar sin reproducir el resto', async () => {
    const queue = new AsyncTextQueue();
    const played: string[] = [];
    let cancelled = false;

    const run = speakIncrementally({
      chunks: queue,
      synthesize: async (text) => audio(text),
      play: async (item) => {
        played.push(item.path);
        cancelled = true;
      },
      cancelled: () => cancelled,
    });

    queue.push('uno');
    queue.push('dos');
    queue.close();

    const result = await run;
    expect(played).toEqual(['uno']);
    expect(result.cancelled).toBe(true);
    expect(result.chunksPlayed).toBe(1);
  });

  it('si un trozo falla, sigue con el siguiente', async () => {
    const queue = new AsyncTextQueue();
    const played: string[] = [];
    const failures: string[] = [];

    const run = speakIncrementally({
      chunks: queue,
      synthesize: async (text) => {
        if (text === 'malo') throw new Error('TTS roto');
        return audio(text);
      },
      play: async (item) => {
        played.push(item.path);
      },
      onSynthesisError: (_error, text) => failures.push(text),
    });

    queue.push('malo');
    queue.push('bueno');
    queue.close();

    const result = await run;
    expect(failures).toEqual(['malo']);
    expect(played).toEqual(['bueno']);
    expect(result.chunksFailed).toBe(1);
    expect(result.chunksPlayed).toBe(1);
  });
});

describe('isRepeatedVoiceChunk', () => {
  it('detecta una repetición casi literal', () => {
    expect(
      isRepeatedVoiceChunk('La verdad es que no lo sé.', 'la verdad es que no lo se'),
    ).toBe(true);
  });

  it('no bloquea coletillas cortas', () => {
    expect(isRepeatedVoiceChunk('Sí, sí.', 'Sí, sí.')).toBe(false);
    expect(isRepeatedVoiceChunk('Claro', 'Claro.')).toBe(false);
  });

  it('no bloquea frases parecidas con contenido distinto', () => {
    expect(
      isRepeatedVoiceChunk(
        'La verdad es que no lo sé.',
        'La verdad es que no lo sabía.',
      ),
    ).toBe(false);
    expect(
      isRepeatedVoiceChunk(
        'Mañana podemos quedar para cenar.',
        'Mañana podemos quedar para comer.',
      ),
    ).toBe(false);
  });
});
