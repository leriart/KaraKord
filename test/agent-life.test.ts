import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from 'discord.js';
import { AgentService } from '../src/agent/service.js';
import type {
  EmotionPort,
  LifeJournalPort,
  OpinionPort,
} from '../src/agent/lifeTools.js';
import { BondMemory } from '../src/memory/bonds.js';
import { ActivityService } from '../src/community/activities.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { FakeBrain } from './helpers/fakeBrain.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

const ALEX = '111111111111111111';
const ANA = '222222222222222222';
const GUILD = 'guild-1';
const CHANNEL = 'channel-1';

let env: TestEnv;
afterEach(() => env?.cleanup());

interface FakePorts {
  opinions: OpinionPort & {
    rows: Map<string, { id: string; topic: string; stance: string; reason?: string; confidence: number }>;
  };
  emotions: EmotionPort;
  life: LifeJournalPort & { events: Array<{ kind: string; summary: string; guildId?: string }> };
  mood: { valence: number; arousal: number; label: string; cause?: string };
}

function fakePorts(): FakePorts {
  const rows: FakePorts['opinions']['rows'] = new Map();
  const opinions: FakePorts['opinions'] = {
    rows,
    get(topic, guildId = '') {
      const row = rows.get(`${guildId}:${topic.toLowerCase()}`);
      if (!row) return null;
      return { ...row, confidence: row.confidence };
    },
    list(options = {}) {
      return [...rows.values()].slice(0, options.limit ?? 20).map((row) => ({ ...row }));
    },
    set(input) {
      if (/sensible|pol[ií]tica|religi[oó]n/i.test(input.topic)) {
        throw new Error('no fijo postura en temas sensibles');
      }
      const guildId = input.guildId ?? '';
      const key = `${guildId}:${input.topic.toLowerCase()}`;
      const existing = rows.get(key);
      const row = {
        id: existing?.id ?? `opinion-${rows.size + 1}`,
        topic: input.topic,
        stance: input.stance,
        reason: input.reason,
        confidence: input.confidence ?? 0.6,
      };
      rows.set(key, row);
      return {
        opinion: { id: row.id, topic: row.topic, stance: row.stance },
        changed: existing ? existing.stance !== input.stance : true,
      };
    },
  };

  const mood = { valence: 0.3, arousal: 0.5, label: 'tranquila', cause: 'charla amable' };
  const emotions: EmotionPort = {
    get: () => ({ ...mood }),
    apply: (event) => {
      mood.valence += event.valenceDelta;
      mood.arousal += event.arousalDelta ?? 0;
      return { ...mood };
    },
  };

  const events: FakePorts['life']['events'] = [];
  const life: FakePorts['life'] = {
    events,
    record: (input) => {
      events.push({ kind: input.kind, summary: input.summary, guildId: input.guildId });
      return { saved: true };
    },
    today: () => events.map((event) => ({ kind: event.kind, summary: event.summary })),
  };

  return { opinions, emotions, life, mood };
}

function build() {
  env = createTestEnv();
  env.settings.update({
    agent: {
      enabled: true,
      autonomy: true,
      maxSteps: 2,
      maxActionsPerHour: 50,
      maxMessagesPerRun: 1,
    },
    humanity: { life: { enabled: true } },
  });

  const channel = {
    id: CHANNEL,
    name: 'general',
    type: 0,
    isVoiceBased: () => false,
    send: async () => ({ id: 'sent-1', channelId: CHANNEL }),
    messages: { fetch: async () => new Map() },
  };
  const guild = {
    id: GUILD,
    name: 'Servidor de prueba',
    channels: { cache: new Map([[CHANNEL, channel]]) },
    members: { cache: new Map(), fetch: async () => new Map() },
    roles: { cache: new Map() },
    scheduledEvents: { cache: new Map() },
  };
  const client = {
    user: { id: '999999999999999999', username: 'Kara' },
    guilds: { cache: new Map([[GUILD, guild]]) },
    channels: { fetch: async () => channel },
    users: { fetch: async (id: string) => ({ id, username: 'alguien' }) },
  } as unknown as Client;

  const bonds = new BondMemory(env.db, env.social);
  const activities = new ActivityService(env.db);
  const ports = fakePorts();

  const agent = new AgentService({
    client,
    brain: new FakeBrain('{"thought":"no aporta","actions":[]}'),
    memory: env.memory,
    social: env.social,
    settings: env.settings,
    cost: new CostService(env.memory, env.settings, new Metrics()),
    metrics: new Metrics(),
    logger,
    bonds,
    activities,
    opinions: ports.opinions,
    emotions: ports.emotions,
    life: ports.life,
  });

  return { agent, bonds, activities, ports };
}

