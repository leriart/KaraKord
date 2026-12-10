import { afterEach, describe, expect, it } from 'vitest';
import { AgentService } from '../src/agent/service.js';
import type { ImageGenerationService, ImageJob } from '../src/actions/imageGeneration.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';

const OWNER = '111111111111111111';
const GUILD = 'guild-1';
const CHANNEL = 'channel-1';
const IMAGE = 'img-1';

let env: TestEnv;
afterEach(() => env?.cleanup());

interface BuildOptions {
  failFirstFileSend?: boolean;
  gallery?: Array<Record<string, unknown>>;
  records?: Record<string, Record<string, unknown>>;
}

function build(options: BuildOptions = {}) {
  env = createTestEnv();
  const sent: Array<{ channelId: string; content: string; files?: unknown[] }> = [];
  let fileFailures = options.failFirstFileSend ? 1 : 0;
  const channel = {
    id: CHANNEL,
    name: 'general',
    type: 0,
    guildId: GUILD,
    isVoiceBased: () => false,
    send: async (payload: { content?: string; files?: unknown[] }) => {
      if (payload.files && fileFailures > 0) {
        fileFailures -= 1;
        throw new Error('sin conexión');
      }
      sent.push({
        channelId: CHANNEL,
        content: payload.content ?? '',
        ...(payload.files ? { files: payload.files } : {}),
      });
      return { id: `sent-${sent.length}`, channelId: CHANNEL };
    },
    messages: {
      fetch: async (id: string) => ({
        id,
        attachments: new Map(),
        embeds: [],
        stickers: new Map(),
        reference: undefined,
      }),
    },
  };
  const guild = {
    id: GUILD,
    name: 'Casa',
    channels: { cache: new Map([[CHANNEL, channel]]) },
    members: { cache: new Map([[OWNER, { id: OWNER }]]), fetch: async () => null },
  };
  const client = {
    user: { id: 'bot', username: 'KaraKord' },
    guilds: { cache: new Map([[GUILD, guild]]) },
    channels: { fetch: async (id: string) => (id === CHANNEL ? channel : null) },
    users: { fetch: async (id: string) => ({ id, username: 'Ana' }) },
  };

  const deliveries = new Map<string, Set<string>>();
  const claims = new Map<string, Set<string>>();
  const jobs = new Map<string, ImageJob>();
  const requestKeys = new Map<string, string>();
  let jobSeq = 0;
  const image = {
    findImage: async (id: string) => ({
      id,
      path: '/tmp/dibujo.png',
      prompt: 'un dibujo',
      channelId: CHANNEL,
      userId: OWNER,
      createdAt: Date.now() - 60_000,
      ...(options.records?.[id] ?? {}),
    }),
    claimDelivery: async (imageId: string, target: string) => {
      if (deliveries.get(imageId)?.has(target)) return false;
      if (claims.get(imageId)?.has(target)) return false;
      const targets = claims.get(imageId) ?? new Set<string>();
      targets.add(target);
      claims.set(imageId, targets);
      return true;
    },
    releaseDelivery: (imageId: string, target: string) => {
      claims.get(imageId)?.delete(target);
    },
    markDelivered: async (imageId: string, target: string) => {
      const targets = deliveries.get(imageId) ?? new Set<string>();
      targets.add(target);
      deliveries.set(imageId, targets);
      claims.get(imageId)?.delete(target);
    },
    isDelivered: async (imageId: string, target?: string) =>
      target ? Boolean(deliveries.get(imageId)?.has(target)) : Boolean(deliveries.get(imageId)?.size),
    getJob: (id: string) => jobs.get(id),
    startJob: (input: {
      prompt: string;
      requestKey?: string;
      channelId: string;
      userId: string;
      requestedBy?: string;
    }) => {
      if (input.requestKey) {
        const existing = requestKeys.get(input.requestKey);
        if (existing && jobs.has(existing)) return { ...jobs.get(existing)! };
      }
      const job: ImageJob = {
        id: `job-${(jobSeq += 1)}`,
        status: 'queued',
        prompt: input.prompt,
        channelId: input.channelId,
        ...(GUILD ? { guildId: GUILD } : {}),
        userId: input.userId,
        requestedBy: input.requestedBy ?? input.userId,
        autoDeliver: false,
        createdAt: Date.now() - 1_000,
      };
      jobs.set(job.id, job);
      if (input.requestKey) requestKeys.set(input.requestKey, job.id);
      return { ...job };
    },
    gallery: async () => options.gallery ?? [],
  } as unknown as ImageGenerationService;

  const brain = new FakeBrain('{"thought":"nada","actions":[]}');
  const agent = new AgentService({
    client: client as never,
    brain,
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
      agent: { enabled: true, autonomy: true, maxSteps: 2 },
      access: { ownerUsers: [OWNER] },
      humanity: { actions: { imageGeneration: true } },
    },
    'test',
  );
  return { agent, sent, image, brain, jobs };
}

