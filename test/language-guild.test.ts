import { describe, expect, it, afterEach } from 'vitest';
import { channelLanguage, detectLanguage, ttsVoiceForText } from '../src/util/language.js';
import { buildGuildContext, clearGuildContextCache } from '../src/memory/guildContext.js';
import { buildAuthorContext } from '../src/memory/authorContext.js';
import { analyzeStyle, formatStyle } from '../src/util/style.js';
import { detectConversationMood } from '../src/util/mood.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
  clearGuildContextCache();
});

describe('idioma', () => {
  it('detecta ingles', () => {
    expect(detectLanguage('Hey, what are you doing today? I think this is great')).toBe('en');
  });

  it('detecta espanol', () => {
    expect(detectLanguage('Oye, ¿qué estás haciendo hoy? Creo que está muy bien')).toBe('es');
  });

  it('elige voz española aunque el canal dominante sea inglés', () => {
    const text = 'Va, Alex. Descansa, que ya fue un día largo. Acá quedo si luego me buscas.';
    expect(detectLanguage(text, 'en')).toBe('es');
    expect(ttsVoiceForText(text, 'en', 'edge')).toBeUndefined();
    expect(ttsVoiceForText('Hey, thanks for everything today', 'es', 'edge')).toBe(
      'en-US-AriaNeural',
    );
  });

  it('usa el historial del canal cuando el mensaje actual es corto', () => {
    const history = [
      { content: 'Hey what are you doing today? I think this is great', role: 'user' },
      { content: 'I am just hanging out with the guys', role: 'user' },
      { content: 'That sounds good, thanks', role: 'user' },
    ];
    expect(channelLanguage(history, 'ok')).toBe('en');
  });
});

