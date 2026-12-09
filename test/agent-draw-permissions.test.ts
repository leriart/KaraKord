import { afterEach, describe, expect, it } from 'vitest';
import { AgentService } from '../src/agent/service.js';
import type { ImageGenerationService } from '../src/actions/imageGeneration.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';

const OWNER = '111111111111111111';
const ADMIN = '222222222222222222';
const MEMBER = '333333333333333333';

let env: TestEnv;
afterEach(() => env?.cleanup());

function build(drawn: Array<{ userId: string; createdAt: number }> = []) {
  env = createTestEnv();
  const jobs: string[] = [];
  const image = {
    startJob: (input: { prompt: string; userId: string }) => {
      jobs.push(input.prompt);
      return { id: `job-${jobs.length}`, status: 'queued' };
    },
    gallery: async () => drawn,
  } as unknown as ImageGenerationService;
  const client = {
    user: { id: '999999999999999999' },
    guilds: { cache: new Map() },
    channels: { cache: new Map(), fetch: async () => null },
    users: { fetch: async () => null },
  };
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
      access: { ownerUsers: [OWNER], adminUsers: [ADMIN] },
      humanity: { actions: { imageGeneration: true } },
    },
    'test',
  );
  return { agent, jobs };
}

const eventFor = (userId: string) => ({
  type: 'after_reply' as const,
  channelId: 'dm-1',
  userId,
  messageId: '444444444444444444',
});

async function draw(agent: AgentService, userId: string, prompt = 'un gato con sombrero') {
  const result = await agent.executeTool('draw_image', { prompt }, eventFor(userId));
  return result.kind === 'read' ? result.value : {};
}

describe('permiso para pedir dibujos', () => {
  it('por defecto solo el owner puede', async () => {
    const { agent, jobs } = build();
    expect((await draw(agent, MEMBER)).error).toMatch(/solo el owner/);
    expect((await draw(agent, ADMIN)).error).toMatch(/solo el owner/);
    expect((await draw(agent, OWNER)).jobId).toBe('job-1');
    expect(jobs).toHaveLength(1);
  });

  it('con «admins» pueden los admins pero no los miembros', async () => {
    const { agent } = build();
    env.settings.update({ humanity: { actions: { imageRequesters: 'admins' } } }, 'test');
    expect((await draw(agent, ADMIN)).jobId).toBeDefined();
    expect((await draw(agent, MEMBER)).error).toMatch(/solo el owner/);
  });

  it('con «members» respeta el tope diario y nunca acepta contenido adulto de otros', async () => {
    const { agent, jobs } = build([
      { userId: MEMBER, createdAt: Date.now() - 60_000 },
      { userId: MEMBER, createdAt: Date.now() - 30 * 3_600_000 },
    ]);
    env.settings.update(
      { humanity: { actions: { imageRequesters: 'members', imageDailyPerUser: 2 } } },
      'test',
    );
    expect((await draw(agent, MEMBER, 'un retrato desnuda')).error).toMatch(/solo lo puede pedir el owner/);
    expect((await draw(agent, MEMBER)).jobId).toBeDefined();
    env.settings.update({ humanity: { actions: { imageDailyPerUser: 1 } } }, 'test');
    expect((await draw(agent, MEMBER)).error).toMatch(/límite de dibujos/);
    expect(jobs).toHaveLength(1);
  });
});