const event = {
  type: 'after_reply' as const,
  guildId: GUILD,
  channelId: CHANNEL,
  userId: OWNER,
  messageId: 'message-1',
};

describe('entrega de imágenes sin duplicados', () => {
  it('dos send_image en paralelo al mismo destino envían una sola vez', async () => {
    const { agent, sent } = build();
    const [first, second] = await Promise.all([
      agent.executeTool('send_image', { imageId: IMAGE }, event),
      agent.executeTool('send_image', { imageId: IMAGE }, event),
    ]);
    expect(sent).toHaveLength(1);
    expect([first.kind, second.kind].sort()).toEqual(['read', 'write']);
    const blocked = [first, second].find((result) => result.kind === 'read');
    expect(blocked && blocked.kind === 'read' ? blocked.value : {}).toMatchObject({
      alreadyDelivered: true,
    });
  });

  it('un segundo send_image secuencial no envía y avisa que ya se entregó', async () => {
    const { agent, sent } = build();
    const first = await agent.executeTool('send_image', { imageId: IMAGE }, event);
    expect(first.kind).toBe('write');
    const second = await agent.executeTool('send_image', { imageId: IMAGE }, event);
    expect(sent).toHaveLength(1);
    expect(second.kind).toBe('read');
    if (second.kind === 'read') {
      expect(second.value.alreadyDelivered).toBe(true);
      expect(String(second.value.error)).toMatch(/ya se entregó/);
    }
  });

  it('si el envío falla, la reserva se libera y un reintento envía', async () => {
    const { agent, sent } = build({ failFirstFileSend: true });
    const failed = await agent.executeTool('send_image', { imageId: IMAGE }, event);
    expect(failed.kind).toBe('write');
    if (failed.kind === 'write') expect(failed.ok).toBe(false);
    expect(sent).toHaveLength(0);
    const retry = await agent.executeTool('send_image', { imageId: IMAGE }, event);
    expect(retry.kind).toBe('write');
    expect(sent).toHaveLength(1);
  });

  it('resend explícito salta la reserva y repite la entrega', async () => {
    const { agent, sent } = build();
    await agent.executeTool('send_image', { imageId: IMAGE }, event);
    const repeated = await agent.executeTool('send_image', { imageId: IMAGE, resend: true }, event);
    expect(repeated.kind).toBe('write');
    expect(sent).toHaveLength(2);
  });
});

describe('encargo de dibujos idempotente por mensaje', () => {
  it('draw_image dos veces con el mismo messageId no crea dos trabajos', async () => {
    const { agent, jobs } = build();
    const first = await agent.executeTool('draw_image', { prompt: 'un gato azul' }, event);
    const second = await agent.executeTool(
      'draw_image',
      { prompt: 'un gato rojo distinto' },
      event,
    );
    expect(first.kind).toBe('read');
    expect(second.kind).toBe('read');
    expect(jobs.size).toBe(1);
    expect(String(second.kind === 'read' ? second.value.note : '')).toMatch(/ya estaba encargado/);
  });

  it('variant permite varios dibujos distintos en un mismo mensaje', async () => {
    const { agent, jobs } = build();
    await agent.executeTool('draw_image', { prompt: 'un gato azul', variant: 'a' }, event);
    await agent.executeTool('draw_image', { prompt: 'un gato rojo', variant: 'b' }, event);
    expect(jobs.size).toBe(2);
  });

  it('usa el pie pedido en draw_image al entregar y lo olvida después', async () => {
    const { agent, sent, jobs } = build();
    await agent.executeTool('draw_image', { prompt: 'un faro', caption: 'Para Ana' }, event);
    const job = [...jobs.values()][0]!;
    job.status = 'done';
    job.result = { id: IMAGE, path: '/tmp/dibujo.png', model: 'test', prompt: 'un faro', corrections: 0 };
    await agent.executeTool('send_image', { imageId: IMAGE }, event);
    expect(sent[0]?.content).toBe('Para Ana');
  });
});

