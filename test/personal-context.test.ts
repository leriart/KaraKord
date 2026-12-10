import { afterEach, describe, expect, it } from 'vitest';
import { buildPersonalContext } from '../src/memory/personalContext.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

function seedContext(): TestEnv {
  const testEnv = createTestEnv();
  env = testEnv;
  const now = Date.now();
  testEnv.memory.ensureChannel('dm-1', undefined, undefined);
  testEnv.memory.ensureChannel('chan-1', 'guild-1', 'general');
  testEnv.memory.ensureChannel('chan-2', 'guild-2', 'general');
  testEnv.memory.upsertGuild('guild-2', 'Casa de Alex');

  testEnv.memory.recordMessage({
    id: 'dm-user',
    channelId: 'dm-1',
    userId: 'u-1',
    authorName: 'Alex',
    role: 'user',
    content: 'Mi perro se llama Toby',
    isDm: true,
    createdAt: now - 120_000,
  });
  testEnv.memory.recordMessage({
    id: 'dm-bot',
    channelId: 'dm-1',
    userId: 'bot',
    authorName: 'Asistente',
    role: 'assistant',
    content: 'Toby suena a un compañero increíble',
    isDm: true,
    createdAt: now - 119_000,
  });
  testEnv.memory.recordMessage({
    id: 'cross-user',
    channelId: 'chan-2',
    guildId: 'guild-2',
    userId: 'u-1',
    authorName: 'Alex',
    role: 'user',
    content: 'En este servidor jugamos Project Zomboid los viernes',
    createdAt: now - 60_000,
  });
  testEnv.memory.recordMessage({
    id: 'same-guild-other-channel',
    channelId: 'chan-3',
    guildId: 'guild-1',
    userId: 'u-1',
    authorName: 'Alex',
    role: 'user',
    content: 'En otro canal del mismo servidor hablamos de Terraria',
    createdAt: now - 50_000,
  });
  testEnv.memory.ensureChannel('chan-3', 'guild-1', 'offtopic');
  testEnv.memory.recordMessage({
    id: 'third-party-secret',
    channelId: 'chan-2',
    guildId: 'guild-2',
    userId: 'u-2',
    authorName: 'Otra persona',
    role: 'user',
    content: 'Mi secreto privado no debe salir',
    createdAt: now - 30_000,
  });
  testEnv.memory.ensureUser('u-1', 'alex', 'Alex');
  testEnv.memory.setUserNotes('u-1', 'Prefiere que le digan Alex.');
  return testEnv;
}

describe('memoria personal entre contextos', () => {
  it('con las superficies autorizadas incluye MD, otros servidores, hechos y notas', async () => {
    const testEnv = seedContext();
    await testEnv.memory.saveFacts(
      'u-1',
      [
        { predicate: 'likes', object: 'Toby', confidence: 0.9, raw: '' },
        { predicate: 'note', object: 'Su cumpleaños es el 14 de marzo.', confidence: 0.9, raw: '' },
      ],
      { scope: 'user', subjectName: 'Alex' },
    );

    const context = buildPersonalContext(testEnv.memory, 'u-1', {
      query: 'Toby',
      currentChannelId: 'dm-1',
      maxChars: 6_000,
      includeDms: true,
      includeOtherGuilds: true,
    });

    expect(context).toContain('Toby');
    expect(context).toContain('Project Zomboid');
    expect(context).toContain('Casa de Alex');
    expect(context).toContain('cumpleaños');
    expect(context).toContain('Prefiere que le digan Alex');
    expect(context).not.toContain('secreto privado');
  });

  it('por defecto no filtra MD ni otros servidores al prompt de un canal público', async () => {
    const testEnv = seedContext();
    await testEnv.memory.saveFacts(
      'u-1',
      [{ predicate: 'likes', object: 'Toby', confidence: 0.9, raw: '' }],
      { scope: 'user', subjectName: 'Alex' },
    );

    const context = buildPersonalContext(testEnv.memory, 'u-1', {
      query: 'Toby',
      currentChannelId: 'chan-1',
      maxChars: 6_000,
      botName: 'Asistente',
    });

    // Sigue habiendo memoria útil del propio autor...
    expect(context).toContain('Toby');
    expect(context).toContain('Prefiere que le digan Alex');
    // ...pero lo de MD y otros servidores no se mezcla en un guild.
    expect(context).not.toContain('Mi perro se llama Toby');
    expect(context).not.toContain('Project Zomboid');
    expect(context).not.toContain('Casa de Alex');
    // Sin lista de canales visibles, el default seguro tampoco cita otros
    // canales del mismo servidor.
    expect(context).not.toContain('Terraria');
    expect(context).not.toContain('Otros canales y servidores');
  });

  it('en servidor solo incluye contenido de los canales declarados visibles', async () => {
    const testEnv = seedContext();
    await testEnv.memory.saveFacts(
      'u-1',
      [
        { predicate: 'likes', object: 'Terraria', confidence: 0.9, raw: '' },
      ],
      {
        scope: 'guild',
        channelId: 'chan-3',
        subjectName: 'Alex',
      },
    );
    testEnv.memory.ensureChannel('chan-4', 'guild-1', 'staff');
    await testEnv.memory.saveFacts(
      'u-1',
      [{ predicate: 'likes', object: 'El canal de staff', confidence: 0.9, raw: '' }],
      {
        scope: 'guild',
        channelId: 'chan-4',
        subjectName: 'Alex',
      },
    );

    const context = buildPersonalContext(testEnv.memory, 'u-1', {
      query: 'Terraria',
      currentChannelId: 'chan-1',
      maxChars: 6_000,
      visibleChannelIds: ['chan-3'],
    });

    // El canal declarado visible sí entra (mensaje y hecho)…
    expect(context).toContain('Terraria');
    expect(context).toContain('En otro canal del mismo servidor hablamos de Terraria');
    // …y el que no está en el conjunto queda fuera.
    expect(context).not.toContain('El canal de staff');
    expect(context).not.toContain('Project Zomboid');
  });

  it('en MD mantiene el comportamiento sin filtro por canal', async () => {
    const testEnv = seedContext();
    const context = buildPersonalContext(testEnv.memory, 'u-1', {
      query: 'Terraria',
      currentChannelId: 'dm-1',
      maxChars: 6_000,
      includeDms: true,
      includeOtherGuilds: true,
    });
    expect(context).toContain('Project Zomboid');
    expect(context).toContain('En otro canal del mismo servidor hablamos de Terraria');
  });

  it('respeta los guilds permitidos en hechos y mensajes', async () => {
    const testEnv = seedContext();
    const restricted = buildPersonalContext(testEnv.memory, 'u-1', {
      query: 'Toby',
      currentChannelId: 'chan-3',
      allowedGuildIds: new Set(['guild-1']),
      includeOtherGuilds: true,
      maxChars: 6_000,
    });
    expect(restricted).not.toContain('Project Zomboid');
    expect(restricted).not.toContain('Casa de Alex');
  });
});