const event = {
  type: 'after_reply' as const,
  guildId: GUILD,
  channelId: CHANNEL,
  userId: ALEX,
};

const dmEvent = {
  type: 'after_reply' as const,
  channelId: 'dm-1',
  userId: ALEX,
};

function toolNames(agent: AgentService): string[] {
  return agent.replyTools().map((tool) => tool.function.name);
}

function allowed(agent: AgentService, name: string): boolean {
  return (
    agent as unknown as {
      isToolAllowed(
        name: string,
        settings: ReturnType<TestEnv['settings']['get']>,
        forReply: boolean,
      ): boolean;
    }
  ).isToolAllowed(name, env.settings.get(), false);
}

describe('herramientas de vida', () => {
  it('guarda y recupera vínculos con consentimiento', async () => {
    const { agent, bonds } = build();
    const saved = await agent.executeTool(
      'remember_bond',
      { kind: 'inside_joke', title: 'El fernet con coca', detail: 'Nadie lo supera.' },
      event,
    );
    expect(saved.kind).toBe('write');
    if (saved.kind === 'write') expect(saved.ok).toBe(true);

    const recalled = await agent.executeTool('recall_bonds', {}, event);
    expect(recalled.kind).toBe('read');
    if (recalled.kind === 'read') {
      const list = recalled.value.bonds as Array<Record<string, unknown>>;
      expect(list).toHaveLength(1);
      expect(list[0]?.title).toBe('El fernet con coca');
      expect(list[0]?.kind).toBe('inside_joke');
    }
    expect(bonds.list({ guildId: GUILD })).toHaveLength(1);
  });

  it('no guarda si la persona no dio consentimiento', async () => {
    const { agent } = build();
    env.social.upsertProfile({ userId: ALEX, guildId: GUILD, memoryConsent: false });
    const result = await agent.executeTool(
      'remember_bond',
      { kind: 'nickname', title: 'Jefe' },
      event,
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') {
      expect(result.ok).toBe(false);
      expect(String(result.error)).toMatch(/consentimiento/);
    }
  });

  it('solo deja borrar el vínculo a quien participa o a un admin', async () => {
    const { agent } = build();
    await agent.executeTool(
      'remember_bond',
      { kind: 'inside_joke', title: 'Chiste de Alex' },
      event,
    );
    const bond = (await agent.executeTool('recall_bonds', {}, event)) as {
      kind: 'read';
      value: { bonds: Array<{ id: string }> };
    };
    const bondId = bond.value.bonds[0]?.id;
    expect(bondId).toBeTruthy();

    const denied = await agent.executeTool(
      'forget_bond',
      { bondId },
      { ...event, userId: ANA },
    );
    expect(denied.kind).toBe('write');
    if (denied.kind === 'write') expect(denied.ok).toBe(false);

    env.settings.update({ access: { adminUsers: [ANA] } }, 'test');
    const allowedByAdmin = await agent.executeTool(
      'forget_bond',
      { bondId },
      { ...event, userId: ANA },
    );
    expect(allowedByAdmin.kind).toBe('write');
    if (allowedByAdmin.kind === 'write') expect(allowedByAdmin.ok).toBe(true);

    const invalid = await agent.executeTool('forget_bond', { bondId: 'no-es-id' }, event);
    expect(invalid.kind).toBe('write');
    if (invalid.kind === 'write') {
      expect(invalid.ok).toBe(false);
      expect(invalid.error).toBe('bondId inválido');
    }
  });

  it('consulta y fija opiniones; un tema sensible devuelve error', async () => {
    const { agent } = build();
    const set = await agent.executeTool(
      'set_opinion',
      { topic: 'pizza con piña', stance: 'está bien', reason: 'me gusta el contraste' },
      event,
    );
    expect(set.kind).toBe('write');
    if (set.kind === 'write') expect(set.ok).toBe(true);

    const got = await agent.executeTool('get_opinion', { topic: 'pizza con piña' }, event);
    expect(got.kind).toBe('read');
    if (got.kind === 'read') {
      expect(got.value.found).toBe(true);
      expect((got.value.opinion as Record<string, unknown>).stance).toBe('está bien');
    }

    const sensitive = await agent.executeTool(
      'set_opinion',
      { topic: 'tema sensible', stance: 'una postura' },
      event,
    );
    expect(sensitive.kind).toBe('write');
    if (sensitive.kind === 'write') {
      expect(sensitive.ok).toBe(false);
      expect(String(sensitive.error)).toMatch(/sensibles/);
    }
  });

  it('devuelve el ánimo actual', async () => {
    const { agent } = build();
    const result = await agent.executeTool('get_mood', {}, event);
    expect(result.kind).toBe('read');
    if (result.kind === 'read') {
      const mood = result.value.mood as Record<string, unknown>;
      expect(mood.label).toBe('tranquila');
      expect(mood.cause).toBe('charla amable');
    }
  });

  it('apunta lo que hizo en servidores y rechaza MD', async () => {
    const { agent, ports } = build();
    const saved = await agent.executeTool(
      'note_life_event',
      { kind: 'conversation', summary: 'Charlé con Alex sobre música.' },
      event,
    );
    expect(saved.kind).toBe('write');
    if (saved.kind === 'write') expect(saved.ok).toBe(true);
    expect(ports.life.events).toHaveLength(1);

    const invalid = await agent.executeTool(
      'note_life_event',
      { kind: 'chat', summary: 'Tipo viejo' },
      event,
    );
    expect(invalid.kind).toBe('write');
    if (invalid.kind === 'write') {
      expect(invalid.ok).toBe(false);
      expect(String(invalid.error)).toMatch(/kind inválido/);
    }
    expect(ports.life.events).toHaveLength(1);

    const dm = await agent.executeTool(
      'note_life_event',
      { kind: 'conversation', summary: 'Algo privado' },
      dmEvent,
    );
    expect(dm.kind).toBe('write');
    if (dm.kind === 'write') {
      expect(dm.ok).toBe(false);
      expect(dm.error).toBe('no se registra lo de un MD');
    }
  });

  it('gestiona actividades: iniciar, unirse, puntuar, listar y cerrar', async () => {
    const { agent } = build();
    const started = await agent.executeTool(
      'start_activity',
      { kind: 'game', title: 'Trivia de música' },
      event,
    );
    expect(started.kind).toBe('write');
    if (started.kind !== 'write' || !started.ok) return;
    const activityId = (started.result as { id: string }).id;

    const joined = await agent.executeTool(
      'update_activity',
      { activityId, join: true, scoreDelta: 5 },
      event,
    );
    expect(joined.kind).toBe('write');
    if (joined.kind === 'write') {
      expect(joined.ok).toBe(true);
      expect((joined.result as { participants: string[] }).participants).toContain(ALEX);
      expect((joined.result as { scores: Record<string, number> }).scores[ALEX]).toBe(5);
    }

    const listed = await agent.executeTool('list_activities', {}, event);
    expect(listed.kind).toBe('read');
    if (listed.kind === 'read') {
      expect((listed.value.activities as unknown[]).length).toBe(1);
    }

    const closed = await agent.executeTool('close_activity', { activityId }, event);
    expect(closed.kind).toBe('write');
    if (closed.kind === 'write') {
      expect(closed.ok).toBe(true);
      expect((closed.result as { status: string }).status).toBe('closed');
    }
  });

  it('rechaza actividades en MD y cuando se supera el tope', async () => {
    const { agent } = build();
    const dm = await agent.executeTool(
      'start_activity',
      { kind: 'plan', title: 'Plan privado' },
      dmEvent,
    );
    expect(dm.kind).toBe('write');
    if (dm.kind === 'write') expect(dm.error).toBe('solo funciona en servidores');

    for (let index = 0; index < 5; index += 1) {
      await agent.executeTool(
        'start_activity',
        { kind: 'challenge', title: `Reto ${index}` },
        event,
      );
    }
    const overflow = await agent.executeTool(
      'start_activity',
      { kind: 'challenge', title: 'Reto de más' },
      event,
    );
    expect(overflow.kind).toBe('write');
    if (overflow.kind === 'write') {
      expect(overflow.ok).toBe(false);
      expect(String(overflow.error)).toMatch(/5 actividades abiertas/);
    }
  });

  it('oculta las herramientas cuando la bandera de vida está apagada', () => {
    const { agent } = build();
    expect(toolNames(agent)).toEqual(
      expect.arrayContaining(['recall_bonds', 'get_opinion', 'get_mood', 'list_activities']),
    );
    expect(allowed(agent, 'start_activity')).toBe(true);

    env.settings.update({ humanity: { life: { enabled: false } } }, 'test');
    const off = toolNames(agent);
    expect(off).not.toContain('recall_bonds');
    expect(off).not.toContain('get_opinion');
    expect(off).not.toContain('get_mood');
    expect(off).not.toContain('list_activities');
    expect(allowed(agent, 'start_activity')).toBe(false);
  });

  it('mantiene la bandera específica de vínculos por separado', () => {
    const { agent } = build();
    env.settings.update({ humanity: { life: { bonds: false } } }, 'test');
    expect(toolNames(agent)).not.toContain('recall_bonds');
    expect(toolNames(agent)).toContain('get_mood');
    expect(allowed(agent, 'start_activity')).toBe(true);
  });
});
