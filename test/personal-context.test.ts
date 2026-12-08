import { afterEach, describe, expect, it } from 'vitest';
import { buildPersonalContext } from '../src/memory/personalContext.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe('memoria personal entre contextos', () => {
  it('incluye MD, otros servidores, hechos y notas del autor sin filtrar terceros', async () => {
    env = createTestEnv();
    const now = Date.now();
    env.memory.ensureChannel('dm-1', undefined, undefined);
    env.memory.ensureChannel('chan-2', 'guild-2', 'general');
    env.memory.upsertGuild('guild-2', 'Casa de Matt');

    env.memory.recordMessage({
      id: 'dm-user',
      channelId: 'dm-1',
      userId: 'u-1',
      authorName: 'Alex',
      role: 'user',
      content: 'Mi perro se llama Toby',
      isDm: true,
      createdAt: now - 120_000,
    });
    env.memory.recordMessage({
      id: 'dm-bot',
      channelId: 'dm-1',
      userId: 'bot',
      authorName: 'Asistente',
      role: 'assistant',
      content: 'Toby suena a un compañero increíble',
      isDm: true,
      createdAt: now - 119_000,
    });
    env.memory.recordMessage({
      id: 'cross-user',
      channelId: 'chan-2',
      guildId: 'guild-2',
      userId: 'u-1',
      authorName: 'Alex',
      role: 'user',
      content: 'En este servidor jugamos Project Zomboid los viernes',
      createdAt: now - 60_000,
    });
    env.memory.recordMessage({
      id: 'third-party-secret',
      channelId: 'chan-2',
      guildId: 'guild-2',
      userId: 'u-2',
      authorName: 'Otra persona',
      role: 'user',
      content: 'Mi secreto privado no debe salir',
      createdAt: now - 30_000,
    });
    env.memory.ensureUser('u-1', 'alex', 'Alex');
    env.memory.setUserNotes('u-1', 'Prefiere que le digan Alex.');
    await env.memory.saveFacts(
      'u-1',
      [{ predicate: 'likes', object: 'Toby', confidence: 0.9, raw: '' }],
      { scope: 'user', subjectName: 'Alex' },
    );
    await env.memory.saveFacts(
      'u-1',
      [{ predicate: 'note', object: 'Su cumpleaños es el 14 de marzo.', confidence: 0.9, raw: '' }],
      { scope: 'user', subjectName: 'Alex' },
    );

    const context = buildPersonalContext(env.memory, 'u-1', {
      query: 'Toby',
      currentChannelId: 'voice-1',
      maxChars: 6_000,
    });

    expect(context).toContain('Toby');
    expect(context).toContain('Project Zomboid');
    expect(context).toContain('Casa de Matt');
    expect(context).toContain('cumpleaños');
    expect(context).toContain('Prefiere que le digan Alex');
    expect(context).not.toContain('secreto privado');

    const restricted = buildPersonalContext(env.memory, 'u-1', {
      query: 'Toby',
      currentChannelId: 'voice-1',
      allowedGuildIds: new Set(['guild-1']),
      maxChars: 6_000,
    });
    expect(restricted).toContain('Toby');
    expect(restricted).not.toContain('Project Zomboid');
    expect(restricted).not.toContain('Casa de Matt');
  });
});
