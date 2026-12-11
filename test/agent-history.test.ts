import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from 'discord.js';
import { AgentService } from '../src/agent/service.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { FakeBrain } from './helpers/fakeBrain.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

const GUILD_ID = '900000000000000001';
const OTHER_GUILD_ID = '900000000000000002';
const CHANNEL_ID = '900000000000000010';
const OTHER_CHANNEL_ID = '900000000000000011';
const FOREIGN_CHANNEL_ID = '900000000000000012';
const DM_CHANNEL_ID = '900000000000000013';
const BOT_ID = '900000000000000020';
const ALEX_ID = '900000000000000021';
const ANA_ID = '900000000000000022';
const SAM_ID = '900000000000000023';
const CURRENT_ID = '900000000000000030';
const DM_CURRENT_ID = '900000000000000031';

/** Id de mensaje de prueba: 18 dígitos, único por número. */
const mid = (n: number): string => `80000000000000${String(n).padStart(4, '0')}`;

const NOW = Date.now();
const minutesAgo = (value: number): number => NOW - value * 60_000;
const daysAgo = (value: number): number => NOW - value * 86_400_000;

function fakeChannel(id: string, guildId?: string) {
  return {
    id,
    name: id,
    type: 0,
    ...(guildId ? { guildId } : {}),
    isVoiceBased: () => false,
    send: async () => ({ id: `sent-${id}` }),
    messages: { fetch: async () => new Map<string, unknown>() },
  };
}

function build() {
  env = createTestEnv();
  const channels = new Map<string, unknown>([
    [CHANNEL_ID, fakeChannel(CHANNEL_ID, GUILD_ID)],
    [OTHER_CHANNEL_ID, fakeChannel(OTHER_CHANNEL_ID, GUILD_ID)],
    [FOREIGN_CHANNEL_ID, fakeChannel(FOREIGN_CHANNEL_ID, OTHER_GUILD_ID)],
    [DM_CHANNEL_ID, fakeChannel(DM_CHANNEL_ID)],
  ]);
  const guild = {
    id: GUILD_ID,
    name: 'Servidor de prueba',
    channels: {
      cache: new Map<string, unknown>([
        [CHANNEL_ID, channels.get(CHANNEL_ID)],
        [OTHER_CHANNEL_ID, channels.get(OTHER_CHANNEL_ID)],
      ]),
    },
    members: { cache: new Map<string, unknown>(), fetch: async () => new Map() },
  };
  const otherGuild = {
    id: OTHER_GUILD_ID,
    name: 'Otro servidor',
    channels: { cache: new Map<string, unknown>() },
    members: { cache: new Map<string, unknown>(), fetch: async () => new Map() },
  };
  const client = {
    user: { id: BOT_ID, username: 'kara' },
    guilds: {
      cache: new Map<string, unknown>([
        [GUILD_ID, guild],
        [OTHER_GUILD_ID, otherGuild],
      ]),
    },
    channels: { fetch: async (id: string) => channels.get(id) ?? null },
    users: { fetch: async (id: string) => ({ id, username: `user-${id}` }) },
  } as unknown as Client;

  env.settings.update({
    agent: {
      enabled: true,
      autonomy: true,
      maxSteps: 2,
      maxActionsPerHour: 20,
      maxMessagesPerRun: 1,
    },
  });

  const agent = new AgentService({
    client,
    brain: new FakeBrain('{"thought":"no aporta","actions":[]}'),
    memory: env.memory,
    social: env.social,
    settings: env.settings,
    cost: new CostService(env.memory, env.settings, new Metrics()),
    metrics: new Metrics(),
    logger,
  });

  return { agent };
}

function seed(input: {
  id: string;
  channelId?: string;
  guildId?: string;
  userId: string;
  authorName?: string;
  role?: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: number;
  isDm?: boolean;
  replyToId?: string;
}) {
  env.memory.recordMessage({
    id: input.id,
    channelId: input.channelId ?? CHANNEL_ID,
    ...(input.guildId ? { guildId: input.guildId } : {}),
    userId: input.userId,
    authorName: input.authorName ?? input.userId,
    role: input.role ?? 'user',
    content: input.content,
    createdAt: input.createdAt,
    ...(input.isDm ? { isDm: true } : {}),
    ...(input.replyToId ? { replyToId: input.replyToId } : {}),
  });
}

const event = {
  type: 'after_reply' as const,
  guildId: GUILD_ID,
  channelId: CHANNEL_ID,
  userId: ALEX_ID,
  messageId: CURRENT_ID,
};

