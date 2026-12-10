import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentService } from '../src/agent/service.js';
import { ActivityService } from '../src/community/activities.js';
import { HumanStateService } from '../src/human/state.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';
import { extractFacts } from '../src/memory/facts.js';

const OWNER = '111111111111111111';
const ADMIN = '222222222222222222';
const MEMBER = '333333333333333333';
const OTHER = '444444444444444444';
const GUILD = 'guild-1';
const CHANNEL = '666666666666666661';
const SECRET = '666666666666666662';
const DM = '777777777777777771';

let env: TestEnv;
afterEach(() => env?.cleanup());

function build(brain: FakeBrain = new FakeBrain('{"thought":"nada","actions":[]}')) {
  env = createTestEnv();
  const sent: unknown[] = [];
  env.memory.ensureChannel(CHANNEL, GUILD, 'canal-general');
  env.memory.ensureChannel(SECRET, GUILD, 'general-secreto');
  const scheduled: Array<{
    userId?: string;
    channelId?: string;
    guildId?: string;
    goal?: string;
  }> = [];
  const channel = (id: string, name: string, allowed: Set<string>, guildId: string = GUILD) => ({
    id,
    name,
    type: 0,
    guildId,
    isVoiceBased: () => false,
    permissionsFor: (member: { id: string }) => ({
      has: () => allowed.has(member.id) || member.id === ADMIN || member.id === OWNER,
    }),
    send: async (payload: unknown) => {
      sent.push(payload);
      return { id: `msg-${id}` };
    },
    messages: {
      fetch: async (messageId: string) => ({
        id: messageId,
        react: async () => ({}),
        startThread: async () => ({ id: 'thread-1' }),
        attachments: new Map(),
        embeds: [],
        stickers: new Map(),
      }),
    },
  });
  const general = channel(CHANNEL, 'canal-general', new Set([MEMBER, OTHER]));
  const secret = channel(SECRET, 'general-secreto', new Set());
  const dmChannel = {
    id: DM,
    type: 1,
    isDMBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async () => ({ id: 'dm-msg' }),
    messages: { fetch: async () => null },
  };
  const member = { id: MEMBER };
  const guild = {
    id: GUILD,
    name: 'Casa',
    channels: { cache: new Map([[CHANNEL, general], [SECRET, secret]]) },
    members: {
      cache: new Map([[MEMBER, member]]),
      fetch: async (id: string) => (id === MEMBER ? member : null),
    },
    roles: { cache: new Map() },
    scheduledEvents: { cache: new Map() },
  };
  const client = {
    user: { id: 'bot', username: 'KaraKord' },
    guilds: { cache: new Map([[GUILD, guild]]) },
    channels: {
      cache: new Map<string, unknown>([[CHANNEL, general], [SECRET, secret], [DM, dmChannel]]),
      fetch: async (id: string) =>
        id === SECRET ? secret : id === CHANNEL ? general : id === DM ? dmChannel : null,
    },
    users: { fetch: async (id: string) => ({ id, username: id }) },
  };

  const humanState = new HumanStateService(env.db, 'UTC');
  const activities = new ActivityService(env.db);
  const agent = new AgentService({
    client: client as never,
    brain,
    memory: env.memory,
    social: env.social,
    settings: env.settings,
    cost: new CostService(env.memory, env.settings, new Metrics()),
    metrics: new Metrics(),
    logger,
    humanState,
    activities,
    scheduleIntent: (input) => {
      scheduled.push({
        userId: input.userId,
        channelId: input.channelId,
        guildId: input.guildId,
        goal: input.goal,
      });
      return { id: 'intent-1', at: input.at };
    },
  });
  env.settings.update(
    {
      agent: { enabled: true, autonomy: true, maxSteps: 2, maxActionsPerHour: 50, allowMedia: true },
      access: { ownerUsers: [OWNER], adminUsers: [ADMIN] },
      humanity: { actions: { threads: true, polls: true } },
    },
    'test',
  );
  return { agent, scheduled, humanState, activities, sent };
}

const fromMember = {
  type: 'after_reply' as const,
  guildId: GUILD,
  channelId: CHANNEL,
  userId: MEMBER,
  messageId: 'message-1',
};
const fromOwner = { ...fromMember, userId: OWNER };