describe('persona y contexto por servidor', () => {
  it('guarda y lee overrides por guild', () => {
    env = createTestEnv();
    env.memory.setGuildPersona('guild-1', { name: 'Nyx', tone: 'seco y directo', language: 'en' });
    expect(env.memory.getGuildPersona('guild-1')).toMatchObject({
      name: 'Nyx',
      tone: 'seco y directo',
      language: 'en',
    });
    env.memory.setGuildPersona('guild-1', { nickname: 'Nyxie' });
    expect(env.memory.getGuildPersona('guild-1')).toMatchObject({ name: 'Nyx', nickname: 'Nyxie' });
  });

  it('busca mensajes guardados dentro del servidor', () => {
    env = createTestEnv();
    env.memory.recordMessage({
      id: 'm-1',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: 'u-1',
      authorName: 'Alex',
      role: 'user',
      content: 'el servidor tiene una zona de memes muy buena',
    });
    env.memory.recordMessage({
      id: 'm-2',
      channelId: 'channel-2',
      guildId: 'guild-2',
      userId: 'u-2',
      authorName: 'Otro',
      role: 'user',
      content: 'zona de memes de otro servidor',
    });
    const hits = env.memory.searchMessages('memes', { guildId: 'guild-1' });
    expect(hits.map((hit) => hit.id)).toEqual(['m-1']);
  });

  it('da continuidad del autor en otros canales del servidor', () => {
    env = createTestEnv();
    const now = Date.now();
    env.memory.ensureChannel('channel-2', 'guild-1', 'general');
    env.memory.recordMessage({
      id: 'm-author-context',
      channelId: 'channel-2',
      guildId: 'guild-1',
      userId: 'u-1',
      authorName: 'Alex',
      role: 'user',
      content: 'hablamos de la boda',
      createdAt: now - 3_600_000,
    });
    env.memory.saveEpisode({
      channelId: 'channel-2',
      guildId: 'guild-1',
      day: '2026-12-04',
      summary: 'Alex conto planes para la boda de su hermana.',
      topics: ['boda', 'familia'],
      messageCount: 10,
      createdAt: now - 3_600_000,
    });
    const context = buildAuthorContext(env.memory, 'u-1', 'guild-1', 'channel-1', {
      now,
      visibleChannelIds: ['channel-1', 'channel-2'],
    });
    expect(context).toContain('#general');
    expect(context).toContain('boda');
    // Sin conjunto explícito el valor por defecto es el seguro: no se cita
    // ningún otro canal, ni siquiera uno que parezca público.
    const hidden = buildAuthorContext(env.memory, 'u-1', 'guild-1', 'channel-1', { now });
    expect(hidden).toBeUndefined();
  });

  it('guarda hechos globales de una persona entre servidores', async () => {
    env = createTestEnv();
    await env.memory.saveFacts(
      'u-1',
      [{ predicate: 'name', object: 'Alex', confidence: 0.9, raw: '' }],
      { scope: 'user', subjectName: 'Alex' },
    );
    const facts = env.memory.listGlobalFacts('u-1');
    expect(facts.map((fact) => fact.object)).toContain('Alex');
  });

  it('recupera notas heredadas de Kara por relevancia', async () => {
    env = createTestEnv();
    await env.memory.saveFacts(
      'kara',
      [
        {
          predicate: 'note',
          object: 'Kara hizo amistad con Matt en el servidor de VRChat.',
          confidence: 0.9,
          raw: '',
        },
      ],
      { scope: 'user', source: 'kara-import', subjectName: 'Kara' },
    );
    const notes = env.memory.searchLegacyNotes('Matt', 3);
    expect(notes[0]?.text).toContain('Matt');
  });

  it('persiste y decae el estado de animo', () => {
    env = createTestEnv();
    const tense = env.memory.nudgeMood('guild-1', 'tense', 1_000);
    expect(tense.irritation).toBeGreaterThan(0.1);
    const later = env.memory.getMood('guild-1', 1_000 + 60_000);
    expect(later.irritation).toBeGreaterThan(0.1);
    expect(later.irritation).toBeLessThanOrEqual(tense.irritation);
  });

  it('detecta el clima de la conversacion', () => {
    expect(detectConversationMood(['jajaja', 'xd que bueno'])).toBe('playful');
    expect(detectConversationMood(['gracias', 'te quiero mucho'])).toBe('warm');
    expect(detectConversationMood(['eres un idiota', 'callate'])).toBe('tense');
    expect(detectConversationMood(['necesito ayuda con un problema importante'])).toBe('serious');
    expect(detectConversationMood([])).toBe('neutral');
  });

  it('resume el estilo de escritura del autor', () => {
    const style = analyzeStyle([
      'jaja q onda',
      'si sale xd',
      'va, nos vemos',
      'no manches',
    ]);
    expect(style).not.toBeNull();
    const text = formatStyle(style);
    expect(text).toContain('mensajes');
    expect(text).toMatch(/informal|minúsculas|emojis|preguntas|exclamaciones/);
  });

  it('incluye temas de todo el servidor sin resúmenes privados', () => {
    env = createTestEnv();
    env.memory.saveEpisode({
      channelId: 'channel-1',
      guildId: 'guild-1',
      day: '2026-12-04',
      summary: 'Hablamos de gatos.',
      topics: ['gatos'],
      messageCount: 5,
    });
    env.memory.saveEpisode({
      channelId: 'channel-2',
      guildId: 'guild-1',
      day: '2026-12-04',
      summary: 'Hablamos de musica.',
      topics: ['musica'],
      messageCount: 8,
    });
    const guild = {
      id: 'guild-1',
      name: 'Casa',
      memberCount: 10,
      channels: {
        cache: new Map([
          ['channel-1', { id: 'channel-1', isTextBased: () => true, permissionsFor: () => ({ has: () => true }) }],
          ['channel-2', { id: 'channel-2', isTextBased: () => true, permissionsFor: () => ({ has: () => true }) }],
        ]),
      },
      roles: { cache: new Map(), everyone: {} },
    };
    const text = buildGuildContext(guild as never, { memory: env.memory, channelId: 'channel-1' });
    expect(text).toContain('Temas recientes en todo el servidor');
    expect(text).toContain('musica');
  });

  it('construye un dossier con canales y resumenes', () => {
    env = createTestEnv();
    env.memory.saveEpisode({
      channelId: 'channel-1',
      guildId: 'guild-1',
      day: '2026-12-04',
      summary: 'Hablamos de gatos y de musica.',
      topics: ['gatos', 'musica'],
      messageCount: 20,
    });
    const guild = {
      id: 'guild-1',
      name: 'Casa de Pruebas',
      memberCount: 42,
      description: 'Un servidor tranquilo',
      channels: {
        cache: new Map([
          ['c1', { type: 0, name: 'general', topic: 'charla diaria' }],
          ['c2', { type: 2, name: 'voz' }],
        ]),
      },
      roles: { cache: new Map([['r1', { name: 'Admin' }]]) },
    };
    const text = buildGuildContext(guild as never, { memory: env.memory });
    expect(text).toContain('Casa de Pruebas');
    expect(text).toContain('#general');
    expect(text).toContain('gatos');
    expect(text).not.toContain('voz');
  });
});