describe('entrega de dibujos en turnos de iniciativa', () => {
  const initiative = {
    type: 'scheduled' as const,
    guildId: GUILD,
    channelId: CHANNEL,
    userId: OWNER,
    reason: 'chequeo de conversación',
  };

  it('no entrega un dibujo antiguo aunque no tenga marca de entrega', async () => {
    const { agent, sent } = build({
      records: { [IMAGE]: { createdAt: Date.now() - 3 * 60 * 60_000 } },
    });
    const result = await agent.executeTool('send_image', { imageId: IMAGE }, initiative);
    expect(sent).toHaveLength(0);
    expect(result.kind).toBe('read');
    if (result.kind === 'read') {
      expect(result.value.notPending).toBe(true);
      expect(String(result.value.error)).toMatch(/no está pendiente/);
    }
  });

  it('no entrega un dibujo que ya consta como entregado', async () => {
    const { agent, sent, image } = build();
    await image.markDelivered(IMAGE, 'channel:otro');
    const result = await agent.executeTool(
      'send_image',
      { imageId: IMAGE },
      { ...initiative, imageId: IMAGE, goal: `El dibujo ${IMAGE} ya está listo. imageId=${IMAGE}` },
    );
    expect(sent).toHaveLength(0);
    expect(result.kind).toBe('read');
    if (result.kind === 'read') expect(result.value.notPending).toBe(true);
  });

  it('un aviso de imagen lista no entrega un dibujo antiguo aunque el goal lleve imageId', async () => {
    const { agent, sent } = build({
      records: { [IMAGE]: { createdAt: Date.now() - 3 * 60 * 60_000 } },
    });
    const result = await agent.executeTool(
      'send_image',
      { imageId: IMAGE },
      { ...initiative, imageId: IMAGE, goal: `El dibujo ${IMAGE} ya está listo. imageId=${IMAGE}` },
    );
    expect(sent).toHaveLength(0);
    expect(result.kind).toBe('read');
    if (result.kind === 'read') expect(result.value.notPending).toBe(true);
  });

  it('una intención programada con imageId entrega un dibujo antiguo una sola vez', async () => {
    const { agent, sent } = build({
      records: { [IMAGE]: { createdAt: Date.now() - 3 * 60 * 60_000 } },
    });
    const scheduled = {
      ...initiative,
      reason: 'la persona pidió el dibujo para las 18:00',
      goal: `Mándale el dibujo que pidió. imageId=${IMAGE}`,
    };
    const first = await agent.executeTool('send_image', { imageId: IMAGE }, scheduled);
    expect(first.kind).toBe('write');
    expect(sent).toHaveLength(1);
    // La reserva por destino sigue vigente: no se entrega dos veces.
    const second = await agent.executeTool('send_image', { imageId: IMAGE }, scheduled);
    expect(second.kind).toBe('read');
    expect(sent).toHaveLength(1);
  });

  it('el aviso «imagen lista» del dibujo recién terminado envía una sola vez', async () => {
    const { agent, sent } = build({
      records: { [IMAGE]: { createdAt: Date.now() - 60_000 } },
    });
    const ready = {
      ...initiative,
      reason: 'dibujo terminado',
      goal: `El dibujo ${IMAGE} ya está listo (pedido: "un faro"). imageId=${IMAGE}`,
    };
    const first = await agent.executeTool('send_image', { imageId: IMAGE }, ready);
    expect(first.kind).toBe('write');
    expect(sent).toHaveLength(1);
    const second = await agent.executeTool('send_image', { imageId: IMAGE }, ready);
    expect(second.kind).toBe('read');
    expect(sent).toHaveLength(1);
  });

  it('recentImages en iniciativa oculta entregadas y antiguas', async () => {
    const { agent, brain } = build({
      gallery: [
        {
          id: 'img-nueva',
          prompt: 'nueva',
          createdAt: Date.now() - 30 * 60_000,
          deliveries: [],
        },
        {
          id: 'img-vieja',
          prompt: 'vieja',
          createdAt: Date.now() - 3 * 60 * 60_000,
        },
        {
          id: 'img-entregada',
          prompt: 'entregada',
          createdAt: Date.now() - 20 * 60_000,
          deliveries: [{ target: `channel:${CHANNEL}`, at: Date.now() }],
        },
      ],
    });
    await agent.run({
      type: 'scheduled',
      guildId: GUILD,
      channelId: CHANNEL,
      userId: OWNER,
      reason: 'pulso de iniciativa',
    });
    const context = JSON.parse(String(brain.calls[0]?.messages[1]?.content));
    expect(context.recentImages.map((record: { id: string }) => record.id)).toEqual(['img-nueva']);
  });
});

describe('reenvío explícito en turnos de respuesta', () => {
  it('una imagen ya entregada solo se repite con resend', async () => {
    const { agent, sent } = build();
    await agent.executeTool('send_image', { imageId: IMAGE }, event);
    const repeated = await agent.executeTool(
      'send_image',
      { imageId: IMAGE, resend: true },
      { ...event, goal: 'mándamela otra vez' },
    );
    expect(repeated.kind).toBe('write');
    expect(sent).toHaveLength(2);
  });
});

describe('contexto de dibujos recientes', () => {
  it('recentImages informa delivered y deliveredTo', async () => {
    const { agent, brain } = build({
      gallery: [
        {
          id: IMAGE,
          prompt: 'un dibujo',
          createdAt: 10,
          deliveries: [{ target: `channel:${CHANNEL}`, at: 20 }],
        },
        { id: 'img-2', prompt: 'otro', createdAt: 5 },
      ],
    });
    await agent.run({ ...event, messageId: undefined });
    const context = JSON.parse(String(brain.calls[0]?.messages[1]?.content));
    expect(context.recentImages).toEqual([
      expect.objectContaining({
        id: IMAGE,
        delivered: true,
        deliveredTo: [`channel:${CHANNEL}`],
      }),
      expect.objectContaining({ id: 'img-2', delivered: false, deliveredTo: [] }),
    ]);
  });
});
