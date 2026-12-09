import { describe, expect, it } from 'vitest';
import {
  analyzeChatStyle,
  describeChatStyle,
  replyLengthBudget,
  type ChatSample,
  type ChatStyle,
} from '../src/human/mirror.js';

const CLOSING =
  'Adáptate sin imitar a nadie en concreto ni copiar muletillas ajenas.';

function styleOf(overrides: Partial<ChatStyle> = {}): ChatStyle {
  return {
    samples: 10,
    medianWords: 8,
    p80Words: 12,
    emojiRate: 0.2,
    lowercaseStartRate: 0.2,
    noFinalPunctuationRate: 0.2,
    laughter: [],
    multiMessageRate: 0.1,
    botMedianWords: 8,
    ...overrides,
  };
}

function words(count: number): string {
  return Array.from({ length: count }, (_, index) => `palabra${index + 1}`).join(' ');
}

describe('analyzeChatStyle', () => {
  it('mide un canal corto, informal y con risa', () => {
    const messages: ChatSample[] = [
      { role: 'user', userId: 'u1', content: 'hola' },
      { role: 'user', userId: 'u1', content: 'que tal todo' },
      { role: 'user', userId: 'u1', content: 'jaja si' },
      { role: 'user', userId: 'u1', content: 'nos vemos luego' },
    ];
    const style = analyzeChatStyle(messages);
    expect(style.samples).toBe(4);
    expect(style.medianWords).toBe(2.5);
    expect(style.p80Words).toBe(3);
    expect(style.emojiRate).toBe(0);
    expect(style.lowercaseStartRate).toBe(1);
    expect(style.noFinalPunctuationRate).toBe(1);
    expect(style.laughter).toContain('jaja');
    expect(style.multiMessageRate).toBe(1);
    expect(style.botMedianWords).toBe(0);

    const block = describeChatStyle(style);
    expect(block.startsWith('[Cómo se escribe aquí]')).toBe(true);
    expect(block).toContain('Mensajes cortos');
    expect(block).toContain('minúsculas');
    expect(block).toContain('sin punto final');
    expect(block).toContain('jaja');
    expect(block).toContain(CLOSING);
    expect(block.length).toBeLessThanOrEqual(420);
  });

  it('mide un canal formal de mensajes largos', () => {
    const messages: ChatSample[] = Array.from({ length: 4 }, (_, index) => ({
      role: 'user' as const,
      userId: 'u1',
      content: `Este es el mensaje numero ${index + 1} con ${words(21)} y un final claro.`,
    }));
    const style = analyzeChatStyle(messages);
    expect(style.samples).toBe(4);
    expect(style.medianWords).toBe(32);
    expect(style.lowercaseStartRate).toBe(0);
    expect(style.noFinalPunctuationRate).toBe(0);
    const block = describeChatStyle(style);
    expect(block).toContain('Mensajes de longitud media');
    expect(block).toContain('Casi nadie usa emojis');
    expect(block).not.toContain('minúsculas');
  });

  it('no describe con menos de 4 mensajes humanos', () => {
    const style = analyzeChatStyle([
      { role: 'user', userId: 'u1', content: 'hola' },
      { role: 'user', userId: 'u1', content: 'que tal' },
      { role: 'user', userId: 'u1', content: 'bien' },
    ]);
    expect(style.samples).toBe(3);
    expect(describeChatStyle(style)).toBe('');
  });

  it('da el doble de peso al autor indicado', () => {
    const messages: ChatSample[] = [
      { role: 'user', userId: 'u2', content: words(10) },
      { role: 'user', userId: 'u2', content: words(10) },
      { role: 'user', userId: 'u1', content: 'hola amigo' },
      { role: 'user', userId: 'u1', content: 'hola amigo' },
    ];
    expect(analyzeChatStyle(messages).medianWords).toBe(6);
    expect(analyzeChatStyle(messages, { authorId: 'u1' }).medianWords).toBe(2);
  });

  it('detecta las formas de risa más usadas, con máximo 3', () => {
    const style = analyzeChatStyle([
      { role: 'user', userId: 'u1', content: 'jaja que bueno' },
      { role: 'user', userId: 'u2', content: 'jajaja igual' },
      { role: 'user', userId: 'u3', content: 'xdd' },
      { role: 'user', userId: 'u4', content: 'lol' },
      { role: 'user', userId: 'u5', content: 'jsjs' },
    ]);
    expect(style.laughter.length).toBeLessThanOrEqual(3);
    expect(style.laughter[0]).toBe('jaja');
    expect(describeChatStyle(style)).toContain('La risa aquí es');
  });

  it('avisa cuando el bot escribe mucho más largo que el resto', () => {
    const messages: ChatSample[] = [
      { role: 'user', userId: 'u1', content: 'hola que tal' },
      { role: 'user', userId: 'u1', content: 'todo bien va' },
      { role: 'user', userId: 'u2', content: 'genial todo bien' },
      { role: 'user', userId: 'u2', content: 'nos vemos luego' },
      { role: 'assistant', content: words(20) },
      { role: 'assistant', content: words(22) },
    ];
    const style = analyzeChatStyle(messages);
    expect(style.medianWords).toBe(3);
    expect(style.botMedianWords).toBe(21);
    expect(describeChatStyle(style)).toContain('acorta');
  });

  it('ignora vacíos, enlaces, adjuntos y bloques de código', () => {
    const style = analyzeChatStyle([
      { role: 'user', userId: 'u1', content: '   ' },
      { role: 'user', userId: 'u1', content: 'https://example.com/algo' },
      { role: 'user', userId: 'u1', content: '[imagen]' },
      { role: 'user', userId: 'u1', content: '```js\nconsole.log(1)\n```' },
    ]);
    expect(style.samples).toBe(0);
    expect(style.medianWords).toBe(0);
    expect(describeChatStyle(style)).toBe('');
  });

  it('cuenta palabras sin menciones ni URLs', () => {
    const style = analyzeChatStyle([
      {
        role: 'user',
        userId: 'u1',
        content: 'mira <@123456789012345678> https://example.com/x',
      },
    ]);
    expect(style.samples).toBe(1);
    expect(style.medianWords).toBe(1);
  });

  it('mide ráfagas del mismo autor y puntuación final', () => {
    const style = analyzeChatStyle([
      { role: 'user', userId: 'u1', content: 'hola' },
      { role: 'user', userId: 'u1', content: 'hola!' },
      { role: 'assistant', content: 'respuesta' },
      { role: 'user', userId: 'u2', content: 'hola.' },
      { role: 'user', userId: 'u3', content: 'hola…' },
    ]);
    expect(style.samples).toBe(4);
    expect(style.multiMessageRate).toBeCloseTo(1 / 3, 5);
    expect(style.noFinalPunctuationRate).toBe(0.25);
    expect(style.lowercaseStartRate).toBe(1);
  });
});

