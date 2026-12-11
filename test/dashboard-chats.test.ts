import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDashboard, type DashboardServer } from '../src/dashboard/server.js';
import { SecretStore } from '../src/security/secrets.js';
import { CapabilityRegistry } from '../src/capabilities/registry.js';
import { HealthService } from '../src/observability/health.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { classifyFailure, replaceMentions } from '../src/dashboard/chats.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';

let env: TestEnv;
let dashboard: DashboardServer;
let app: FastifyInstance;

afterEach(async () => {
  await dashboard?.stop().catch(() => undefined);
  env?.cleanup();
});

const GUILD_CHANNEL = '800000000000000001';
const DM_CHANNEL = '800000000000000002';
const ANA = '700000000000000001';
const BOT = '700000000000000009';
const NOW = Date.now();

async function setup(): Promise<{ cookie: string }> {
  env = createTestEnv();
  const brain = new FakeBrain('ok');
  const metrics = new Metrics();
  const cost = new CostService(env.memory, env.settings, metrics);
  dashboard = await createDashboard({
    config: env.config,
    db: env.db,
    memory: env.memory,
    settings: env.settings,
    brain,
    cost,
    metrics,
    logger,
    health: new HealthService(brain, env.memory, cost, metrics, logger, {}),
    capabilities: new CapabilityRegistry(env.db, env.memory, logger, metrics),
    secrets: new SecretStore({ db: env.db, file: `${env.dir}/secret.key` }),
    startedAt: Date.now(),
    version: 'test',
  });
  app = dashboard.app;
  const response = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { username: 'owner', password: 'test-password-123' },
  });
  const raw = response.headers['set-cookie'];
  const header = Array.isArray(raw) ? raw[0] : raw;
  return { cookie: (header ?? '').split(';')[0] ?? '' };
}

function seed(): void {
  env.memory.ensureUser(ANA, 'ana', 'Ana');
  env.memory.ensureChannel(GUILD_CHANNEL, '600000000000000001', 'general');
  env.memory.ensureDmChannel(DM_CHANNEL, 'ana');
  env.memory.recordMessage({
    id: '900000000000000001',
    channelId: GUILD_CHANNEL,
    guildId: '600000000000000001',
    userId: ANA,
    authorName: 'Ana',
    role: 'user',
    content: 'Hola bot, mira el canal <#800000000000000001>',
    createdAt: NOW - 60_000,
  });
  env.memory.recordMessage({
    id: '900000000000000002',
    channelId: GUILD_CHANNEL,
    guildId: '600000000000000001',
    userId: BOT,
    authorName: 'Neisa',
    role: 'assistant',
    content: `Hola <@${ANA}>, ya lo vi`,
    createdAt: NOW - 30_000,
    replyToId: '900000000000000001',
  });
  env.memory.recordMessage({
    id: '900000000000000003',
    channelId: DM_CHANNEL,
    userId: ANA,
    authorName: 'Ana',
    role: 'user',
    content: 'Te cuento un secreto por privado',
    createdAt: NOW - 20_000,
    isDm: true,
  });
}

