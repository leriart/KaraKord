import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'discord.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentService, type AgentEvent } from '../src/agent/service.js';
import { SelfPresentation } from '../src/human/selfPresentation.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { FakeBrain } from './helpers/fakeBrain.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const event: AgentEvent = { type: 'after_reply', channelId: '900000000000000010', userId: '900000000000000021' };

let env: TestEnv;
afterEach(() => env?.cleanup());

function build(options: { enabled?: boolean; withService?: boolean } = {}) {
  env = createTestEnv();
  env.settings.update(
    {
      agent: { enabled: true, autonomy: true, maxSteps: 2, maxActionsPerHour: 20, maxMessagesPerRun: 1 },
      presence: { selfExpression: { enabled: options.enabled ?? true } },
    },
    'test',
  );
  const setAvatar = vi.fn(async () => undefined);
  const user = {
    id: '900000000000000020',
    username: 'kara',
    setAvatar,
    setBanner: vi.fn(async () => undefined),
    displayAvatarURL: () => 'https://cdn.invalid/avatar.png',
    bannerURL: () => null,
    fetch: async () => user,
  };
  const client = { user, guilds: { cache: new Map() }, channels: { fetch: async () => null } } as unknown as Client;
  const drawing = join(env.dir, 'dibujo.png');
  writeFileSync(drawing, PNG);
  const selfPresentation = new SelfPresentation({
    client,
    settings: env.settings,
    memory: env.memory,
    logger,
    getDir: () => env.dir,
    image: {
      gallery: async () => [{ id: 'img1', prompt: 'un faro de noche', createdAt: 1, path: drawing }],
      findImage: async (id: string) => (id === 'img1' ? { id, prompt: 'un faro de noche', createdAt: 1, path: drawing } : undefined),
    } as never,
  });
  const agent = new AgentService({
    client,
    brain: new FakeBrain('{"thought":"","actions":[]}'),
    memory: env.memory,
    social: env.social,
    settings: env.settings,
    cost: new CostService(env.memory, env.settings, new Metrics()),
    metrics: new Metrics(),
    logger,
    ...(options.withService === false ? {} : { selfPresentation }),
  });
  return { agent, setAvatar };
}

const read = (outcome: unknown) => (outcome as { value: Record<string, any> }).value;

describe('agente: presentación propia', () => {
  it('ofrece las tres herramientas al responder cuando está activo', () => {
    const { agent } = build();
    const names = agent.replyTools().map((tool) => tool.function.name);
    expect(names).toEqual(expect.arrayContaining(['my_profile', 'set_status', 'set_profile_image']));
  });

  it('las oculta si el operador apaga la autoexpresión o falta el servicio', () => {
    expect(build({ enabled: false }).agent.replyTools().map((tool) => tool.function.name)).not.toContain('set_status');
    expect(build({ withService: false }).agent.replyTools().map((tool) => tool.function.name)).not.toContain('my_profile');
  });

  it('my_profile muestra su estatus, límites y opciones con ids', async () => {
    const { agent } = build();
    const value = read(await agent.executeTool('my_profile', {}, event));
    expect(value.status).toBe('online');
    expect(value.avatar.canChange).toBe(true);
    expect(value.options).toEqual([{ id: 'drawing:img1', from: 'tus dibujos', label: 'un faro de noche' }]);
  });

  it('set_status cambia el estatus de verdad', async () => {
    const { agent } = build();
    const outcome = await agent.executeTool('set_status', { status: 'idle', text: 'leyendo' }, event);
    expect(outcome).toMatchObject({ kind: 'write', ok: true });
    expect(env.settings.get().presence).toMatchObject({ status: 'idle', customStatus: 'leyendo' });
  });

  it('set_profile_image cambia la foto y luego respeta el límite', async () => {
    const { agent, setAvatar } = build();
    const first = await agent.executeTool('set_profile_image', { kind: 'avatar', id: 'drawing:img1', reason: 'me representa' }, event);
    expect(first).toMatchObject({ kind: 'write', ok: true });
    expect(setAvatar).toHaveBeenCalledTimes(1);
    const second = (await agent.executeTool('set_profile_image', { kind: 'avatar', id: 'drawing:img1' }, event)) as { ok: boolean; error?: string };
    expect(second.ok).toBe(false);
    expect(second.error).toContain('puedes volver a intentarlo');
    expect(setAvatar).toHaveBeenCalledTimes(1);
  });

  it('pide kind e id válidos', async () => {
    const { agent } = build();
    const bad = (await agent.executeTool('set_profile_image', { kind: 'otra', id: 'x' }, event)) as { ok: boolean; error?: string };
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('avatar o banner');
  });
});
