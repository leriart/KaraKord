import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from 'discord.js';
import { detectSelfServiceRequest, handleSelfService } from '../src/handlers/selfService.js';
import type { HandlerDeps } from '../src/handlers/messageCreate.js';
import { extractFacts } from '../src/memory/facts.js';
import { logger } from '../src/logger.js';
import { Metrics } from '../src/observability/metrics.js';
import { createFakeMessage } from './helpers/fakeDiscord.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv | undefined;

afterEach(() => {
  env?.cleanup();
  env = undefined;
});

function buildDeps(): { env: TestEnv; deps: HandlerDeps } {
  const testEnv = createTestEnv();
  env = testEnv;
  const deps: HandlerDeps = {
    client: createFakeMessage().client as unknown as Client,
    brain: {} as never,
    memory: testEnv.memory,
    social: testEnv.social,
    settings: testEnv.settings,
    cost: { budgetExceeded: () => false } as never,
    metrics: new Metrics(),
    responder: {} as never,
    logger,
    config: testEnv.config,
  };
  return { env: testEnv, deps };
}

describe('detectSelfServiceRequest', () => {
  it('detecta show en español e inglés', () => {
    for (const text of [
      '¿Qué sabes de mí?',
      'qué recuerdas de mí',
      'qué tienes guardado de mí',
      'What do you know about me?',
    ]) {
      expect(detectSelfServiceRequest(text), text).toBe('show');
    }
  });

  it('detecta export', () => {
    for (const text of [
      'exporta mis datos',
      'dame mis datos',
      'descarga mis datos',
      'export my data',
    ]) {
      expect(detectSelfServiceRequest(text), text).toBe('export');
    }
  });

  it('detecta forget', () => {
    for (const text of [
      'olvídame',
      'olvida todo de mí',
      'borra todo lo que sabes de mí',
      'borra mis datos',
      'forget me',
    ]) {
      expect(detectSelfServiceRequest(text), text).toBe('forget');
    }
  });

  it('detecta optout', () => {
    for (const text of [
      'no me escribas por privado',
      'no me mandes MD',
      'no me hables por iniciativa',
      'deja de escribirme',
    ]) {
      expect(detectSelfServiceRequest(text), text).toBe('optout');
    }
  });

  it('detecta optin', () => {
    for (const text of [
      'puedes escribirme por privado',
      'sí puedes mandarme MD',
      'puedes recordarme',
    ]) {
      expect(detectSelfServiceRequest(text), text).toBe('optin');
    }
  });

  it('no se dispara con frases normales', () => {
    for (const text of [
      'no sé qué sabes de eso',
      'olvida lo que dije del plan',
      '¿qué sabes de Ana?',
      'hola, ¿cómo estás?',
      'no me gusta el plan',
      '¿puedes escribirme un poema?',
      'puedes recordarme mañana a las 9 la cita',
      'no me escribas tanto texto',
    ]) {
      expect(detectSelfServiceRequest(text), text).toBeNull();
    }
  });
});

