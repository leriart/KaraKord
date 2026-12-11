import type { Message } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import {
  createNativePoll,
  createThreadForReply,
  safeEditMessage,
  sanitizeOutgoingText,
  sendInThread,
  type PollSendChannel,
} from '../src/actions/discordActions.js';

describe('filtro de salida de Discord', () => {
  it('quita directivas completas, en medio del texto y una cortada al final', () => {
    expect(sanitizeOutgoingText('[[reply_to_current]] Hola')).toBe('Hola');
    expect(sanitizeOutgoingText('Hola [[reply_to_current]] mundo')).toBe('Hola mundo');
    expect(sanitizeOutgoingText('Hola [[reply_to')).toBe('Hola');
    expect(sanitizeOutgoingText('[[reply_to_current]]')).toBe('');
  });

  it('limpia cada fragmento de un hilo y no envía los que quedan vacíos', async () => {
    const send = vi.fn(async (_payload: unknown) => ({ id: 'thread-message' }));
    const result = await sendInThread(
      { send },
      ['[[reply_to_current]] hola', '[[reply_to_current]]', 'Hola [[reply_to'],
    );

    expect(result).toEqual({ ok: true, sent: 2 });
    const contents = send.mock.calls.map(
      (call) => (call[0] as { content: string }).content,
    );
    expect(contents).toEqual(['hola', 'Hola']);
  });

  it('edita sin directivas y no toca el mensaje si el texto queda vacío', async () => {
    const edit = vi.fn(async () => undefined);
    const message = { id: 'message-1', edit } as unknown as Message;

    expect(await safeEditMessage(message, '[[reply_to_current]] hola')).toEqual({
      ok: true,
      id: 'message-1',
    });
    expect(edit).toHaveBeenCalledWith({
      content: 'hola',
      allowedMentions: { parse: [] },
    });

    edit.mockClear();
    expect(await safeEditMessage(message, '[[reply_to_current]]')).toEqual({
      ok: false,
      error: 'contenido vacio',
    });
    expect(edit).not.toHaveBeenCalled();
  });

  it('limpia pregunta y respuestas de la encuesta antes de channel.send', async () => {
    const send = vi.fn(async (_payload: unknown) => ({ id: 'poll-1' }));
    const channel = { send } as unknown as PollSendChannel;

    const result = await createNativePoll(channel, {
      question: '[[reply_to_current]] ¿Café o té?',
      answers: ['[[reply_to_current]] Café', 'Té'],
    });

    expect(result).toEqual({ id: 'poll-1' });
    const payload = send.mock.calls[0]?.[0] as {
      poll: { question: { text: string }; answers: Array<{ text: string }> };
    };
    expect(payload.poll.question.text).toBe('¿Café o té?');
    expect(payload.poll.answers.map((answer) => answer.text)).toEqual(['Café', 'Té']);
  });

  it('no publica una encuesta cuya pregunta queda vacía tras limpiar', async () => {
    const send = vi.fn(async (_payload: unknown) => ({ id: 'poll-1' }));
    const channel = { send } as unknown as PollSendChannel;

    expect(
      await createNativePoll(channel, {
        question: '[[reply_to_current]]',
        answers: ['Sí', 'No'],
      }),
    ).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('limpia el nombre del hilo', async () => {
    const startThread = vi.fn(async (options: { name: string }) => ({
      id: 'thread-1',
      name: options.name,
    }));
    const message = { startThread } as unknown as Message;

    await createThreadForReply(message, { name: '[[reply_to_current]] Tema del hilo' });

    expect(startThread).toHaveBeenCalledTimes(1);
    expect(
      (startThread.mock.calls[0]?.[0] as { name: string }).name,
    ).toBe('Tema del hilo');
  });
});
