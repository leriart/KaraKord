import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDashboard, type DashboardServer } from '../src/dashboard/server.js';
import { SecretStore } from '../src/security/secrets.js';
import { CapabilityRegistry } from '../src/capabilities/registry.js';
import { HealthService } from '../src/observability/health.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { extractFacts } from '../src/memory/facts.js';
import { JobsRepo } from '../src/scheduler/jobs.js';
import { buildInsights } from '../src/dashboard/operations.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';

let env: TestEnv;
let dashboard: DashboardServer;
let app: FastifyInstance;

afterEach(async () => {
  await dashboard?.stop().catch(() => undefined);
  env?.cleanup();
});

async function setup(): Promise<void> {
  env = createTestEnv();
  const brain = new FakeBrain('Hola.');
  const metrics = new Metrics();
  const cost = new CostService(env.memory, env.settings, metrics);
  const health = new HealthService(brain, env.memory, cost, metrics, logger, {});
  const capabilities = new CapabilityRegistry(env.db, env.memory, logger, metrics);
  const secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
  dashboard = await createDashboard({
    config: env.config,
    db: env.db,
    memory: env.memory,
    settings: env.settings,
    brain,
    cost,
    metrics,
    logger,
    health,
    capabilities,
    secrets,
    startedAt: Date.now(),
    version: 'test',
  });
  app = dashboard.app;
}

interface Login {
  cookie: string;
  csrf: string;
  response: Awaited<ReturnType<FastifyInstance['inject']>>;
}

async function login(username = 'owner', password = 'test-password-123'): Promise<Login> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { username, password },
  });
  const raw = response.headers['set-cookie'];
  const cookieHeader = Array.isArray(raw) ? raw[0] : raw;
  const cookie = (cookieHeader ?? '').split(';')[0] ?? '';
  const body = response.json() as { csrf?: string };
  return { cookie, csrf: body.csrf ?? '', response };
}

function authHeaders(loginResult: Login, csrf = loginResult.csrf): Record<string, string> {
  return { cookie: loginResult.cookie, 'x-csrf-token': csrf };
}

async function createRole(
  owner: Login,
  username: string,
  role: 'viewer' | 'admin',
): Promise<Login> {
  const created = await app.inject({
    method: 'POST',
    url: '/api/users',
    headers: authHeaders(owner),
    payload: { username, password: 'role-password-123', role },
  });
  expect(created.statusCode).toBe(201);
  return login(username, 'role-password-123');
}

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

describe('dashboard: control de pausa', () => {
  it('expone y cambia la pausa global con rol admin y CSRF', async () => {
    await setup();
    const anonymous = await app.inject({ method: 'GET', url: '/api/control' });
    expect(anonymous.statusCode).toBe(401);

    const owner = await login();
    const viewer = await createRole(owner, 'viewer-control', 'viewer');
    const admin = await createRole(owner, 'admin-control', 'admin');

    const initial = await app.inject({
      method: 'GET',
      url: '/api/control',
      headers: { cookie: viewer.cookie },
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ paused: false });

    const viewerDenied = await app.inject({
      method: 'POST',
      url: '/api/control/pause',
      headers: authHeaders(viewer),
      payload: { paused: true },
    });
    expect(viewerDenied.statusCode).toBe(403);

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/control/pause',
      headers: { cookie: owner.cookie },
      payload: { paused: true },
    });
    expect(noCsrf.statusCode).toBe(403);

    const paused = await app.inject({
      method: 'POST',
      url: '/api/control/pause',
      headers: authHeaders(admin),
      payload: { paused: true },
    });
    expect(paused.statusCode).toBe(200);
    expect(paused.json()).toEqual({ paused: true });
    expect(env.settings.get().behavior.paused).toBe(true);

    const overview = await app.inject({
      method: 'GET',
      url: '/api/overview',
      headers: { cookie: owner.cookie },
    });
    expect(overview.json()).toMatchObject({ paused: true });

    const control = await app.inject({
      method: 'GET',
      url: '/api/control',
      headers: { cookie: owner.cookie },
    });
    expect(control.json()).toEqual({ paused: true });
    expect(
      env.memory
        .listAudit(20)
        .some(
          (entry) =>
            entry.action === 'control.pause' &&
            (entry.detail as { paused?: boolean } | undefined)?.paused === true,
        ),
    ).toBe(true);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/control/pause',
      headers: authHeaders(owner),
      payload: { paused: 'si' },
    });
    expect(invalid.statusCode).toBe(400);
  });
});

