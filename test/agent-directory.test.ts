import { afterEach, describe, expect, it } from 'vitest';
import { AgentService } from '../src/agent/service.js';
import type { ImageGenerationService } from '../src/actions/imageGeneration.js';
import { deliveryConfirmation } from '../src/agent/directoryTools.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';

const OWNER = '111111111111111111';
const MEMBER = '333333333333333333';
const GUILD_A = '555555555555555551';
const GUILD_B = '555555555555555552';
const FANARTS = '666666666666666661';
const GENERAL = '666666666666666662';
const SECRET = '666666666666666663';
const DM = '777777777777777771';

let env: TestEnv;
afterEach(() => env?.cleanup());

function build() {
  env = createTestEnv();
  const sent: Array<{ channelId: string; content: string; files?: unknown[] }> = [];
  const channel = (id: string, name: string, guildId?: string, guildName?: string) => ({
    id,
    name,
    type: 0,
    ...(guildId ? { guildId, guild: { name: guildName } } : {}),
    isTextBased: () => true,
    send: async (payload: { content: string; files?: unknown[] }) => {
      sent.push({ channelId: id, content: payload.content, ...(payload.files ? { files: payload.files } : {}) });
      return { id: `sent-${sent.length}` };
    },
    messages: { fetch: async () => null },
  });
  const channels = new Map<string, ReturnType<typeof channel>>([
    [FANARTS, channel(FANARTS, 'fan-arts', GUILD_A, 'Comunidad A')],
    [GENERAL, channel(GENERAL, 'general', GUILD_A, 'Comunidad A')],
    [SECRET, channel(SECRET, 'privado', GUILD_B, 'Comunidad B')],
    [DM, channel(DM, 'dm')],
  ]);
  const guild = (id: string, name: string, ids: string[]) => ({
    id,
    name,
    memberCount: 10,
    members: { cache: new Map() },
    channels: { cache: new Map(ids.map((channelId) => [channelId, channels.get(channelId)])) },
  });
  const client = {
    user: { id: '999999999999999999', username: 'bot' },
    guilds: {
      cache: new Map([
        [GUILD_A, guild(GUILD_A, 'Comunidad A', [FANARTS, GENERAL])],
        [GUILD_B, guild(GUILD_B, 'Comunidad B', [SECRET])],
      ]),
    },
    channels: { cache: channels, fetch: async (id: string) => channels.get(id) ?? null },
    users: { fetch: async () => null },
  };
  const image = {
    findImage: async () => ({ id: 'image-1', path: '/tmp/x.png', prompt: 'un dibujo' }),
    claimDelivery: async () => true,
    releaseDelivery: () => undefined,
    markDelivered: async () => undefined,
    isDelivered: async () => false,
  } as unknown as ImageGenerationService;
  const agent = new AgentService({
    client: client as never,
    brain: new FakeBrain('{"thought":"nada","actions":[]}'),
    memory: env.memory,
    social: env.social,
    settings: env.settings,
    cost: new CostService(env.memory, env.settings, new Metrics()),
    metrics: new Metrics(),
    logger,
    image,
  });
  env.settings.update(
    {
      access: { ownerUsers: [OWNER], guildPolicy: 'whitelist', guildWhitelist: [GUILD_A] },
      humanity: { actions: { imageGeneration: true } },
    },
    'test',
  );
  return { agent, sent };
}

const fromDm = (userId: string) => ({
  type: 'after_reply' as const,
  channelId: DM,
  userId,
  messageId: '888888888888888881',
});

async function read(agent: AgentService, tool: string, args: Record<string, unknown>, event: ReturnType<typeof fromDm> & { guildId?: string }) {
  const result = await agent.executeTool(tool, args, event);
  return (result.kind === 'read' ? result.value : {}) as Record<string, any>;
}

describe('directorio de servidores y canales', () => {
  it('el owner ve por MD los servidores permitidos y sus canales, no los excluidos', async () => {
    const { agent } = build();
    const servers = await read(agent, 'list_servers', {}, fromDm(OWNER));
    expect(servers.servers.map((server: { id: string }) => server.id)).toEqual([GUILD_A]);

    const channels = await read(agent, 'list_channels', { guildId: GUILD_A, query: 'fan' }, fromDm(OWNER));
    expect(channels.channels).toEqual([{ id: FANARTS, name: 'fan-arts', category: null }]);

    const blocked = await read(agent, 'list_channels', { guildId: GUILD_B }, fromDm(OWNER));
    expect(blocked.error).toBe('servidor no disponible');
  });

  it('una persona normal no ve otros servidores ni sus canales', async () => {
    const { agent } = build();
    expect((await read(agent, 'list_servers', {}, fromDm(MEMBER))).servers).toEqual([]);
    expect((await read(agent, 'list_channels', { guildId: GUILD_A }, fromDm(MEMBER))).error).toMatch(
      /solo puedes ver/,
    );
    const inGuild = { ...fromDm(MEMBER), channelId: GENERAL, guildId: GUILD_A };
    expect((await read(agent, 'list_channels', {}, inGuild)).channels).toHaveLength(2);
    expect((await read(agent, 'list_channels', { guildId: 'abc' }, inGuild)).error).toBe('guildId inválido');
  });
});

describe('confirmación de entregas en otro sitio', () => {
  it('al mandar un dibujo desde un MD a un canal lo confirma en el MD y lo recuerda', async () => {
    const { agent, sent } = build();
    const result = await agent.executeTool(
      'send_image',
      { imageId: 'image-1', channelId: FANARTS, caption: 'Para la galería' },
      fromDm(OWNER),
    );
    expect(result.kind).toBe('write');
    expect(sent.map((entry) => entry.channelId)).toEqual([FANARTS, DM]);
    expect(sent[1]?.content).toContain('ya mandé el dibujo en #fan-arts de Comunidad A');
    expect(sent[1]?.content).toContain(`https://discord.com/channels/${GUILD_A}/${FANARTS}/sent-1`);
    const history = env.memory.recentMessages(DM, 5);
    expect(history.some((entry) => entry.role === 'assistant' && entry.content.includes('#fan-arts'))).toBe(true);
  });

  it('no confirma cuando el destino es la misma conversación', async () => {
    const { agent, sent } = build();
    await agent.executeTool('send_image', { imageId: 'image-1' }, fromDm(OWNER));
    expect(sent.map((entry) => entry.channelId)).toEqual([DM]);
  });

  it('redacta la confirmación según el destino', () => {
    expect(deliveryConfirmation({ what: 'el dibujo', recipientName: 'Alex' })).toBe(
      'Listo, ya mandé el dibujo por privado a Alex.',
    );
    expect(deliveryConfirmation({ what: 'el archivo', channelName: 'general' })).toBe(
      'Listo, ya mandé el archivo en #general.',
    );
  });
});
