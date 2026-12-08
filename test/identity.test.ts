import { afterEach, describe, expect, it } from 'vitest';
import { buildDiscordMessages } from '../src/brain/context.js';
import { shouldRespondToTranscript } from '../src/voice/stt.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

describe('identidad configurable', () => {
  it('usa el nombre y el system prompt del dashboard en el contexto', () => {
    env = createTestEnv();
    env.settings.update({
      identity: {
        name: 'Nova',
        tone: 'seco',
        systemPrompt: 'Eres Nova, una persona digital con criterio.',
      },
    });
    const settings = env.settings.get();
    const messages = buildDiscordMessages({
      authorId: 'u1',
      authorName: 'Alex',
      content: 'hola',
      channelId: 'c1',
      channelName: 'general',
      isDM: false,
      isMentioned: true,
      replyToBot: false,
      persona: settings.identity,
      botName: settings.identity.name,
      history: [
        {
          id: 'm0',
          channelId: 'c1',
          guildId: 'g1',
          userId: 'u9',
          authorName: 'Alex',
          role: 'user',
          content: 'hola',
          createdAt: Date.now() - 30_000,
          isDm: false,
        },
        {
          id: 'm1',
          channelId: 'c1',
          guildId: 'g1',
          userId: 'bot',
          authorName: 'Nova',
          role: 'assistant',
          content: 'hola de vuelta',
          createdAt: Date.now() - 10_000,
          isDm: false,
        },
      ],
    });
    expect(messages[0]?.content).toContain('Tu nombre en esta superficie es Nova');
    expect(messages[0]?.content).toContain('Eres Nova, una persona digital con criterio.');
    expect(messages.map((message) => message.content).join('\n')).toContain('hola de vuelta');
    expect(messages.find((message) => message.role === 'assistant')?.content).toBe('hola de vuelta');
  });

  it('marca la antigüedad de los mensajes del historial', () => {
    env = createTestEnv();
    const settings = env.settings.get();
    const messages = buildDiscordMessages({
      authorId: 'u1',
      authorName: 'Alex',
      content: 'no me hables así',
      channelId: 'c1',
      channelName: 'general',
      isDM: false,
      isMentioned: false,
      replyToBot: false,
      persona: settings.identity,
      botName: settings.identity.name,
      history: [
        {
          id: 'm1',
          channelId: 'c1',
          guildId: 'g1',
          userId: 'u8',
          authorName: 'Kara',
          role: 'user',
          content: '[nota de voz] buenos días a todo el servidor',
          createdAt: Date.now() - 25 * 60_000,
          isDm: false,
        },
      ],
    });
    expect(messages.map((message) => message.content).join('\n')).toContain('(hace 25 min)');
  });

  it('marca a qué mensaje responde cada línea del historial', () => {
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
      history: [
        {
          id: 'm0',
          channelId: 'c1',
          guildId: 'g1',
          userId: 'u2',
          authorName: 'Zack',
          role: 'user',
          content: 'manden sus checkpoints',
          createdAt: Date.now() - 60_000,
          isDm: false,
        },
        {
          id: 'm1',
          channelId: 'c1',
          guildId: 'g1',
          userId: 'u3',
          authorName: 'Razz',
          role: 'user',
          content: 'No',
          createdAt: Date.now() - 30_000,
          isDm: false,
          replyToId: 'm0',
        },
      ],
    });
    const transcript = messages.map((message) => message.content).join('\n');
    expect(transcript).toContain('responde a Zack');
    expect(transcript).toContain('manden sus checkpoints');
    expect(messages.some((message) => message.role === 'assistant')).toBe(false);
    expect(messages[messages.length - 1]?.role).toBe('user');
  });

  it('usa el nombre configurado como wake word de voz', () => {
    expect(shouldRespondToTranscript('oye Nova, que tal', { botName: 'Nova' })).toBe(true);
    expect(shouldRespondToTranscript('oye KaraKord, que tal', { botName: 'Nova' })).toBe(false);
  });

  it('acepta apodo y variantes transcritas por whisper', () => {
    expect(
      shouldRespondToTranscript('oye Neysa, ¿me escuchas?', {
        botName: 'KaraKord',
        aliases: ['Neysa'],
      }),
    ).toBe(true);
    expect(
      shouldRespondToTranscript('hola a todos', { botName: 'KaraKord', aliases: ['Nena'] }),
    ).toBe(false);
  });
});
