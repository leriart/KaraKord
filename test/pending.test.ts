import { afterEach, describe, expect, it } from 'vitest';
import { beginInflight, inflightCount, waitForIdle } from '../src/util/inflight.js';
import { collectPendingQuestions, findRecentImageMessage, looksLikeClosure } from '../src/handlers/messageCreate.js';
import { buildDiscordMessages } from '../src/brain/context.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe('trabajo en curso', () => {
  it('cuenta y espera a que termine', async () => {
    const done = beginInflight();
    expect(inflightCount()).toBe(1);
    const waiting = waitForIdle(1_000);
    setTimeout(done, 10);
    await expect(waiting).resolves.toBe(true);
    expect(inflightCount()).toBe(0);
  });

  it('vence el plazo si no termina', async () => {
    const done = beginInflight();
    await expect(waitForIdle(10)).resolves.toBe(false);
    done();
  });
});

describe('cierres de conversación', () => {
  it('no trata una risa con pregunta como cierre', () => {
    expect(looksLikeClosure('jajajaja a qué te refieres con formalidades raras?')).toBe(false);
    expect(looksLikeClosure('jajaja')).toBe(true);
    expect(looksLikeClosure('gracias!')).toBe(true);
  });
});

describe('imagen en mensaje anterior', () => {
  const now = 1_800_000_000_000;
  const entry = (id: string, userId: string, content: string, at: number) => ({
    id,
    role: 'user',
    content,
    userId,
    authorName: 'Lerit',
    createdAt: at,
  });

  it('recupera la imagen que vino en un mensaje aparte', () => {
    const found = findRecentImageMessage(
      [
        entry('m1', 'u1', '[El autor adjuntó 1 imagen y las estás viendo.]', now - 30_000),
        entry('m2', 'u1', 'Para que veas', now - 10_000),
      ],
      { authorId: 'u1', currentId: 'm2', now },
    );
    expect(found?.id).toBe('m1');
  });

  it('ignora imágenes de otra persona o demasiado viejas', () => {
    expect(
      findRecentImageMessage(
        [entry('m1', 'u2', '[El autor adjuntó 1 imagen y las estás viendo.]', now - 10_000)],
        { authorId: 'u1', currentId: 'm2', now },
      ),
    ).toBeUndefined();
    expect(
      findRecentImageMessage(
        [entry('m1', 'u1', '[El autor adjuntó 1 imagen y las estás viendo.]', now - 600_000)],
        { authorId: 'u1', currentId: 'm2', now },
      ),
    ).toBeUndefined();
  });
});

describe('preguntas pendientes', () => {
  it('detecta una pregunta al bot sin respuesta posterior', () => {
    const now = Date.now();
    const pending = collectPendingQuestions(
      [
        {
          id: 'm1',
          role: 'user',
          content: 'Kara, entonces serías callada?',
          authorName: 'Diego',
          userId: 'u2',
          createdAt: now - 3 * 60_000,
        },
      ],
      { botName: 'Kara', excludeId: 'm2', now },
    );
    expect(pending).toHaveLength(1);
    expect(pending[0]?.author).toBe('Diego');
    expect(pending[0]?.text).toContain('callada');
  });

  it('la descarta si el bot ya respondió después', () => {
    const now = Date.now();
    const pending = collectPendingQuestions(
      [
        {
          id: 'm1',
          role: 'user',
          content: 'Kara, ¿todo bien?',
          authorName: 'Diego',
          userId: 'u2',
          createdAt: now - 5 * 60_000,
        },
        {
          id: 'm2',
          role: 'assistant',
          content: 'Todo bien, aquí ando.',
          authorName: 'Kara',
          userId: 'bot',
          createdAt: now - 4 * 60_000,
        },
      ],
      { botName: 'Kara', now },
    );
    expect(pending).toHaveLength(0);
  });

  it('el contexto incluye la pregunta pendiente', () => {
    env = createTestEnv();
    const settings = env.settings.get();
    const messages = buildDiscordMessages({
      authorId: 'u1',
      authorName: 'Lerit',
      content: 'hola',
      channelId: 'c1',
      channelName: 'general',
      isDM: false,
      isMentioned: true,
      replyToBot: false,
      persona: settings.identity,
      botName: settings.identity.name,
      pendingQuestions: [{ author: 'Diego', text: '¿Entonces serías callada?', at: Date.now() - 60_000 }],
    });
    expect(messages[0]?.content).toContain('quedaron sin respuesta');
    expect(messages[0]?.content).toContain('¿Entonces serías callada?');
  });
});

