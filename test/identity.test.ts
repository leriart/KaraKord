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
          id: 'm1',
          channelId: 'c1',
          guildId: 'g1',
          userId: 'bot',
          authorName: 'Nova',
          role: 'assistant',
          content: 'hola',
          createdAt: Date.now(),
          isDm: false,
        },
      ],
    });
    expect(messages[0]?.content).toContain('Tu nombre en esta superficie es Nova');
    expect(messages[0]?.content).toContain('Eres Nova, una persona digital con criterio.');
    expect(messages[0]?.content).toContain('Nova: hola');
  });

  it('usa el nombre configurado como wake word de voz', () => {
    expect(shouldRespondToTranscript('oye Nova, que tal', { botName: 'Nova' })).toBe(true);
    expect(shouldRespondToTranscript('oye KaraKord, que tal', { botName: 'Nova' })).toBe(false);
  });

  it('acepta apodo y variantes transcritas por whisper', () => {
    expect(
      shouldRespondToTranscript('oye Neysa, ¿me escuchas?', {
        botName: 'Asistente',
        aliases: ['Neysa'],
      }),
    ).toBe(true);
    expect(
      shouldRespondToTranscript('hola a todos', { botName: 'Asistente', aliases: ['Nena'] }),
    ).toBe(false);
  });
});