describe('schedule_intent: identidad y destino', () => {
  it('un miembro no puede programar un turno con el userId de otra persona', async () => {
    const { agent, scheduled } = build();
    const result = await agent.executeTool(
      'schedule_intent',
      { when: 'en 2 horas', goal: 'retomar', userId: ADMIN },
      fromMember,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') expect(result.error).toMatch(/solo un admin/);
    expect(scheduled).toHaveLength(0);
  });

  it('un miembro no puede programar en un canal que no ve', async () => {
    const { agent, scheduled } = build();
    const result = await agent.executeTool(
      'schedule_intent',
      { when: 'en 2 horas', goal: 'retomar', channelId: SECRET },
      fromMember,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') expect(result.error).toMatch(/no puedo programar/);
    expect(scheduled).toHaveLength(0);
  });

  it('el owner sí puede programar para otra persona y otro canal', async () => {
    const { agent, scheduled } = build();
    const result = await agent.executeTool(
      'schedule_intent',
      { when: 'en 2 horas', goal: 'retomar', userId: MEMBER, channelId: SECRET },
      fromOwner,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') expect(result.ok).toBe(true);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({ userId: MEMBER, channelId: SECRET });
  });

  it('guarda el imageId pedido dentro del goal del intent', async () => {
    const { agent, scheduled } = build();
    const result = await agent.executeTool(
      'schedule_intent',
      { when: 'en 2 horas', goal: 'mandarle el dibujo del faro', imageId: 'img-faro' },
      fromOwner,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') {
      expect(result.ok).toBe(true);
      expect(result.result).toMatchObject({ imageId: 'img-faro' });
    }
    expect(scheduled[0]?.goal).toContain('imageId=img-faro');
  });

  it('rechaza un imageId con formato inválido', async () => {
    const { agent, scheduled } = build();
    const result = await agent.executeTool(
      'schedule_intent',
      { when: 'en 2 horas', goal: 'mandarle el dibujo', imageId: '../../etc/passwd' },
      fromOwner,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') expect(result.error).toMatch(/imageId inválido/);
    expect(scheduled).toHaveLength(0);
  });
});

describe('lectura de canales según permisos', () => {
  it('group_snapshot no deja leer un canal que el actor no ve', async () => {
    const { agent } = build();
    const denied = await agent.executeTool(
      'group_snapshot',
      { channelId: SECRET },
      fromMember,
    );
    expect(denied.kind).toBe('read');
    if (denied.kind === 'read') expect(denied.value.error).toBe('canal no disponible');

    const allowed = await agent.executeTool('group_snapshot', { channelId: SECRET }, fromOwner);
    expect(allowed.kind).toBe('read');
    if (allowed.kind === 'read') expect(allowed.value.channelId).toBe(SECRET);
  });

  it('search_server solo lista canales visibles para el actor', async () => {
    const { agent } = build();
    const member = await agent.executeTool(
      'search_server',
      { query: 'general', kind: 'channels' },
      fromMember,
    );
    expect(member.kind).toBe('read');
    if (member.kind === 'read') {
      expect((member.value.channels as Array<{ id: string }>).map((entry) => entry.id)).toEqual([
        CHANNEL,
      ]);
    }
    const owner = await agent.executeTool(
      'search_server',
      { query: 'general', kind: 'channels' },
      fromOwner,
    );
    expect(owner.kind).toBe('read');
    if (owner.kind === 'read') {
      expect((owner.value.channels as Array<{ id: string }>).map((entry) => entry.id)).toEqual([
        CHANNEL,
        SECRET,
      ]);
    }
  });

  it('un canal apagado no se lista ni siquiera para un admin', async () => {
    const { agent } = build();
    env.memory.setChannelPolicy(SECRET, 'off');
    const owner = await agent.executeTool(
      'search_server',
      { query: 'secreto', kind: 'channels' },
      fromOwner,
    );
    expect(owner.kind).toBe('read');
    if (owner.kind === 'read') expect(owner.value.channels).toEqual([]);
  });
});

describe('actividades con dueño', () => {
  it('solo quien la inició o un admin puede cambiarla o cerrarla', async () => {
    const { agent } = build();
    const started = await agent.executeTool(
      'start_activity',
      { kind: 'game', title: 'Trivia' },
      fromMember,
    );
    expect(started.kind).toBe('write');
    if (started.kind !== 'write' || !started.ok) return;
    const activityId = (started.result as { id: string }).id;
    const other = { ...fromMember, userId: OTHER };

    const edited = await agent.executeTool(
      'update_activity',
      { activityId, title: 'Trivia cambiada' },
      other,
    );
    expect(edited.kind).toBe('write');
    if (edited.kind === 'write') expect(edited.error).toMatch(/solo quien inició/);

    const joined = await agent.executeTool(
      'update_activity',
      { activityId, join: true, scoreDelta: 2 },
      other,
    );
    expect(joined.kind).toBe('write');
    if (joined.kind === 'write') expect(joined.ok).toBe(true);

    const closedByOther = await agent.executeTool('close_activity', { activityId }, other);
    expect(closedByOther.kind).toBe('write');
    if (closedByOther.kind === 'write') expect(closedByOther.error).toMatch(/solo quien inició/);

    const closed = await agent.executeTool('close_activity', { activityId }, fromMember);
    expect(closed.kind).toBe('write');
    if (closed.kind === 'write') expect(closed.ok).toBe(true);
  });
});

describe('memoria con consentimiento', () => {
  it('search_memory no devuelve recuerdos de canales que el actor no ve', async () => {
    const { agent } = build();
    await env.memory.saveFacts('u-fact', extractFacts('me gustan los dragones verdes'), {
      scope: 'guild',
      channelId: CHANNEL,
    });
    await env.memory.saveFacts('u-fact', extractFacts('me gustan los dragones secretos'), {
      scope: 'guild',
      channelId: SECRET,
    });
    const result = await agent.executeTool('search_memory', { query: 'dragones' }, fromMember);
    expect(result.kind).toBe('read');
    if (result.kind === 'read') {
      const text = JSON.stringify(result.value.hits);
      expect(text).toContain('verdes');
      expect(text).not.toContain('secretos');
    }
  });

  it('recall_moments no cita momentos nacidos en un canal privado', async () => {
    const { agent, humanState } = build();
    humanState.rememberMoment({
      userId: MEMBER,
      guildId: GUILD,
      channelId: CHANNEL,
      text: 'hablamos de dragones verdes',
    });
    humanState.rememberMoment({
      userId: MEMBER,
      guildId: GUILD,
      channelId: SECRET,
      text: 'hablamos de dragones secretos',
    });
    const result = await agent.executeTool('recall_moments', {}, fromMember);
    expect(result.kind).toBe('read');
    if (result.kind === 'read') {
      const text = JSON.stringify(result.value.memories);
      expect(text).toContain('verdes');
      expect(text).not.toContain('secretos');
    }
  });

  it('search_memory no devuelve recuerdos del autor si retiró el consentimiento', async () => {
    const { agent } = build();
    env.memory.recordMessage({
      id: 'm-gatos',
      channelId: CHANNEL,
      guildId: GUILD,
      userId: MEMBER,
      authorName: 'Ana',
      role: 'user',
      content: 'A Ana le encantan los gatos y la fotografía.',
    });
    const withConsent = await agent.executeTool(
      'search_memory',
      { query: 'gatos' },
      fromMember,
    );
    expect(withConsent.kind).toBe('read');
    if (withConsent.kind === 'read') {
      expect((withConsent.value.hits as unknown[]).length).toBeGreaterThan(0);
    }
    env.social.upsertProfile({ userId: MEMBER, guildId: GUILD, memoryConsent: false });
    const withoutConsent = await agent.executeTool(
      'search_memory',
      { query: 'gatos' },
      fromMember,
    );
    expect(withoutConsent.kind).toBe('read');
    if (withoutConsent.kind === 'read') expect(withoutConsent.value.hits).toEqual([]);
  });

  it('no guarda ni lee momentos de otra persona si no es admin', async () => {
    const { agent } = build();
    const savedOther = await agent.executeTool(
      'remember_moment',
      { userId: ADMIN, text: 'Le importaba el examen' },
      fromMember,
    );
    expect(savedOther.kind).toBe('write');
    if (savedOther.kind === 'write') expect(savedOther.error).toMatch(/solo puedes guardar/);

    const savedOwn = await agent.executeTool(
      'remember_moment',
      { userId: MEMBER, text: 'Le importaba el examen' },
      fromMember,
    );
    expect(savedOwn.kind).toBe('write');
    if (savedOwn.kind === 'write') expect(savedOwn.ok).toBe(true);

    const readOther = await agent.executeTool('recall_moments', { userId: ADMIN }, fromMember);
    expect(readOther.kind).toBe('read');
    if (readOther.kind === 'read') expect(readOther.value.error).toMatch(/solo puedes leer/);

    const readOwn = await agent.executeTool('recall_moments', { userId: MEMBER }, fromMember);
    expect(readOwn.kind).toBe('read');
    if (readOwn.kind === 'read') expect(JSON.stringify(readOwn.value)).toContain('examen');
  });
});

describe('medios bloqueados', () => {
  it('send_voice_note respeta mediaBlockedGuilds', async () => {
    const { agent } = build();
    env.settings.update({ access: { mediaBlockedGuilds: [GUILD] } }, 'test');
    const result = await agent.executeTool('send_voice_note', { text: 'hola' }, fromMember);
    expect(result.kind).toBe('write');
    if (result.kind === 'write') expect(result.error).toMatch(/solo puedo enviar memes/);
  });
});

describe('topes del bucle de respuesta', () => {
  it('respeta el presupuesto por hora en executeTool', async () => {
    const { agent } = build();
    env.settings.update({ agent: { maxActionsPerHour: 1 } }, 'test');
    const first = await agent.executeTool('react', { emoji: '👍' }, fromMember);
    expect(first.kind).toBe('write');
    const second = await agent.executeTool('react', { emoji: '🔥' }, fromMember);
    expect(second.kind).toBe('read');
    if (second.kind === 'read') expect(second.value.error).toMatch(/por hora/);
  });

  it('limita las acciones de escritura por turno', async () => {
    const { agent } = build();
    env.settings.update({ agent: { maxActionsPerHour: 50 } }, 'test');
    for (let index = 0; index < 8; index += 1) {
      const result = await agent.executeTool('react', { emoji: '👍' }, fromMember);
      expect(result.kind).toBe('write');
    }
    const overflow = await agent.executeTool('react', { emoji: '👍' }, fromMember);
    expect(overflow.kind).toBe('read');
    if (overflow.kind === 'read') expect(overflow.value.error).toMatch(/por turno/);
  });
});

describe('turno cancelado por timeout', () => {
  it('no ejecuta herramientas después de vencer el timeout', async () => {
    vi.useFakeTimers();
    try {
      let resolveReply!: (value: never) => void;
      let markCalled!: () => void;
      const called = new Promise<void>((resolve) => {
        markCalled = resolve;
      });
      const brain = {
        calls: [] as Array<{ signal?: AbortSignal }>,
        async chat(request: { signal?: AbortSignal }) {
          brain.calls.push(request);
          markCalled();
          return new Promise((resolve) => {
            resolveReply = resolve as (value: never) => void;
          });
        },
        async stream() {
          throw new Error('no usado');
        },
        async health() {
          return true;
        },
      };
      const { agent, sent } = build(brain as unknown as FakeBrain);
      const run = agent.run(fromMember);
      await called;
      await vi.advanceTimersByTimeAsync(180_001);
      const result = await run;
      expect(result.skipped).toMatch(/tiempo de agente agotado/);
      expect(brain.calls[0]?.signal?.aborted).toBe(true);
      // El cerebro lento responde tarde: el turno ya está cancelado.
      resolveReply({
        text: '{"thought":"escribo","actions":[{"tool":"send_message","args":{"text":"Hola"}}]}',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        latencyMs: 1,
        model: 'test',
        streamed: false,
      } as never);
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
      expect(sent).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('encuestas e hilos en el historial', () => {
  it('create_thread registra el mensaje en memoria', async () => {
    const { agent } = build();
    const result = await agent.executeTool(
      'create_thread',
      { name: 'Hilo de prueba', messageId: 'message-1' },
      fromMember,
    );
    expect(result.kind).toBe('write');
    const history = env.memory.recentMessages(CHANNEL, 10);
    expect(history.some((entry) => entry.role === 'assistant' && entry.content.includes('Hilo de prueba'))).toBe(
      true,
    );
  });

  it('create_poll registra la encuesta en memoria', async () => {
    const { agent } = build();
    const result = await agent.executeTool(
      'create_poll',
      { question: '¿Jugamos?', answers: ['Sí', 'No'] },
      fromMember,
    );
    expect(result.kind).toBe('write');
    const history = env.memory.recentMessages(CHANNEL, 10);
    expect(history.some((entry) => entry.role === 'assistant' && entry.content.includes('¿Jugamos?'))).toBe(
      true,
    );
  });
});