describe('describeChatStyle', () => {
  it('no supera el máximo de caracteres con todos los rasgos', () => {
    const block = describeChatStyle(
      styleOf({
        medianWords: 2,
        p80Words: 3,
        emojiRate: 0.9,
        lowercaseStartRate: 1,
        noFinalPunctuationRate: 1,
        laughter: ['jaja', 'xd', 'lol'],
        botMedianWords: 30,
      }),
    );
    expect(block).toContain('[Cómo se escribe aquí]');
    expect(block).toContain(CLOSING);
    expect(block.length).toBeLessThanOrEqual(420);
  });

  it('marca los emojis frecuentes y no inventa rasgos que no aplican', () => {
    const block = describeChatStyle(
      styleOf({ emojiRate: 0.8, lowercaseStartRate: 0.1, noFinalPunctuationRate: 0.1 }),
    );
    expect(block).toContain('emojis con frecuencia');
    expect(block).not.toContain('Casi nadie usa emojis');
    expect(block).not.toContain('minúsculas');
    expect(block).not.toContain('La risa');
  });
});

describe('replyLengthBudget', () => {
  it('es generoso con menos de 4 muestras', () => {
    expect(replyLengthBudget(styleOf({ samples: 3 }), 8)).toEqual({
      targetWords: 40,
      maxWords: 220,
    });
  });

  it('es generoso con mensajes entrantes largos', () => {
    expect(replyLengthBudget(styleOf({ medianWords: 6 }), 41)).toEqual({
      targetWords: 40,
      maxWords: 220,
    });
  });

  it('calcula el objetivo con la media y respeta los límites', () => {
    expect(replyLengthBudget(styleOf({ medianWords: 8, p80Words: 12 }), 10)).toEqual({
      targetWords: 9,
      maxWords: 27,
    });

    expect(replyLengthBudget(styleOf({ medianWords: 1, p80Words: 1 }), 1)).toEqual({
      targetWords: 4,
      maxWords: 12,
    });

    expect(replyLengthBudget(styleOf({ medianWords: 60, p80Words: 100 }), 10)).toEqual({
      targetWords: 35,
      maxWords: 200,
    });
  });
});
