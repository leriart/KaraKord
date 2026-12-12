import { afterEach, describe, expect, it } from 'vitest';
import { AgentService, planAsksQuestion } from '../src/agent/service.js';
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
  /** El canal del evento es un MD (sin guild). */
  dm?: boolean;
  /** Archivos que devuelve el mensaje de origen de forward_files. */
  forwardFiles?: string[];
  /** El canal está marcado 18+ en Discord. */
  channelNsfw?: boolean;
  /** Mensaje citado por el mensaje actual (para probar el reenvío). */
  quotedMessageId?: string;
}

function build(options: BuildOptions = {}) {
  env = createTestEnv();
  const sent: Array<{ channelId: string; content: string; files?: unknown[] }> = [];
  let fileFailures = options.failFirstFileSend ? 1 : 0;
  const channel = {
    id: CHANNEL,
    name: 'general',
    type: options.dm ? 1 : 0,
    nsfw: options.channelNsfw === true,
    ...(options.dm ? { recipientId: OWNER } : { guildId: GUILD }),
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
        attachments: new Map(
          (options.forwardFiles ?? []).map((url, index) => [
            `file-${index}`,
            { contentType: 'image/png', url },
          ]),
        ),
        embeds: [],
        stickers: new Map(),
        reference: options.quotedMessageId ? { messageId: options.quotedMessageId } : undefined,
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
    users: {
      fetch: async (id: string) => ({
        id,
        username: 'Ana',
        send: async (payload: { content?: string }) => {
          sent.push({ channelId: `dm-${id}`, content: payload.content ?? '' });
          return { id: `dm-sent-${sent.length}`, channelId: `dm-${id}` };
        },
      }),
    },
  };

  const deliveries = new Map<string, Set<string>>();
  const claims = new Map<string, Set<string>>();
  const requestKeyOf = (imageId: string): string | undefined =>
    options.records?.[imageId]?.requestKey as string | undefined;
  const orderBlocked = (imageId: string, target: string): boolean => {
    const key = requestKeyOf(imageId);
    if (!key) return false;
    const siblings = new Set<string>([
      ...Object.keys(options.records ?? {}),
      ...deliveries.keys(),
      ...claims.keys(),
    ]);
    for (const other of siblings) {
      if (other === imageId || requestKeyOf(other) !== key) continue;
      if (deliveries.get(other)?.has(target)) return true;
      if (claims.get(other)?.has(target)) return true;
    }
    return false;
  };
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
      if (orderBlocked(imageId, target)) return false;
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
      referenceUrls?: string[];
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
        ...(input.referenceUrls ? { referenceUrls: input.referenceUrls } : {}),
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
  return { agent, sent, image, brain, jobs, memory: env.memory };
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
    const repeated = await agent.executeTool(
      'send_image',
      { imageId: IMAGE, resend: true },
      { ...event, goal: 'mándamela otra vez' },
    );
    expect(repeated.kind).toBe('write');
    expect(sent).toHaveLength(2);
  });

  it('resend sin que la persona lo pida no salta la reserva', async () => {
    const { agent, sent } = build();
    await agent.executeTool('send_image', { imageId: IMAGE }, event);
    const repeated = await agent.executeTool(
      'send_image',
      { imageId: IMAGE, resend: true },
      { ...event, goal: '¿puedes generar otra imagen?' },
    );
    expect(repeated.kind).toBe('read');
    if (repeated.kind === 'read') expect(repeated.value.alreadyDelivered).toBe(true);
    expect(sent).toHaveLength(1);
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

  it('si acaba de preguntar algo, espera la respuesta antes de dibujar', async () => {
    const { agent, jobs, memory } = build();
    memory.recordMessage({
      id: 'msg-pregunta',
      channelId: CHANNEL,
      guildId: GUILD,
      userId: OWNER,
      authorName: 'Neisa',
      role: 'assistant',
      content: '¿La emperatriz es la del espejo o la de afuera?',
    });
    const result = await agent.executeTool('draw_image', { prompt: 'las dos versiones' }, event);
    expect(result.kind).toBe('write');
    if (result.kind === 'write') {
      expect((result as { blocked?: boolean }).blocked).toBe(true);
      expect(String(result.error)).toMatch(/espera la respuesta/i);
    }
    expect(jobs.size).toBe(0);
  });

  it('reconoce un plan que pregunta y otro que solo encarga', () => {
    expect(
      planAsksQuestion([
        { tool: 'send_message', args: { text: '¿cuál de las dos?' } },
        { tool: 'draw_image', args: { prompt: 'algo' } },
      ]),
    ).toBe(true);
    expect(
      planAsksQuestion([
        { tool: 'send_message', args: { text: 'va, ahorita te la mando' } },
        { tool: 'draw_image', args: { prompt: 'algo' } },
      ]),
    ).toBe(false);
    // El dibujo solo no es una pregunta.
    expect(planAsksQuestion([{ tool: 'draw_image', args: { prompt: 'un gato' } }])).toBe(false);
  });

  it('no deja anunciar un dibujo que no encargó', async () => {
    const { agent, sent } = build();
    const result = await agent.executeTool(
      'send_message',
      { text: 'Ya me puse a dibujarte, te la mando en cuanto salga.' },
      event,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') {
      expect((result as { blocked?: boolean }).blocked).toBe(true);
      expect(String(result.error)).toMatch(/No anuncies un dibujo/);
    }
    expect(sent).toHaveLength(0);
  });

  it('no dibuja un «lo mismo de antes» sin referencia ni ficha: pregunta antes', async () => {
    const { agent, jobs } = build();
    const result = await agent.executeTool(
      'draw_image',
      { prompt: 'hazme lo mismo de antes' },
      event,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') {
      expect((result as { blocked?: boolean }).blocked).toBe(true);
      expect(String(result.error)).toMatch(/Pregúntale antes de dibujar/);
    }
    expect(jobs.size).toBe(0);
  });

  it('usa la ficha guardada del personaje y su referencia', async () => {
    const { agent, jobs, memory } = build();
    memory.saveCharacter({
      scope: `guild:${GUILD}`,
      name: 'Mili',
      traits: 'rellenita, muslos gruesos, busto grande',
      referenceUrl: 'https://cdn.example/mili.png',
    });
    await agent.executeTool('draw_image', { prompt: 'dibuja a Mili en la playa' }, event);
    const job = [...jobs.values()][0];
    expect(job?.prompt).toContain('muslos gruesos');
    expect(job?.referenceUrls ?? []).toContain('https://cdn.example/mili.png');
  });

  it('variant en un pedido que no pide varias imágenes se ignora y no crea otro trabajo', async () => {
    const { agent, jobs } = build();
    const first = await agent.executeTool(
      'draw_image',
      { prompt: 'un gato azul', variant: 'a' },
      event,
    );
    const second = await agent.executeTool(
      'draw_image',
      { prompt: 'un gato rojo', variant: 'b' },
      event,
    );
    expect(first.kind).toBe('read');
    expect(second.kind).toBe('read');
    expect(jobs.size).toBe(1);
    if (first.kind === 'read' && second.kind === 'read') {
      expect(second.value.jobId).toBe(first.value.jobId);
      expect(second.value.variantIgnored).toBeTruthy();
      expect(String(second.value.note)).toMatch(/ya estaba encargado/);
    }
  });

  it('variant permite varios dibujos cuando el mensaje pide dos versiones', async () => {
    const { agent, jobs } = build();
    const twoVersions = { ...event, goal: 'Mándame dos versiones distintas de un gato' };
    await agent.executeTool('draw_image', { prompt: 'un gato azul', variant: 'a' }, twoVersions);
    await agent.executeTool('draw_image', { prompt: 'un gato rojo', variant: 'b' }, twoVersions);
    expect(jobs.size).toBe(2);
  });

  it('forceDraw y draw_image del mismo mensaje crean un solo trabajo', async () => {
    const { agent, jobs } = build();
    const forced = agent.forceDraw({
      prompt: 'un faro al atardecer',
      channelId: CHANNEL,
      userId: OWNER,
      requestKey: `draw:${CHANNEL}:${event.messageId}`,
    });
    const drawn = await agent.executeTool(
      'draw_image',
      { prompt: 'un faro al atardecer', variant: 'b' },
      event,
    );
    expect(forced).not.toBeNull();
    expect(drawn.kind).toBe('read');
    expect(jobs.size).toBe(1);
    if (drawn.kind === 'read') expect(drawn.value.jobId).toBe(forced!.id);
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

describe('entrega única y texto limpio', () => {
  it('un dibujo entregado por autoDeliver no se publica otra vez por el aviso', async () => {
    const { agent, sent, image } = build();
    const target = `channel:${CHANNEL}`;
    // Lo que hace la entrega automática: reservar, publicar y marcar.
    expect(await image.claimDelivery(IMAGE, target)).toBe(true);
    await image.markDelivered(IMAGE, target);
    const result = await agent.executeTool(
      'send_image',
      { imageId: IMAGE, caption: 'Aquí está la segunda' },
      event,
    );
    expect(sent).toHaveLength(0);
    expect(result.kind).toBe('read');
    if (result.kind === 'read') expect(result.value.alreadyDelivered).toBe(true);
  });

  it('send_image quita directivas internas del pie antes de publicar', async () => {
    const { agent, sent } = build();
    const result = await agent.executeTool(
      'send_image',
      { imageId: IMAGE, caption: '[[reply_to_current]] Aquí está' },
      event,
    );
    expect(result.kind).toBe('write');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toBe('Aquí está');
  });

  it('un pedido único sigue entregando una imagen con su texto', async () => {
    const { agent, sent } = build();
    const result = await agent.executeTool(
      'send_image',
      { imageId: IMAGE, caption: 'Te quedó preciosa' },
      event,
    );
    expect(result.kind).toBe('write');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toBe('Te quedó preciosa');
  });

  it('la entrega por canal de MD y por dm:<uid> son el mismo destino', async () => {
    const { agent, sent } = build({ dm: true });
    const dmEvent = { ...event, guildId: undefined, channelId: CHANNEL };
    const first = await agent.executeTool('send_image', { imageId: IMAGE }, dmEvent);
    expect(first.kind).toBe('write');
    const second = await agent.executeTool(
      'send_image',
      { imageId: IMAGE, recipientUserId: OWNER },
      dmEvent,
    );
    expect(second.kind).toBe('read');
    if (second.kind === 'read') expect(second.value.alreadyDelivered).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('dos imágenes del mismo pedido no se entregan las dos', async () => {
    const { agent, sent } = build({
      records: {
        'img-a': { requestKey: 'draw:channel-1:message-1' },
        'img-b': { requestKey: 'draw:channel-1:message-1' },
      },
    });
    const first = await agent.executeTool('send_image', { imageId: 'img-a' }, event);
    const second = await agent.executeTool('send_image', { imageId: 'img-b' }, event);
    expect(first.kind).toBe('write');
    expect(second.kind).toBe('read');
    if (second.kind === 'read') expect(second.value.alreadyDelivered).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('registra el dibujo entregado con su adjunto de galería', async () => {
    const { agent } = build();
    await agent.executeTool('send_image', { imageId: IMAGE }, event);
    const history = env.memory.recentMessages(CHANNEL, 5);
    const delivered = history.find(
      (entry) => entry.role === 'assistant' && entry.attachments?.some((a) => a.imageId === IMAGE),
    );
    expect(delivered?.attachments?.[0]).toMatchObject({
      kind: 'image',
      imageId: IMAGE,
    });
  });

  it('forward_files limpia directivas de la nota antes de reenviar', async () => {
    const { agent, sent } = build({ forwardFiles: ['https://example.test/a.png'] });
    const result = await agent.executeTool(
      'forward_files',
      { messageId: 'message-1', note: '[[reply_to_current]] Aquí tienes' },
      event,
    );
    expect(result.kind).toBe('write');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toBe('Aquí tienes');
    expect(sent[0]?.files).toHaveLength(1);
  });

  it('forward_files no repite un dibujo ya entregado al mismo destino', async () => {
    const { agent, sent } = build({ forwardFiles: ['https://example.test/a.png'] });
    await agent.executeTool('send_image', { imageId: IMAGE }, event);
    const forwarded = await agent.executeTool(
      'forward_files',
      { messageId: 'sent-1' },
      event,
    );
    expect(forwarded.kind).toBe('read');
    if (forwarded.kind === 'read') expect(forwarded.value.alreadyDelivered).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('un job done del mismo mensaje se reutiliza aunque el modelo insista', async () => {
    const { agent, jobs } = build();
    const first = await agent.executeTool(
      'draw_image',
      { prompt: 'un gato azul', variant: 'a' },
      event,
    );
    expect(first.kind).toBe('read');
    if (first.kind !== 'read') return;
    const job = jobs.get(String(first.value.jobId))!;
    job.status = 'done';
    job.result = {
      id: IMAGE,
      path: '/tmp/dibujo.png',
      model: 'test',
      prompt: 'un gato azul',
      corrections: 0,
    };
    const again = await agent.executeTool(
      'draw_image',
      { prompt: 'un gato rojo', variant: 'b' },
      { ...event, goal: 'puedes generar otra imagen?' },
    );
    expect(again.kind).toBe('read');
    if (again.kind !== 'read') return;
    expect(again.value.jobId).toBe(first.value.jobId);
    expect(jobs.size).toBe(1);
    expect(String(again.value.note)).toMatch(/no encargues otro/);
  });

  it('un prompt con «otra» no rompe la idempotencia del mensaje', async () => {
    const { agent, jobs } = build();
    const first = await agent.executeTool('draw_image', { prompt: 'un gato' }, event);
    const second = await agent.executeTool(
      'draw_image',
      { prompt: 'otra imagen diferente' },
      event,
    );
    expect(first.kind).toBe('read');
    expect(second.kind).toBe('read');
    expect(jobs.size).toBe(1);
    if (first.kind === 'read' && second.kind === 'read') {
      expect(second.value.jobId).toBe(first.value.jobId);
    }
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

describe('entrega de dibujos adultos', () => {
  it('reenviar un archivo a un canal NSFW no lleva nota', async () => {
    const { agent, sent } = build({
      channelNsfw: true,
      forwardFiles: ['https://example.test/a.png'],
    });
    const result = await agent.executeTool(
      'forward_files',
      { messageId: 'message-1', note: 'El archivo, como pediste.' },
      event,
    );
    expect(result.kind).toBe('write');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toBe('');
    expect(sent[0]?.files).toHaveLength(1);
  });

  it('en un canal NSFW autorizado se publica sin texto', async () => {
    const { agent, sent } = build({ channelNsfw: true, records: { [IMAGE]: { nsfw: true } } });
    env.settings.update({ access: { nsfwChannels: [CHANNEL] } });
    const result = await agent.executeTool('send_image', { imageId: IMAGE }, event);
    expect(result.kind).toBe('write');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toBe('');
    expect(sent[0]?.files).toHaveLength(1);
  });

  it('en un canal sin autorización no se envía nada', async () => {
    const { agent, sent } = build({ channelNsfw: true, records: { [IMAGE]: { nsfw: true } } });
    const result = await agent.executeTool('send_image', { imageId: IMAGE }, event);
    expect(result.kind).toBe('read');
    if (result.kind === 'read') expect(String(result.value.error)).toMatch(/no está autorizado/);
    expect(sent).toHaveLength(0);
  });
});

describe('reenvío siguiendo el mensaje citado', () => {
  it('si el mensaje actual no trae archivos, usa los del citado', async () => {
    const { agent, sent } = build({
      forwardFiles: ['https://example.test/citado.png'],
      quotedMessageId: 'quoted-1',
    });
    const result = await agent.executeTool('forward_files', { messageId: 'message-1' }, event);
    expect(result.kind).toBe('write');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.files).toHaveLength(1);
  });
});