describe('dashboard: tareas programadas', () => {
  it('lista, cancela y reintenta jobs sin filtrar el payload', async () => {
    await setup();
    const owner = await login();
    const viewer = await createRole(owner, 'viewer-jobs', 'viewer');
    const repo = new JobsRepo(env.db);

    const pending = repo.add({
      type: 'reminder',
      runAt: Date.now() + 60_000,
      payload: { text: 'recordar comprar pan', secret: 'NO-DEBERIA-SALIR', channelId: 'c1' },
    });
    const failed = repo.add({
      type: 'initiative',
      runAt: Date.now(),
      payload: { goal: 'iniciar una charla', token: 'TAMPOCO-DEBERIA-SALIR' },
    });
    repo.claim(failed.id);
    repo.fail(failed.id, 'fallo de prueba', { maxAttempts: 1 });
    const cancelled = repo.add({
      type: 'reminder',
      runAt: Date.now() + 30_000,
      payload: { text: 'ya cancelado' },
    });
    repo.cancel(cancelled.id);
    const done = repo.add({
      type: 'summary',
      runAt: Date.now(),
      payload: { channelId: 'c1' },
    });
    repo.claim(done.id);
    repo.complete(done.id);

    const anonymous = await app.inject({ method: 'GET', url: '/api/jobs' });
    expect(anonymous.statusCode).toBe(401);
    const viewerList = await app.inject({
      method: 'GET',
      url: '/api/jobs',
      headers: { cookie: viewer.cookie },
    });
    expect(viewerList.statusCode).toBe(403);

    const listed = await app.inject({
      method: 'GET',
      url: '/api/jobs?limit=10',
      headers: { cookie: owner.cookie },
    });
    expect(listed.statusCode).toBe(200);
    const body = listed.json() as {
      jobs: Array<Record<string, unknown>>;
      counts: Record<string, number>;
    };
    expect(body.counts).toEqual({ pending: 1, running: 0, done: 1, failed: 1, cancelled: 1 });
    expect(body.jobs).toHaveLength(4);
    expect(body.jobs.find((job) => job.id === pending.id)).toMatchObject({
      id: pending.id,
      type: 'reminder',
      status: 'pending',
      summary: 'recordar comprar pan',
    });
    expect(body.jobs.find((job) => job.id === failed.id)).toMatchObject({
      type: 'initiative',
      status: 'failed',
      summary: 'iniciar una charla',
    });
    // El payload completo no se expone en ninguna parte de la respuesta.
    expect(listed.body).not.toContain('NO-DEBERIA-SALIR');
    expect(listed.body).not.toContain('TAMPOCO-DEBERIA-SALIR');
    expect(listed.body).not.toContain('"payload"');
    expect(body.jobs.every((job) => !('payload' in job))).toBe(true);

    const onlyFailed = await app.inject({
      method: 'GET',
      url: '/api/jobs?status=failed',
      headers: { cookie: owner.cookie },
    });
    expect(onlyFailed.statusCode).toBe(200);
    expect((onlyFailed.json() as { jobs: Array<{ id: string }> }).jobs.map((job) => job.id)).toEqual([
      failed.id,
    ]);

    for (const url of ['/api/jobs?status=bogus', '/api/jobs?limit=0', '/api/jobs?limit=999']) {
      const invalid = await app.inject({ method: 'GET', url, headers: { cookie: owner.cookie } });
      expect(invalid.statusCode, url).toBe(400);
    }

    const noCsrf = await app.inject({
      method: 'POST',
      url: `/api/jobs/${pending.id}/cancel`,
      headers: { cookie: owner.cookie },
    });
    expect(noCsrf.statusCode).toBe(403);
    const viewerCancel = await app.inject({
      method: 'POST',
      url: `/api/jobs/${pending.id}/cancel`,
      headers: authHeaders(viewer),
    });
    expect(viewerCancel.statusCode).toBe(403);

    const cancelledOk = await app.inject({
      method: 'POST',
      url: `/api/jobs/${pending.id}/cancel`,
      headers: authHeaders(owner),
    });
    expect(cancelledOk.statusCode).toBe(200);
    expect(cancelledOk.json()).toEqual({ ok: true });
    expect(repo.get(pending.id)?.status).toBe('cancelled');
    expect(
      env.memory.listAudit(20).some((entry) => entry.action === 'jobs.cancel' && entry.target === pending.id),
    ).toBe(true);

    const again = await app.inject({
      method: 'POST',
      url: `/api/jobs/${pending.id}/cancel`,
      headers: authHeaders(owner),
    });
    expect(again.statusCode).toBe(404);
    const missing = await app.inject({
      method: 'POST',
      url: '/api/jobs/no-existe/cancel',
      headers: authHeaders(owner),
    });
    expect(missing.statusCode).toBe(404);

    const retryNoCsrf = await app.inject({
      method: 'POST',
      url: `/api/jobs/${failed.id}/retry`,
      headers: { cookie: owner.cookie },
    });
    expect(retryNoCsrf.statusCode).toBe(403);
    const retried = await app.inject({
      method: 'POST',
      url: `/api/jobs/${failed.id}/retry`,
      headers: authHeaders(owner),
    });
    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toEqual({ ok: true });
    const retriedJob = repo.get(failed.id);
    expect(retriedJob?.status).toBe('pending');
    expect(retriedJob?.attempts).toBe(0);
    expect(retriedJob?.lastError).toBeUndefined();
    expect(retriedJob?.runAt).toBeGreaterThanOrEqual(Date.now() - 1_000);
    expect(
      env.memory.listAudit(20).some((entry) => entry.action === 'jobs.retry' && entry.target === failed.id),
    ).toBe(true);

    const notApplicable = await app.inject({
      method: 'POST',
      url: `/api/jobs/${done.id}/retry`,
      headers: authHeaders(owner),
    });
    expect(notApplicable.statusCode).toBe(404);

    // Un job atascado en `running` también se puede cancelar desde el panel.
    const stuck = repo.add({
      type: 'agent.intent',
      runAt: Date.now() - 1_000,
      payload: { goal: 'atascado' },
    });
    repo.claim(stuck.id);
    const cancelRunning = await app.inject({
      method: 'POST',
      url: `/api/jobs/${stuck.id}/cancel`,
      headers: authHeaders(owner),
    });
    expect(cancelRunning.statusCode).toBe(200);
    expect(repo.get(stuck.id)?.status).toBe('cancelled');
  });
});