describe('handleSelfService', () => {
  it('show en canal público no revela el contenido de los hechos', async () => {
    const { env: testEnv, deps } = buildDeps();
    testEnv.memory.ensureChannel('channel-1', 'guild-1', 'general');
    await testEnv.memory.saveFacts('user-1', extractFacts('me gustan los gatos'), {
      scope: 'guild',
      channelId: 'channel-1',
      subjectName: 'Alex',
    });
    const fake = createFakeMessage({
      id: 'm-show-public',
      content: '¿qué sabes de mí?',
      authorId: 'user-1',
      authorName: 'Alex',
    });
    await handleSelfService(fake.message, deps, testEnv.settings.get(), 'show');
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.content).not.toMatch(/gatos/i);
    expect(fake.sent[0]?.content).toMatch(/hecho/i);
  });

  it('forget borra los hechos del usuario', async () => {
    const { env: testEnv, deps } = buildDeps();
    testEnv.memory.ensureChannel('channel-1', 'guild-1', 'general');
    await testEnv.memory.saveFacts('user-1', extractFacts('me gustan los gatos'), {
      scope: 'guild',
      channelId: 'channel-1',
      subjectName: 'Alex',
    });
    expect(testEnv.memory.listFacts({ userId: 'user-1' })).not.toHaveLength(0);

    const fake = createFakeMessage({
      id: 'm-forget',
      content: 'olvídame',
      authorId: 'user-1',
      authorName: 'Alex',
    });
    await handleSelfService(fake.message, deps, testEnv.settings.get(), 'forget');
    expect(testEnv.memory.listFacts({ userId: 'user-1' })).toHaveLength(0);
    expect(fake.sent[0]?.content).toMatch(/borré/i);
  });

  it('olvidar en un servidor borra todo ese servidor y no toca los demás', async () => {
    const { env: testEnv, deps } = buildDeps();
    testEnv.memory.ensureChannel('c1', 'guild-1', 'general');
    testEnv.memory.ensureChannel('c1b', 'guild-1', 'otros');
    testEnv.memory.ensureChannel('c2', 'guild-2', 'general');
    testEnv.memory.recordMessage({
      id: 'm-c1',
      channelId: 'c1',
      guildId: 'guild-1',
      userId: 'user-1',
      role: 'user',
      content: 'me gustan los gatos',
    });
    for (let index = 0; index < 250; index += 1) {
      testEnv.memory.recordMessage({
        id: `m-c1b-${index}`,
        channelId: 'c1b',
        guildId: 'guild-1',
        userId: 'user-1',
        role: 'user',
        content: `mensaje ${index}`,
      });
    }
    testEnv.memory.recordMessage({
      id: 'm-c2',
      channelId: 'c2',
      guildId: 'guild-2',
      userId: 'user-1',
      role: 'user',
      content: 'me gusta el anime',
    });
    await testEnv.memory.saveFacts('user-1', extractFacts('me gustan los gatos'), {
      scope: 'guild',
      channelId: 'c1',
      subjectName: 'Alex',
    });
    await testEnv.memory.saveFacts('user-1', extractFacts('me gusta el anime'), {
      scope: 'guild',
      channelId: 'c2',
      subjectName: 'Alex',
    });
    await testEnv.memory.saveFacts('user-1', extractFacts('me llamo Alex'), {
      scope: 'user',
      messageId: 'm-c1',
      subjectName: 'Alex',
    });
    await testEnv.memory.saveFacts('user-1', extractFacts('vivo en Madrid'), {
      scope: 'dm',
      channelId: 'dm-1',
      subjectName: 'Alex',
    });
    testEnv.memory.saveEpisode({
      channelId: 'c1',
      guildId: 'guild-1',
      day: '2026-12-01',
      summary: 'Se habló de Alex y de gatos.',
      topics: ['gatos'],
      messageCount: 10,
    });
    testEnv.memory.saveEpisode({
      channelId: 'c2',
      guildId: 'guild-2',
      day: '2026-12-01',
      summary: 'Se habló de anime.',
      topics: ['anime'],
      messageCount: 10,
    });
    testEnv.social.upsertProfile({ userId: 'user-1', guildId: 'guild-1' });
    testEnv.social.upsertProfile({ userId: 'user-1', guildId: 'guild-2' });

    const fake = createFakeMessage({
      id: 'm-forget-guild',
      content: 'olvídame',
      authorId: 'user-1',
      authorName: 'Alex',
      channelId: 'c1',
      guildId: 'guild-1',
    });
    await handleSelfService(fake.message, deps, testEnv.settings.get(), 'forget');

    expect(testEnv.memory.recentMessages('c1')).toHaveLength(0);
    expect(testEnv.memory.recentMessages('c1b')).toHaveLength(0);
    expect(testEnv.memory.recentMessages('c2')).toHaveLength(1);
    expect(testEnv.memory.listFacts({ guildId: 'guild-1' })).toHaveLength(0);
    expect(testEnv.memory.listFacts({ guildId: 'guild-2' })).toHaveLength(1);
    expect(testEnv.memory.listFacts({ userId: 'user-1' }).map((fact) => fact.scope).sort()).toEqual([
      'dm',
      'guild',
    ]);
    expect(testEnv.memory.listEpisodes({ channelId: 'c1' })).toHaveLength(0);
    expect(testEnv.memory.listEpisodes({ channelId: 'c2' })).toHaveLength(1);
    expect(testEnv.social.getProfile('user-1', 'guild-1')?.memoryConsent).toBe(false);
    expect(testEnv.social.getProfile('user-1', 'guild-2')?.memoryConsent).toBe(true);
    expect(fake.sent[0]?.content).toMatch(/en este servidor/i);
  });

  it('olvidar por MD borra todo, también lo de los servidores', async () => {
    const { env: testEnv, deps } = buildDeps();
    testEnv.memory.ensureChannel('c1', 'guild-1', 'general');
    testEnv.memory.recordMessage({
      id: 'm-guild',
      channelId: 'c1',
      guildId: 'guild-1',
      userId: 'user-1',
      role: 'user',
      content: 'me gustan los gatos',
    });
    testEnv.memory.recordMessage({
      id: 'm-dm',
      channelId: 'dm-1',
      userId: 'user-1',
      role: 'user',
      content: 'me gusta el anime',
      isDm: true,
    });
    await testEnv.memory.saveFacts('user-1', extractFacts('me gustan los gatos'), {
      scope: 'guild',
      channelId: 'c1',
      subjectName: 'Alex',
    });
    await testEnv.memory.saveFacts('user-1', extractFacts('me gusta el anime'), {
      scope: 'dm',
      channelId: 'dm-1',
      subjectName: 'Alex',
    });
    testEnv.memory.saveEpisode({
      channelId: 'c1',
      guildId: 'guild-1',
      day: '2026-12-01',
      summary: 'Se habló de gatos.',
      topics: ['gatos'],
      messageCount: 10,
    });

    const fake = createFakeMessage({
      id: 'm-forget-dm',
      content: 'olvídame',
      authorId: 'user-1',
      authorName: 'Alex',
      channelId: 'dm-1',
      isDM: true,
    });
    await handleSelfService(fake.message, deps, testEnv.settings.get(), 'forget');

    expect(testEnv.memory.recentMessages('c1')).toHaveLength(0);
    expect(testEnv.memory.recentMessages('dm-1')).toHaveLength(0);
    expect(testEnv.memory.listFacts({ userId: 'user-1' })).toHaveLength(0);
    expect(testEnv.memory.listEpisodes({ channelId: 'c1' })).toHaveLength(0);
    expect(fake.sent[0]?.content).toMatch(/todos los servidores/i);
  });

  it('optout deja el consentimiento de DM desactivado', async () => {
    const { env: testEnv, deps } = buildDeps();
    testEnv.social.upsertProfile({
      userId: 'user-1',
      guildId: 'guild-1',
      dmConsent: true,
      proactiveConsent: true,
    });
    const fake = createFakeMessage({
      id: 'm-optout',
      content: 'no me escribas por privado',
      authorId: 'user-1',
      authorName: 'Alex',
    });
    await handleSelfService(fake.message, deps, testEnv.settings.get(), 'optout');
    const profile = testEnv.social.getProfile('user-1', 'guild-1');
    expect(profile?.dmConsent).toBe(false);
    expect(
      testEnv.memory.listAudit(10).some((entry) => entry.action === 'privacy.optout'),
    ).toBe(true);
  });
});