describe('dashboard: chats', () => {
  it('resuelve menciones, cita la respuesta y marca la entrega del bot', async () => {
    const { cookie } = await setup();
    seed();
    env.memory.audit({ actor: 'Neisa', action: 'agent.send_message', target: '900000000000000002', detail: { ok: true } });
    const response = await app.inject({ method: 'GET', url: `/api/chats/${GUILD_CHANNEL}`, headers: { cookie } });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { messages: Array<Record<string, any>> };
    const first = body.messages.find((m) => m.id === '900000000000000001');
    const reply = body.messages.find((m) => m.id === '900000000000000002');
    expect(first?.body).toContain('#general');
    expect(reply?.body).toContain('@Ana');
    expect(reply?.replyTo).toMatchObject({ id: '900000000000000001', author: 'Ana', found: true });
    expect(reply?.replyTo.preview).toContain('Hola bot');
    expect(reply?.delivery).toEqual({ status: 'delivered', via: 'send_message' });
    expect(first?.delivery).toBeUndefined();
  });

  it('devuelve el nombre del bot junto a la lista de chats', async () => {
    const { cookie } = await setup();
    seed();
    const response = await app.inject({ method: 'GET', url: '/api/chats', headers: { cookie } });
    const body = response.json() as { botName: string; chats: unknown[] };
    expect(body.botName).toBe(env.settings.get().identity.name);
    expect(body.chats).toHaveLength(2);
  });

  it('indica si el mensaje citado ya no existe', async () => {
    const { cookie } = await setup();
    seed();
    env.db.prepare('DELETE FROM messages WHERE id = ?').run('900000000000000001');
    const response = await app.inject({ method: 'GET', url: `/api/chats/${GUILD_CHANNEL}`, headers: { cookie } });
    const body = response.json() as { messages: Array<Record<string, any>> };
    expect(body.messages[0]?.replyTo).toMatchObject({ found: false });
  });

  it('distingue envíos fallidos de bloqueados', async () => {
    const { cookie } = await setup();
    seed();
    env.memory.audit({ actor: 'Neisa', action: 'agent.send_message', target: GUILD_CHANNEL, detail: { ok: false, error: 'límite de acciones por hora' } });
    env.memory.audit({ actor: 'Neisa', action: 'agent.send_message', target: GUILD_CHANNEL, detail: { ok: false, error: 'Missing Permissions' } });
    const response = await app.inject({ method: 'GET', url: `/api/chats/${GUILD_CHANNEL}`, headers: { cookie } });
    const body = response.json() as { failures: Array<{ status: string; error: string }> };
    expect(body.failures.map((item) => item.status).sort()).toEqual(['blocked', 'failed']);
  });

  it('busca texto entre todos los chats y filtra por MD', async () => {
    const { cookie } = await setup();
    seed();
    const all = await app.inject({ method: 'GET', url: '/api/chats/search?q=hola', headers: { cookie } });
    const hits = (all.json() as { results: Array<{ id: string; channelName: string }> }).results;
    expect(hits.map((hit) => hit.id).sort()).toEqual(['900000000000000001', '900000000000000002']);
    expect(hits[0]?.channelName).toBe('general');
    const dm = await app.inject({ method: 'GET', url: '/api/chats/search?q=secreto&dmOnly=true', headers: { cookie } });
    expect((dm.json() as { results: unknown[] }).results).toHaveLength(1);
    const none = await app.inject({ method: 'GET', url: '/api/chats/search?q=secreto&guildId=600000000000000001', headers: { cookie } });
    expect((none.json() as { results: unknown[] }).results).toHaveLength(0);
    const short = await app.inject({ method: 'GET', url: '/api/chats/search?q=a', headers: { cookie } });
    expect(short.statusCode).toBe(400);
  });

  it('busca literal: % y _ no son comodines', async () => {
    const { cookie } = await setup();
    seed();
    const response = await app.inject({ method: 'GET', url: '/api/chats/search?q=%25%25', headers: { cookie } });
    expect((response.json() as { results: unknown[] }).results).toHaveLength(0);
  });

  it('exporta un chat a texto y a JSON y lo audita', async () => {
    const { cookie } = await setup();
    seed();
    const txt = await app.inject({ method: 'GET', url: `/api/chats/${GUILD_CHANNEL}/export`, headers: { cookie } });
    expect(txt.statusCode).toBe(200);
    expect(txt.headers['content-disposition']).toContain('.txt');
    expect(txt.body).toContain('Ana: Hola bot');
    expect(txt.body).toContain('↩ Ana: Hola bot');
    const json = await app.inject({ method: 'GET', url: `/api/chats/${GUILD_CHANNEL}/export?format=json`, headers: { cookie } });
    const parsed = json.json() as { messages: Array<{ author: string; text: string }> };
    expect(parsed.messages).toHaveLength(2);
    expect(parsed.messages[1]?.author).toBe(env.settings.get().identity.name);
    expect(env.memory.listAudit(20).some((row) => row.action === 'chats.export')).toBe(true);
  });

  it('exige sesión para exportar, buscar y ver la actividad', async () => {
    await setup();
    for (const url of ['/api/chats/search?q=hola', `/api/chats/${GUILD_CHANNEL}/export`, '/api/activity']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(401);
    }
  });

  it('lista la actividad del bot con categoría y estado', async () => {
    const { cookie } = await setup();
    seed();
    env.memory.audit({ actor: 'Neisa', action: 'agent.send_dm', target: '900000000000000003', detail: { ok: true } });
    env.memory.audit({ actor: 'Neisa', action: 'reaction.add', target: GUILD_CHANNEL, detail: { ok: true } });
    env.memory.audit({ actor: 'Neisa', action: 'voice.join', target: GUILD_CHANNEL, detail: { ok: true } });
    env.memory.audit({ actor: 'Neisa', action: 'agent.send_message', target: GUILD_CHANNEL, detail: { ok: false, error: 'bloqueado por consentimiento' } });
    env.memory.audit({ actor: 'owner', action: 'voice.test', detail: {} });
    env.memory.audit({ actor: 'owner', action: 'settings.update', detail: {} });
    const response = await app.inject({ method: 'GET', url: '/api/activity', headers: { cookie } });
    const data = response.json() as { entries: Array<{ category: string; status: string; action: string; targetName?: string }>; counts: Record<string, number> };
    expect(data.entries.map((entry) => entry.action)).not.toContain('test');
    expect(data.entries.map((entry) => entry.action)).not.toContain('settings.update');
    expect(data.counts).toMatchObject({ dm: 1, reaction: 1, voice: 1, message: 1 });
    expect(data.entries.find((entry) => entry.action === 'send_message')).toMatchObject({ status: 'blocked', targetName: 'general' });
    const dm = data.entries.find((entry) => entry.action === 'send_dm');
    expect(dm).toMatchObject({ target: DM_CHANNEL, targetName: 'ana' });
    const blocked = await app.inject({ method: 'GET', url: '/api/activity?status=blocked&category=message', headers: { cookie } });
    expect((blocked.json() as { entries: unknown[] }).entries).toHaveLength(1);
  });
});