describe('dashboard: histórico', () => {
  it('agrega serie diaria, totales y canales por guild', async () => {
    await setup();
    const owner = await login();
    const now = Date.now();
    const yesterday = now - 86_400_000;
    env.memory.ensureChannel('c1', 'g1', 'general');
    env.memory.ensureChannel('c2', 'g2', 'otros');
    env.memory.recordMessage({
      id: 'h1', channelId: 'c1', guildId: 'g1', userId: 'u1', authorName: 'Alex',
      role: 'user', content: 'hola', createdAt: now,
    });
    env.memory.recordMessage({
      id: 'h2', channelId: 'c1', guildId: 'g1', userId: 'bot', authorName: 'Kara',
      role: 'assistant', content: 'hola Alex', createdAt: now,
    });
    env.memory.recordMessage({
      id: 'h3', channelId: 'c1', guildId: 'g1', userId: 'u1', authorName: 'Alex',
      role: 'user', content: 'ayer', createdAt: yesterday,
    });
    env.memory.recordMessage({
      id: 'h4', channelId: 'c2', guildId: 'g2', userId: 'u2', authorName: 'Bea',
      role: 'user', content: 'otro guild', createdAt: now,
    });
    env.memory.recordCost({ channelId: 'c1', kind: 'test', costCents: 12, createdAt: now });
    env.memory.recordCost({ channelId: 'c2', kind: 'test', costCents: 5, createdAt: now });

    expect((await app.inject({ method: 'GET', url: '/api/insights' })).statusCode).toBe(401);

    const scoped = await app.inject({
      method: 'GET',
      url: '/api/insights?days=7&guildId=g1',
      headers: { cookie: owner.cookie },
    });
    expect(scoped.statusCode).toBe(200);
    const body = scoped.json() as {
      days: number;
      series: Array<{ day: string; messages: number; replies: number; costCents: number }>;
      totals: { messages: number; replies: number; costCents: number };
      topChannels: Array<{ channelId: string; name: string; messages: number }>;
    };
    expect(body.days).toBe(7);
    expect(body.series).toHaveLength(7);
    expect(body.series.map((point) => point.day)).toEqual(
      [...new Set(body.series.map((point) => point.day))],
    );
    expect(body.series[body.series.length - 1]).toEqual({
      day: utcDay(now),
      messages: 1,
      replies: 1,
      costCents: 12,
    });
    expect(body.series.find((point) => point.day === utcDay(yesterday))).toMatchObject({
      messages: 1,
      replies: 0,
      costCents: 0,
    });
    expect(body.totals).toEqual({ messages: 2, replies: 1, costCents: 12 });
    expect(body.topChannels).toEqual([{ channelId: 'c1', name: 'general', messages: 2 }]);

    const all = await app.inject({
      method: 'GET',
      url: '/api/insights?days=7',
      headers: { cookie: owner.cookie },
    });
    expect(all.json()).toMatchObject({
      totals: { messages: 3, replies: 1, costCents: 17 },
      topChannels: expect.arrayContaining([
        { channelId: 'c1', name: 'general', messages: 2 },
        { channelId: 'c2', name: 'otros', messages: 1 },
      ]),
    });

    for (const url of ['/api/insights?days=0', '/api/insights?days=91', '/api/insights?days=abc']) {
      const invalid = await app.inject({ method: 'GET', url, headers: { cookie: owner.cookie } });
      expect(invalid.statusCode, url).toBe(400);
    }
  });

  it('agrupa por el día local de la zona del bot, no por UTC', () => {
    env = createTestEnv();
    // 02:30Z del 4 dic es todavía el 3 dic en Ciudad de México.
    env.memory.recordMessage({
      id: 'tz1', channelId: 'c1', guildId: 'g1', userId: 'u1', authorName: 'Alex',
      role: 'user', content: 'noche', createdAt: Date.parse('2026-12-04T02:30:00Z'),
    });
    env.memory.recordMessage({
      id: 'tz2', channelId: 'c1', guildId: 'g1', userId: 'u1', authorName: 'Alex',
      role: 'user', content: 'madrugada', createdAt: Date.parse('2026-12-04T07:00:00Z'),
    });
    const insights = buildInsights(env.db, {
      days: 3,
      now: Date.parse('2026-12-04T18:00:00Z'),
      timezone: 'America/Mexico_City',
    });
    expect(insights.series.find((point) => point.day === '2026-12-03')?.messages).toBe(1);
    expect(insights.series.find((point) => point.day === '2026-12-04')?.messages).toBe(1);
    expect(insights.totals.messages).toBe(2);
  });
});