function readValue(result: { kind: string; value?: Record<string, unknown> }): Record<string, unknown> {
  expect(result.kind).toBe('read');
  return (result as { kind: 'read'; value: Record<string, unknown> }).value;
}

describe('herramientas de historial', () => {
  it('search_history encuentra lo dicho y excluye el mensaje actual', async () => {
    const { agent } = build();
    seed({
      id: mid(1),
      userId: ALEX_ID,
      authorName: 'Alex',
      content: 'Dejé el informe en el drive',
      createdAt: daysAgo(1),
    });
    seed({
      id: mid(2),
      userId: BOT_ID,
      authorName: 'Kara',
      role: 'assistant',
      content: 'Ya vi el informe, gracias',
      createdAt: daysAgo(1),
    });
    seed({
      id: CURRENT_ID,
      userId: ALEX_ID,
      authorName: 'Alex',
      content: '¿Otra vez con el informe?',
      createdAt: minutesAgo(5),
    });

    const value = readValue(await agent.executeTool('search_history', { query: 'informe' }, event));
    const matches = value.matches as Array<Record<string, unknown>>;
    expect(value.total).toBeGreaterThan(0);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.every((match) => match.id !== CURRENT_ID)).toBe(true);
    expect(matches.map((match) => match.id)).toContain(mid(1));
    expect(matches[0]).toMatchObject({ authorId: expect.any(String), fromSelf: expect.any(Boolean) });
    expect(String(value.hint)).toBeTruthy();
  });

  it('search_history sin coincidencias avisa que no afirme que ya pasó', async () => {
    const { agent } = build();
    seed({
      id: CURRENT_ID,
      userId: ALEX_ID,
      content: 'Hablemos del ornitorrinco',
      createdAt: minutesAgo(1),
    });

    const value = readValue(
      await agent.executeTool('search_history', { query: 'ornitorrinco' }, event),
    );
    expect(value.total).toBe(0);
    expect(value.matches).toEqual([]);
    expect(String(value.hint)).toContain('No hay registro');
    expect(String(value.hint)).toContain('no afirmes');
  });

  it('search_history filtra por persona, por mensajes propios y por días', async () => {
    const { agent } = build();
    seed({ id: mid(3), userId: ALEX_ID, content: 'Mi informe está listo', createdAt: daysAgo(1) });
    seed({ id: mid(4), userId: ANA_ID, authorName: 'Ana', content: 'Su informe también', createdAt: daysAgo(1) });
    seed({ id: mid(5), userId: BOT_ID, role: 'assistant', content: 'Revisé el informe', createdAt: daysAgo(2) });
    seed({ id: mid(6), userId: SAM_ID, content: 'Estudié para el examen', createdAt: daysAgo(10) });

    const byUser = readValue(
      await agent.executeTool('search_history', { query: 'informe', userId: ANA_ID }, event),
    );
    const userMatches = byUser.matches as Array<Record<string, unknown>>;
    expect(userMatches.length).toBeGreaterThan(0);
    expect(userMatches.every((match) => match.authorId === ANA_ID)).toBe(true);

    const bySelf = readValue(
      await agent.executeTool('search_history', { query: 'informe', fromSelf: true }, event),
    );
    const selfMatches = bySelf.matches as Array<Record<string, unknown>>;
    expect(selfMatches.length).toBeGreaterThan(0);
    expect(selfMatches.every((match) => match.fromSelf === true)).toBe(true);

    const recentExamen = readValue(
      await agent.executeTool('search_history', { query: 'examen', days: 3 }, event),
    );
    expect(recentExamen.total).toBe(0);
    const oldExamen = readValue(
      await agent.executeTool('search_history', { query: 'examen', days: 30 }, event),
    );
    expect(oldExamen.total).toBe(1);
  });

  it('search_history marca correctamente sameDay y daysAgo', async () => {
    const { agent } = build();
    seed({ id: mid(7), userId: ALEX_ID, content: 'Pizza hoy', createdAt: minutesAgo(30) });
    seed({ id: mid(8), userId: ALEX_ID, content: 'Pizza hace días', createdAt: daysAgo(3) });

    const value = readValue(
      await agent.executeTool('search_history', { query: 'pizza', days: 30 }, event),
    );
    const matches = value.matches as Array<Record<string, unknown>>;
    const today = matches.find((match) => match.id === mid(7));
    const old = matches.find((match) => match.id === mid(8));
    expect(today).toMatchObject({ sameDay: true, daysAgo: 0 });
    expect(old).toMatchObject({ sameDay: false });
    expect(Number(old?.daysAgo)).toBeGreaterThanOrEqual(2);
  });

  it('count_mentions separa el total de las de hoy y excluye el mensaje actual', async () => {
    const { agent } = build();
    // El conteo de "hoy" usa el día local (UTC en tests). Un mensaje de hace una
    // hora cae en el día anterior si la suite corre pasada la medianoche UTC, así
    // que se ancla al inicio del día actual sin salirse de él.
    const startOfDayUtc = (() => {
      const now = new Date(NOW);
      return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    })();
    const todayTs = Math.min(NOW, Math.max(startOfDayUtc + 60_000, NOW - 60_000));
    seed({ id: mid(9), userId: ALEX_ID, content: 'Tengo el informe casi listo', createdAt: todayTs });
    seed({ id: mid(10), userId: ALEX_ID, content: 'El informe está en el drive', createdAt: daysAgo(2) });
    seed({ id: mid(11), userId: ANA_ID, authorName: 'Ana', content: 'Mi informe también', createdAt: minutesAgo(30) });
    seed({ id: CURRENT_ID, userId: ALEX_ID, content: '¿Otra vez con el informe?', createdAt: minutesAgo(1) });

    const value = readValue(
      await agent.executeTool(
        'count_mentions',
        { query: 'informe', userId: ALEX_ID, days: 7 },
        event,
      ),
    );
    expect(value.count).toBe(2);
    expect(value.today).toBe(1);
    expect(String(value.firstAt)).toBeTruthy();
    expect(String(value.lastAt)).toBeTruthy();
    const examples = value.examples as string[];
    expect(examples.length).toBeLessThanOrEqual(3);
    expect(examples.every((example) => example.length <= 160)).toBe(true);
  });

  it('count_mentions cuenta entre canales y MD del propio autor', async () => {
    const { agent } = build();
    seed({ id: mid(41), userId: ALEX_ID, content: 'Quiero hablar del examen', createdAt: daysAgo(1) });
    seed({
      id: mid(42),
      channelId: DM_CHANNEL_ID,
      userId: ALEX_ID,
      content: 'Otra vez el examen',
      createdAt: daysAgo(2),
      isDm: true,
    });
    seed({ id: CURRENT_ID, userId: ALEX_ID, content: 'examen?', createdAt: minutesAgo(1) });
    const value = readValue(
      await agent.executeTool('count_mentions', { query: 'examen', userId: ALEX_ID }, event),
    );
    expect(value.count).toBe(2);
  });

  it('last_interaction encuentra el último contacto en otro canal o MD', async () => {
    const { agent } = build();
    seed({
      id: mid(31),
      channelId: DM_CHANNEL_ID,
      userId: ALEX_ID,
      content: 'Te escribo por privado',
      createdAt: daysAgo(3),
      isDm: true,
    });
    seed({ id: CURRENT_ID, userId: ALEX_ID, content: '¿Me conoces?', createdAt: minutesAgo(1) });

    const value = readValue(
      await agent.executeTool('last_interaction', { userId: ALEX_ID }, event),
    );
    expect(value.where).toBe('dm');
    expect(String(value.lastTopic)).toContain('privado');
  });

  it('last_interaction devuelve la última charla con la persona y de qué', async () => {
    const { agent } = build();
    seed({ id: mid(12), userId: ALEX_ID, content: 'Hablemos del examen', createdAt: daysAgo(2) });
    seed({
      id: mid(13),
      userId: BOT_ID,
      role: 'assistant',
      content: 'Claro, mañana lo vemos',
      createdAt: daysAgo(1),
    });
    seed({ id: CURRENT_ID, userId: ALEX_ID, content: '¿Sigues ahí?', createdAt: minutesAgo(1) });

    const value = readValue(
      await agent.executeTool('last_interaction', { userId: ALEX_ID }, event),
    );
    expect(value.lastUserMessageAt).toBe(new Date(daysAgo(2)).toISOString());
    expect(value.lastBotReplyAt).toBe(new Date(daysAgo(1)).toISOString());
    expect(value.daysAgo).toBe(1);
    expect(String(value.lastTopic)).toContain('examen');
    expect(Number(value.messagesLast7Days)).toBeGreaterThanOrEqual(2);
  });

  it('my_recent_messages devuelve solo lo que dijo el bot', async () => {
    const { agent } = build();
    seed({
      id: mid(14),
      userId: BOT_ID,
      role: 'assistant',
      content: 'Primera idea',
      createdAt: daysAgo(1),
      replyToId: mid(12),
    });
    seed({
      id: mid(15),
      userId: BOT_ID,
      role: 'assistant',
      content: 'Segunda idea',
      createdAt: minutesAgo(20),
    });
    seed({ id: mid(16), userId: ALEX_ID, content: 'Mensaje de Alex', createdAt: minutesAgo(10) });

    const value = readValue(await agent.executeTool('my_recent_messages', { limit: 5 }, event));
    const messages = value.messages as Array<Record<string, unknown>>;
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ id: mid(14), text: 'Primera idea', replyToId: mid(12) });
    expect(messages[1]).toMatchObject({ id: mid(15), text: 'Segunda idea' });
  });

  it('aísla servidores y MD: ni un MD se cuela en un servidor ni al revés', async () => {
    const { agent } = build();
    seed({ id: mid(17), userId: ALEX_ID, content: 'Informe del canal actual', createdAt: daysAgo(1) });
    seed({
      id: mid(18),
      channelId: OTHER_CHANNEL_ID,
      userId: ALEX_ID,
      content: 'Informe de otro canal',
      createdAt: daysAgo(1),
    });
    seed({
      id: mid(19),
      channelId: FOREIGN_CHANNEL_ID,
      guildId: OTHER_GUILD_ID,
      userId: ALEX_ID,
      content: 'Informe de otro servidor',
      createdAt: daysAgo(1),
    });
    seed({
      id: mid(20),
      channelId: DM_CHANNEL_ID,
      userId: ALEX_ID,
      content: 'Informe privado por MD',
      createdAt: daysAgo(1),
      isDm: true,
    });
    seed({ id: CURRENT_ID, userId: ALEX_ID, content: 'Informe actual', createdAt: minutesAgo(1) });

    const fromGuild = readValue(
      await agent.executeTool('search_history', { query: 'informe' }, event),
    );
    const guildIds = (fromGuild.matches as Array<Record<string, unknown>>).map((match) => match.id);
    expect(guildIds).toContain(mid(17));
    expect(guildIds).toContain(mid(18));
    expect(guildIds).toContain(mid(19));
    expect(guildIds).toContain(mid(20));
    const privateMatch = (fromGuild.matches as Array<Record<string, unknown>>).find(
      (match) => match.id === mid(20),
    );
    expect(privateMatch?.where).toBe('dm');
    expect(String(fromGuild.hint)).toContain('no las cites');

    seed({ id: DM_CURRENT_ID, channelId: DM_CHANNEL_ID, userId: ALEX_ID, content: '¿Y el informe?', createdAt: minutesAgo(1), isDm: true });
    const dmEvent = {
      type: 'after_reply' as const,
      channelId: DM_CHANNEL_ID,
      userId: ALEX_ID,
      messageId: DM_CURRENT_ID,
    };
    const fromDm = readValue(
      await agent.executeTool('search_history', { query: 'informe' }, dmEvent),
    );
    const dmIds = (fromDm.matches as Array<Record<string, unknown>>).map((match) => match.id);
    expect(dmIds).toContain(mid(20));
    expect(dmIds).toContain(mid(17));
  });

  it('un usuario normal no busca en otro canal, pero un admin sí', async () => {
    const { agent } = build();
    seed({
      id: mid(21),
      channelId: OTHER_CHANNEL_ID,
      userId: ALEX_ID,
      content: 'Informe del otro canal',
      createdAt: daysAgo(1),
    });

    const denied = readValue(
      await agent.executeTool(
        'search_history',
        { query: 'informe', channelId: OTHER_CHANNEL_ID },
        event,
      ),
    );
    expect(denied.error).toBeTruthy();
    expect(denied.matches).toBeUndefined();

    env.settings.update({ access: { adminUsers: [ALEX_ID] } });
    const allowed = readValue(
      await agent.executeTool(
        'search_history',
        { query: 'informe', channelId: OTHER_CHANNEL_ID },
        event,
      ),
    );
    expect(allowed.total).toBe(1);
    expect((allowed.matches as Array<Record<string, unknown>>)[0]?.id).toBe(mid(21));

    // Ni el admin cruza a otro servidor.
    seed({
      id: mid(22),
      channelId: FOREIGN_CHANNEL_ID,
      guildId: OTHER_GUILD_ID,
      userId: ALEX_ID,
      content: 'Informe ajeno',
      createdAt: daysAgo(1),
    });
    const foreign = readValue(
      await agent.executeTool(
        'search_history',
        { query: 'informe', channelId: FOREIGN_CHANNEL_ID },
        event,
      ),
    );
    expect(foreign.error).toBe('canal no disponible');
  });

  it('la búsqueda entre ámbitos no enseña a un miembro los MD ni otros servidores de terceros', async () => {
    const { agent } = build();
    seed({ id: mid(40), userId: ANA_ID, content: 'Presupuesto del canal', createdAt: daysAgo(1) });
    seed({
      id: mid(41),
      channelId: DM_CHANNEL_ID,
      userId: ANA_ID,
      content: 'Presupuesto secreto por MD',
      createdAt: daysAgo(1),
      isDm: true,
    });
    seed({
      id: mid(42),
      channelId: FOREIGN_CHANNEL_ID,
      guildId: OTHER_GUILD_ID,
      userId: ANA_ID,
      content: 'Presupuesto en otro servidor',
      createdAt: daysAgo(1),
    });
    seed({
      id: mid(43),
      channelId: DM_CHANNEL_ID,
      userId: ALEX_ID,
      content: 'Mi presupuesto por MD',
      createdAt: daysAgo(1),
      isDm: true,
    });

    const member = readValue(
      await agent.executeTool('search_history', { query: 'presupuesto' }, event),
    );
    const memberIds = (member.matches as Array<Record<string, unknown>>).map((match) => match.id);
    expect(memberIds).toContain(mid(40));
    expect(memberIds).toContain(mid(43));
    expect(memberIds).not.toContain(mid(41));
    expect(memberIds).not.toContain(mid(42));

    env.settings.update({ access: { adminUsers: [ALEX_ID] } });
    const admin = readValue(
      await agent.executeTool('search_history', { query: 'presupuesto' }, event),
    );
    const adminIds = (admin.matches as Array<Record<string, unknown>>).map((match) => match.id);
    expect(adminIds).toEqual(expect.arrayContaining([mid(40), mid(41), mid(42), mid(43)]));
  });

  it('respeta el consentimiento y no revela nada si está desactivado', async () => {
    const { agent } = build();
    seed({ id: mid(23), userId: ALEX_ID, content: 'Informe confidencial', createdAt: daysAgo(1) });

    env.social.upsertProfile({ userId: ALEX_ID, guildId: GUILD_ID, memoryConsent: false });
    const value = readValue(
      await agent.executeTool('search_history', { query: 'informe' }, event),
    );
    expect(value).toMatchObject({ consent: false, total: 0, matches: [] });
  });

  it('rechaza argumentos inválidos sin caer a otro valor', async () => {
    const { agent } = build();

    const shortQuery = readValue(await agent.executeTool('search_history', { query: 'a' }, event));
    expect(String(shortQuery.error)).toContain('query inválido');

    const badUser = readValue(
      await agent.executeTool('search_history', { query: 'informe', userId: 'no-es-id' }, event),
    );
    expect(badUser.error).toBe('userId inválido');

    const badChannel = readValue(
      await agent.executeTool(
        'search_history',
        { query: 'informe', channelId: 'no-es-id' },
        event,
      ),
    );
    expect(badChannel.error).toBe('channelId inválido');

    const badCount = readValue(
      await agent.executeTool('count_mentions', { query: 'informe', userId: 'x' }, event),
    );
    expect(badCount.error).toBe('userId inválido');

    const badLast = readValue(
      await agent.executeTool('last_interaction', { userId: 'x' }, event),
    );
    expect(badLast.error).toBe('userId inválido');
  });

  it('un canal apagado no aparece en la búsqueda entre servidores ni con channelId', async () => {
    const { agent } = build();
    seed({ id: mid(21), userId: ALEX_ID, content: 'Informe en canal apagado', createdAt: daysAgo(1) });
    env.memory.setChannelPolicy(CHANNEL_ID, 'off');
    const value = readValue(
      await agent.executeTool('search_history', { query: 'informe' }, event),
    );
    const ids = (value.matches as Array<Record<string, unknown>>).map((match) => match.id);
    expect(ids).not.toContain(mid(21));
    const explicit = readValue(
      await agent.executeTool('search_history', { query: 'informe', channelId: CHANNEL_ID }, event),
    );
    expect(explicit.error).toBe('canal no disponible');
  });

  it('las cuatro herramientas están disponibles al redactar una respuesta', () => {
    const { agent } = build();
    const names = agent.replyTools().map((tool) => tool.function.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'search_history',
        'count_mentions',
        'last_interaction',
        'my_recent_messages',
      ]),
    );
  });
});