describe('dashboard: whitelist de MD', () => {
  it('añade, detecta duplicados, rechaza IDs inválidos y avisa al quitar uno ausente', async () => {
    const { cookie } = await setup();
    const login = await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'owner', password: 'test-password-123' } });
    const raw = login.headers['set-cookie'];
    const sessionCookie = ((Array.isArray(raw) ? raw[0] : raw) ?? '').split(';')[0] ?? cookie;
    const csrf = (login.json() as { csrf: string }).csrf;
    const headers = { cookie: sessionCookie, 'x-csrf-token': csrf };
    const id = '700000000000000123';
    const first = await app.inject({ method: 'POST', url: '/api/dms/allow', headers, payload: { userId: id } });
    expect(first.json()).toMatchObject({ ok: true, alreadyAllowed: false });
    const again = await app.inject({ method: 'POST', url: '/api/dms/allow', headers, payload: { userId: id } });
    expect(again.json()).toMatchObject({ ok: true, alreadyAllowed: true });
    expect(env.settings.get().access.dmWhitelist.filter((item) => item === id)).toHaveLength(1);
    const bad = await app.inject({ method: 'POST', url: '/api/dms/allow', headers, payload: { userId: 'abc' } });
    expect(bad.statusCode).toBe(400);
    expect((bad.json() as { error: string }).error).toContain('10 y 25 dígitos');
    const removed = await app.inject({ method: 'DELETE', url: `/api/dms/allow/${id}`, headers });
    expect(removed.statusCode).toBe(200);
    const missing = await app.inject({ method: 'DELETE', url: `/api/dms/allow/${id}`, headers });
    expect(missing.statusCode).toBe(404);
  });
});

describe('dashboard: utilidades de chats', () => {
  it('reemplaza menciones sin romper el texto', () => {
    const text = replaceMentions('<@1234567890> y <@&1234567891> en <#1234567892> <@!1234567890>', {
      users: new Map([['1234567890', 'Ana']]),
      channels: new Map(),
    });
    expect(text).toBe('@Ana y @rol en #canal @Ana');
  });
  it('clasifica bloqueos y fallos', () => {
    expect(classifyFailure('desactivado por el owner')).toBe('blocked');
    expect(classifyFailure('Missing Access')).toBe('failed');
  });
});