describe('dashboard: privacidad y consentimiento', () => {
  async function seedUser(): Promise<void> {
    env.memory.ensureUser('u1', 'Alex', 'Alexito');
    env.memory.ensureChannel('c1', 'g1', 'general');
    env.memory.recordMessage({
      id: 'p1', channelId: 'c1', guildId: 'g1', userId: 'u1', authorName: 'Alex',
      role: 'user', content: 'hola',
    });
    await env.memory.saveFacts('u1', extractFacts('me llamo Alex'), {
      scope: 'guild',
      channelId: 'c1',
      subjectName: 'Alex',
    });
    env.social.upsertProfile({
      userId: 'u1',
      guildId: 'g1',
      notes: 'cosas privadas',
      dmConsent: true,
      proactiveConsent: false,
      memoryConsent: true,
    });
    env.social.addCommitment({ userId: 'u1', guildId: 'g1', description: 'recordar algo' });
    env.social.upsertRelationship({ userId: 'u1', guildId: 'g1', warmth: 0.8 });
  }

  it('consulta el perfil y sus contadores con permisos de admin', async () => {
    await setup();
    const owner = await login();
    const viewer = await createRole(owner, 'viewer-privacy', 'viewer');
    const admin = await createRole(owner, 'admin-privacy', 'admin');
    await seedUser();

    expect(
      (await app.inject({ method: 'GET', url: '/api/privacy/users/u1' })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/privacy/users/u1',
          headers: { cookie: viewer.cookie },
        })
      ).statusCode,
    ).toBe(403);

    const facts = env.memory.listFacts({ userId: 'u1', includeExpired: true }).length;
    const profile = await app.inject({
      method: 'GET',
      url: '/api/privacy/users/u1?guildId=g1',
      headers: { cookie: admin.cookie },
    });
    expect(profile.statusCode).toBe(200);
    expect(profile.json()).toMatchObject({
      userId: 'u1',
      username: 'Alex',
      displayName: 'Alexito',
      consent: { memory: true, dm: true, proactive: false },
      counts: { messages: 1, facts, commitments: 1 },
      lastSeen: expect.any(Number),
    });

    const scoped = await app.inject({
      method: 'GET',
      url: '/api/privacy/users/u1?guildId=g1',
      headers: { cookie: owner.cookie },
    });
    expect(scoped.json()).toMatchObject({ counts: { messages: 1, commitments: 1 } });
    const otherGuild = await app.inject({
      method: 'GET',
      url: '/api/privacy/users/u1?guildId=g2',
      headers: { cookie: owner.cookie },
    });
    // El consentimiento de un servidor no se hereda en otro.
    expect(otherGuild.json()).toMatchObject({
      consent: { memory: true, dm: false, proactive: false },
      counts: { messages: 0, facts: 0, commitments: 0 },
    });

    const missing = await app.inject({
      method: 'GET',
      url: '/api/privacy/users/desconocido',
      headers: { cookie: owner.cookie },
    });
    expect(missing.statusCode).toBe(404);
    const invalid = await app.inject({
      method: 'GET',
      url: '/api/privacy/users/u1?guildId=',
      headers: { cookie: owner.cookie },
    });
    expect(invalid.statusCode).toBe(200);
  });

  it('actualiza el consentimiento con UPSERT, auditoría y CSRF', async () => {
    await setup();
    const owner = await login();
    const viewer = await createRole(owner, 'viewer-consent', 'viewer');
    const admin = await createRole(owner, 'admin-consent', 'admin');
    await seedUser();

    const noCsrf = await app.inject({
      method: 'PUT',
      url: '/api/privacy/users/u1/consent',
      headers: { cookie: owner.cookie },
      payload: { dm: false },
    });
    expect(noCsrf.statusCode).toBe(403);
    const viewerDenied = await app.inject({
      method: 'PUT',
      url: '/api/privacy/users/u1/consent',
      headers: authHeaders(viewer),
      payload: { dm: false },
    });
    expect(viewerDenied.statusCode).toBe(403);

    const updated = await app.inject({
      method: 'PUT',
      url: '/api/privacy/users/u1/consent',
      headers: authHeaders(admin),
      payload: { guildId: 'g1', dm: false, proactive: true },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual({
      consent: { memory: true, dm: false, proactive: true },
    });
    expect(env.social.getProfile('u1', 'g1')).toMatchObject({
      memoryConsent: true,
      dmConsent: false,
      proactiveConsent: true,
      notes: 'cosas privadas',
    });
    expect(
      env.memory
        .listAudit(20)
        .some((entry) => entry.action === 'privacy.consent.update' && entry.target === 'u1'),
    ).toBe(true);

    const created = await app.inject({
      method: 'PUT',
      url: '/api/privacy/users/u1/consent',
      headers: authHeaders(owner),
      payload: { guildId: 'g2', memory: false, dm: true },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toEqual({
      consent: { memory: false, dm: true, proactive: false },
    });
    expect(env.social.getProfile('u1', 'g2')).toMatchObject({
      memoryConsent: false,
      dmConsent: true,
    });

    const missing = await app.inject({
      method: 'PUT',
      url: '/api/privacy/users/desconocido/consent',
      headers: authHeaders(owner),
      payload: { dm: true },
    });
    expect(missing.statusCode).toBe(404);
    const invalid = await app.inject({
      method: 'PUT',
      url: '/api/privacy/users/u1/consent',
      headers: authHeaders(owner),
      payload: { memory: 'si' },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('exporta solo los datos del usuario para owner con cabeceras de descarga', async () => {
    await setup();
    const owner = await login();
    const admin = await createRole(owner, 'admin-export', 'admin');
    await seedUser();

    expect(
      (await app.inject({ method: 'GET', url: '/api/privacy/users/u1/export' })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/privacy/users/u1/export',
          headers: { cookie: admin.cookie },
        })
      ).statusCode,
    ).toBe(403);

    const exported = await app.inject({
      method: 'GET',
      url: '/api/privacy/users/u1/export',
      headers: { cookie: owner.cookie },
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.headers['content-type']).toContain('application/json');
    expect(exported.headers['content-disposition']).toBe(
      'attachment; filename="karakord-user-u1.json"',
    );
    expect(exported.headers['cache-control']).toBe('no-store');
    const body = exported.json() as {
      user: { id: string; username: string };
      profiles: Array<{ guildId: string; memoryConsent: boolean }>;
      facts: Array<{ subjectId: string }>;
      commitments: Array<{ userId: string }>;
      relationships: Array<{ userId: string }>;
      exportedAt: string;
    };
    expect(body.user).toMatchObject({ id: 'u1', username: 'Alex' });
    expect(body.profiles).toEqual([
      expect.objectContaining({ guildId: 'g1', memoryConsent: true }),
    ]);
    expect(body.facts.length).toBeGreaterThan(0);
    expect(body.facts.every((fact) => fact.subjectId === 'u1')).toBe(true);
    expect(body.commitments.every((commitment) => commitment.userId === 'u1')).toBe(true);
    expect(body.relationships.every((relationship) => relationship.userId === 'u1')).toBe(true);
    expect(new Date(body.exportedAt).toISOString()).toBe(body.exportedAt);
    expect(exported.body).not.toContain('password');
    expect(
      env.memory.listAudit(20).some((entry) => entry.action === 'privacy.export' && entry.target === 'u1'),
    ).toBe(true);

    const missing = await app.inject({
      method: 'GET',
      url: '/api/privacy/users/desconocido/export',
      headers: { cookie: owner.cookie },
    });
    expect(missing.statusCode).toBe(404);
  });
});

describe('dashboard: auditoría filtrada', () => {
  it('filtra por actor, acción, texto y rango sin cambiar la forma', async () => {
    await setup();
    const owner = await login();
    const viewer = await createRole(owner, 'viewer-audit', 'viewer');
    env.memory.audit({
      actor: 'alice', action: 'alpha.one', target: 't1', detail: { x: 1 }, createdAt: 1_000,
    });
    env.memory.audit({
      actor: 'bob', action: 'beta.two', target: 'alpha-target', createdAt: 2_000,
    });
    env.memory.audit({
      actor: 'carol', action: 'gamma.three', target: 't3', createdAt: 3_000,
    });

    expect((await app.inject({ method: 'GET', url: '/api/audit' })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/audit',
          headers: { cookie: viewer.cookie },
        })
      ).statusCode,
    ).toBe(403);

    const unfiltered = await app.inject({
      method: 'GET',
      url: '/api/audit',
      headers: { cookie: owner.cookie },
    });
    expect(unfiltered.statusCode).toBe(200);
    const unfilteredBody = unfiltered.json() as { audit: Array<{ action: string }> };
    expect(unfilteredBody.audit.length).toBeGreaterThanOrEqual(4);
    expect(unfilteredBody.audit.map((entry) => entry.action)).toContain('gamma.three');

    const byActor = await app.inject({
      method: 'GET',
      url: '/api/audit?actor=alice',
      headers: { cookie: owner.cookie },
    });
    expect(byActor.json()).toMatchObject({
      audit: [expect.objectContaining({ actor: 'alice', action: 'alpha.one', detail: { x: 1 } })],
    });

    const byAction = await app.inject({
      method: 'GET',
      url: '/api/audit?action=beta.two',
      headers: { cookie: owner.cookie },
    });
    expect((byAction.json() as { audit: unknown[] }).audit).toHaveLength(1);

    const byText = await app.inject({
      method: 'GET',
      url: '/api/audit?q=alpha',
      headers: { cookie: owner.cookie },
    });
    const textBody = byText.json() as { audit: Array<{ action: string; target?: string }> };
    expect(textBody.audit).toHaveLength(2);
    expect(textBody.audit.map((entry) => entry.action).sort()).toEqual(['alpha.one', 'beta.two']);

    const byRange = await app.inject({
      method: 'GET',
      url: '/api/audit?since=1500&until=2500',
      headers: { cookie: owner.cookie },
    });
    expect(byRange.json()).toMatchObject({
      audit: [expect.objectContaining({ actor: 'bob', action: 'beta.two' })],
    });

    const limited = await app.inject({
      method: 'GET',
      url: '/api/audit?limit=2',
      headers: { cookie: owner.cookie },
    });
    expect((limited.json() as { audit: unknown[] }).audit).toHaveLength(2);

    const literalWildcard = await app.inject({
      method: 'GET',
      url: '/api/audit?q=%25',
      headers: { cookie: owner.cookie },
    });
    expect((literalWildcard.json() as { audit: unknown[] }).audit).toHaveLength(0);

    for (const url of ['/api/audit?limit=0', '/api/audit?since=abc']) {
      const invalid = await app.inject({ method: 'GET', url, headers: { cookie: owner.cookie } });
      expect(invalid.statusCode, url).toBe(400);
    }
  });
});
