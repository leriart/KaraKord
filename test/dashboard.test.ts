import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Client } from 'discord.js';
import { createDashboard, HEALTH_READY_GRACE_MS, type DashboardServer } from '../src/dashboard/server.js';
import { SecretStore } from '../src/security/secrets.js';
import { totp } from '../src/security/totp.js';
import { CapabilityRegistry } from '../src/capabilities/registry.js';
import { HealthService } from '../src/observability/health.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { extractFacts } from '../src/memory/facts.js';
import { HumanStateService } from '../src/human/state.js';
import { JobsRepo } from '../src/scheduler/jobs.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';

let env: TestEnv;
let dashboard: DashboardServer;
let app: FastifyInstance;

afterEach(async () => {
  await dashboard?.stop().catch(() => undefined);
  env?.cleanup();
});

async function setup(
  overrides: Record<string, string> = {},
  options: { judgeBrain?: FakeBrain; client?: Client; startedAt?: number } = {},
): Promise<void> {
  env = createTestEnv(overrides);
  const brain = new FakeBrain('Hola desde el playground.');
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
    judgeBrain: options.judgeBrain,
    cost,
    metrics,
    logger,
    health,
    capabilities,
    secrets,
    ...(options.client ? { client: options.client } : {}),
    startedAt: options.startedAt ?? Date.now(),
    version: 'test',
  });
  app = dashboard.app;
}

interface Login {
  cookie: string;
  csrf: string;
  response: Awaited<ReturnType<FastifyInstance['inject']>>;
}

async function login(
  username = 'owner',
  password = 'test-password-123',
  code?: string,
): Promise<Login> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/login',
    payload: { username, password, code },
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

describe('dashboard', () => {
  it('expone el rol viewer en la interfaz de usuarios', async () => {
    await setup();
    const owner = await login();
    const index = await app.inject({ method: 'GET', url: '/app.js' });
    expect(index.body).toContain('<option value="viewer">viewer</option>');
  });

  it('sirve la interfaz y el healthcheck', async () => {
    await setup();
    const index = await app.inject({ method: 'GET', url: '/' });
    expect(index.statusCode).toBe(200);
    expect(index.body).toContain('KaraKord');
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ ok: true });
  });

  it('rechaza credenciales invalidas y acepta al owner', async () => {
    await setup();
    const bad = await login('owner', 'incorrecta');
    expect(bad.response.statusCode).toBe(401);
    const good = await login();
    expect(good.response.statusCode).toBe(200);
    expect(good.cookie).toContain('karakord_session');
    expect(good.csrf.length).toBeGreaterThan(10);
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: good.cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ user: { username: 'owner', role: 'owner' } });
  });

  it('protege mutaciones con CSRF y roles', async () => {
    await setup();
    const owner = await login();
    const noCsrf = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie: owner.cookie },
      payload: { participation: { contextualReplies: true } },
    });
    expect(noCsrf.statusCode).toBe(403);
    const badCsrf = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: authHeaders(owner, 'malo'),
      payload: { participation: { contextualReplies: true } },
    });
    expect(badCsrf.statusCode).toBe(403);
    const ok = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: authHeaders(owner),
      payload: {
        participation: { replyCooldownMs: 12_345, contextualReplies: false },
        behavior: {
          reactionsEnabled: false,
          stickersEnabled: false,
          gifsEnabled: true,
          memesEnabled: false,
        },
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(env.settings.get().participation.replyCooldownMs).toBe(12_345);
    expect(env.settings.get().participation.contextualReplies).toBe(false);
    expect(env.settings.get().behavior).toMatchObject({
      reactionsEnabled: false,
      stickersEnabled: false,
      gifsEnabled: true,
      memesEnabled: false,
    });
    expect(env.memory.listAudit(10).some((entry) => entry.action === 'settings.update')).toBe(true);

    const created = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: authHeaders(owner),
      payload: { username: 'viewer', password: 'viewer-password', role: 'viewer' },
    });
    expect(created.statusCode).toBe(201);
    const viewer = await login('viewer', 'viewer-password');
    const read = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: viewer.cookie } });
    expect(read.statusCode).toBe(200);
    const write = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: authHeaders(viewer),
      payload: { participation: { contextualReplies: true } },
    });
    expect(write.statusCode).toBe(403);
    const memory = await app.inject({ method: 'GET', url: '/api/memory/facts', headers: { cookie: viewer.cookie } });
    expect(memory.statusCode).toBe(403);
  });

  it('la página de seguridad puede leer la allowlist sin permisos de admin', async () => {
    await setup();
    const owner = await login();
    const created = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: authHeaders(owner),
      payload: { username: 'viewer-seguridad', password: 'viewer-password', role: 'viewer' },
    });
    expect(created.statusCode).toBe(201);
    const viewer = await login('viewer-seguridad', 'viewer-password');
    const sessions = await app.inject({
      method: 'GET',
      url: '/api/security/sessions',
      headers: { cookie: viewer.cookie },
    });
    expect(sessions.statusCode).toBe(200);
    expect(sessions.json()).toMatchObject({ security: { ipAllowlistEnabled: false } });
  });

  it('agrupa servidores y filtra canales, memoria y resumen por guild', async () => {
    await setup();
    const owner = await login();
    env.memory.upsertGuild('g1', 'Servidor Uno');
    env.memory.upsertGuild('g2', 'Servidor Dos');
    env.memory.ensureChannel('c1', 'g1', 'general');
    env.memory.ensureChannel('c2', 'g2', 'otros');
    env.memory.recordMessage({
      id: 'm1', channelId: 'c1', guildId: 'g1', userId: 'u1', authorName: 'Alex',
      role: 'user', content: 'hola desde g1',
    });
    env.memory.recordMessage({
      id: 'm2', channelId: 'c2', guildId: 'g2', userId: 'u2', authorName: 'Bea',
      role: 'user', content: 'hola desde g2',
    });

    const servers = await app.inject({ method: 'GET', url: '/api/servers', headers: { cookie: owner.cookie } });
    expect(servers.statusCode).toBe(200);
    expect(servers.json()).toMatchObject({
      guilds: expect.arrayContaining([
        expect.objectContaining({ id: 'g1', name: 'Servidor Uno', stats: expect.objectContaining({ messages: 1 }) }),
        expect.objectContaining({ id: 'g2', name: 'Servidor Dos', stats: expect.objectContaining({ messages: 1 }) }),
      ]),
    });

    const channels = await app.inject({
      method: 'GET',
      url: '/api/channels?guildId=g1',
      headers: { cookie: owner.cookie },
    });
    expect(channels.json()).toMatchObject({ channels: [expect.objectContaining({ id: 'c1', guildId: 'g1' })] });

    const overview = await app.inject({
      method: 'GET',
      url: '/api/overview?guildId=g1',
      headers: { cookie: owner.cookie },
    });
    expect(overview.json()).toMatchObject({
      filter: { guildId: 'g1', guildName: 'Servidor Uno' },
      stats: { messages: 1, channels: 1, users: 1 },
    });
  });

  it('expone overview, metricas y logs al admin', async () => {
    await setup();
    const owner = await login();
    const overview = await app.inject({ method: 'GET', url: '/api/overview', headers: { cookie: owner.cookie } });
    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toMatchObject({ version: 'test', user: { username: 'owner' } });
    const metrics = await app.inject({ method: 'GET', url: '/metrics' });
    expect(metrics.statusCode).toBe(200);
    expect(metrics.body).toContain('karakord_uptime_seconds');
    const logs = await app.inject({ method: 'GET', url: '/api/logs', headers: { cookie: owner.cookie } });
    expect(logs.statusCode).toBe(200);
    const audit = await app.inject({ method: 'GET', url: '/api/audit', headers: { cookie: owner.cookie } });
    expect(audit.statusCode).toBe(200);
  });

  it('busca memoria y borra hechos con auditoria', async () => {
    await setup();
    env.memory.ensureUser('user-1', 'Alex');
    await env.memory.saveFacts('user-1', extractFacts('me llamo Alex'), {
      scope: 'guild',
      channelId: 'channel-1',
      subjectName: 'Alex',
    });
    const owner = await login();
    const search = await app.inject({
      method: 'GET',
      url: '/api/memory/search?q=como%20se%20llama',
      headers: { cookie: owner.cookie },
    });
    expect(search.statusCode).toBe(200);
    const hits = (search.json() as { hits: Array<{ text: string; id: string }> }).hits;
    expect(hits.some((hit) => hit.text.includes('Alex'))).toBe(true);
    const fact = env.memory.listFacts({ userId: 'user-1' })[0];
    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/memory/facts/${fact?.id}`,
      headers: authHeaders(owner),
    });
    expect(deleted.statusCode).toBe(200);
    expect(env.memory.getFact(fact?.id ?? '')).toBeNull();
    expect(env.memory.listAudit(10).some((entry) => entry.action === 'memory.fact.delete')).toBe(true);
  });

  it('completa el ciclo de capacidades desde la API', async () => {
    await setup();
    const owner = await login();
    const manifest = {
      id: 'api.echo',
      name: 'Echo API',
      description: 'Devuelve el texto de entrada.',
      permissions: [],
      inputs: { text: { type: 'string', required: true } },
      outputs: { text: { type: 'string', required: true } },
      cost: 'low',
      risk: 'read-only',
      tests: [],
      code: 'return { text: String(input.text).toUpperCase() };',
    };
    const proposed = await app.inject({
      method: 'POST',
      url: '/api/capabilities/proposals',
      headers: authHeaders(owner),
      payload: manifest,
    });
    expect(proposed.statusCode).toBe(201);
    const proposalId = (proposed.json() as { proposal: { id: string } }).proposal.id;
    const approved = await app.inject({
      method: 'POST',
      url: `/api/capabilities/proposals/${proposalId}/approve`,
      headers: authHeaders(owner),
      payload: {},
    });
    expect(approved.statusCode).toBe(200);
    const invoked = await app.inject({
      method: 'POST',
      url: '/api/capabilities/api.echo/invoke',
      headers: authHeaders(owner),
      payload: { input: { text: 'hola' } },
    });
    expect(invoked.statusCode).toBe(200);
    expect(invoked.json()).toMatchObject({ ok: true, output: { text: 'HOLA' } });
    const disabled = await app.inject({
      method: 'POST',
      url: '/api/capabilities/api.echo/disable',
      headers: authHeaders(owner),
      payload: {},
    });
    expect(disabled.statusCode).toBe(200);
  });

  it('permite el playground sin tocar Discord', async () => {
    await setup();
    const owner = await login();
    const response = await app.inject({
      method: 'POST',
      url: '/api/playground',
      headers: authHeaders(owner),
      payload: { message: 'hola' },
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { text: string }).text).toContain('playground');
  });

  it('guarda conexiones cifradas y nunca devuelve secretos', async () => {
    await setup();
    const owner = await login();
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/connections',
      headers: authHeaders(owner),
      payload: {
        ai: {
          provider: 'openai-compatible',
          baseUrl: 'https://api.example.com',
          model: 'modelo-prueba',
          agentId: 'karakord',
          temperature: 0.2,
          maxTokens: 256,
          timeoutMs: 5000,
          maxRetries: 1,
          streaming: true,
          apiKey: 'sk-secreto-de-prueba',
          apiKeyAction: 'set',
        },
        discord: { clientId: '123', guildId: '456', token: 'discord-secret-token-123', tokenAction: 'set' },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect((saved.json() as { restartRequired: boolean }).restartRequired).toBe(true);
    const view = await app.inject({ method: 'GET', url: '/api/connections', headers: { cookie: owner.cookie } });
    const text = view.body;
    expect(view.json()).toMatchObject({ restartRequired: true });
    const reloaded = await app.inject({ method: 'POST', url: '/api/connections/reload', headers: authHeaders(owner) });
    expect(reloaded.statusCode).toBe(200);
    const afterReload = await app.inject({ method: 'GET', url: '/api/connections', headers: { cookie: owner.cookie } });
    expect(afterReload.json()).toMatchObject({ restartRequired: true });
    expect(text).not.toContain('sk-secreto-de-prueba');
    expect(text).not.toContain('discord-secret-token-123');
    expect(view.json()).toMatchObject({
      ai: { apiKeyConfigured: true, model: 'modelo-prueba' },
      discord: { tokenConfigured: true },
    });
    const raw = env.db
      .prepare("SELECT value FROM secrets WHERE key = 'ai.apiKey'")
      .get() as { value: string };
    expect(raw.value).not.toContain('sk-secreto-de-prueba');
    const tested = await app.inject({
      method: 'POST',
      url: '/api/connections/test/ai',
      headers: authHeaders(owner),
      payload: {},
    });
    expect(tested.statusCode).toBe(200);
  });

  it('configura y prueba la IA de decisión separada sin exponer secretos', async () => {
    const judgeBrain = new FakeBrain('{"action":"silent"}');
    await setup({}, { judgeBrain });
    const owner = await login();

    const initial = await app.inject({
      method: 'GET',
      url: '/api/connections',
      headers: { cookie: owner.cookie },
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({
      useSeparateJudge: false,
      judgeAi: { model: env.config.ai.model },
    });
    const page = await app.inject({ method: 'GET', url: '/app.js' });
    expect(page.body).toContain('IA de decisión (juez)');
    expect(page.body).toContain('Usar un modelo separado para decidir');
    expect(page.body).toContain('data-action="test-ai" data-target="judge"');

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/connections',
      headers: authHeaders(owner),
      payload: {
        useSeparateJudge: true,
        judgeAi: {
          provider: 'openai-compatible',
          baseUrl: 'https://judge.example.com',
          model: 'judge-model',
          agentId: 'judge',
          temperature: 0.1,
          topP: 1,
          frequencyPenalty: 0,
          presencePenalty: 0,
          stop: [],
          maxTokens: 64,
          timeoutMs: 3000,
          maxRetries: 0,
          streaming: false,
          apiKey: 'sk-juez-secreto',
          apiKeyAction: 'set',
        },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain('sk-juez-secreto');
    expect(saved.json()).toMatchObject({
      useSeparateJudge: true,
      judgeAi: {
        apiKeyConfigured: true,
        provider: 'openai-compatible',
        baseUrl: 'https://judge.example.com',
        model: 'judge-model',
      },
    });
    expect(env.settings.get().connections.judgeAi.model).toBe('judge-model');
    expect(env.settings.get().connections.judgeAi.temperature).toBe(0.1);
    const storedKey = env.db
      .prepare("SELECT value FROM secrets WHERE key = 'judgeAi.apiKey'")
      .get() as { value: string } | undefined;
    expect(storedKey?.value).toBeTruthy();
    expect(storedKey?.value).not.toContain('sk-juez-secreto');
    const audit = env.memory.listAudit(20).find((entry) => entry.action === 'connections.update');
    expect(audit?.detail).toMatchObject({
      judgeAiFields: expect.arrayContaining(['model']),
      judgeKeyAction: 'set',
      useSeparateJudge: true,
    });

    const kept = await app.inject({
      method: 'PUT',
      url: '/api/connections',
      headers: authHeaders(owner),
      payload: { judgeAi: { model: 'judge-model-2' } },
    });
    expect(kept.statusCode).toBe(200);
    expect(env.settings.get().connections.judgeAi.model).toBe('judge-model-2');
    const keptKey = env.db
      .prepare("SELECT 1 AS ok FROM secrets WHERE key = 'judgeAi.apiKey'")
      .get() as { ok: number } | undefined;
    expect(keptKey?.ok).toBe(1);

    const tested = await app.inject({
      method: 'POST',
      url: '/api/connections/test/ai',
      headers: authHeaders(owner),
      payload: { target: 'judge' },
    });
    expect(tested.statusCode).toBe(200);
    expect(tested.json()).toMatchObject({ ok: true, target: 'judge' });
    expect(judgeBrain.calls).toHaveLength(1);
    expect(env.memory.listAudit(20).some((entry) => entry.action === 'connections.test.judge')).toBe(true);

    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/connections',
      headers: authHeaders(owner),
      payload: { judgeAi: { apiKeyAction: 'clear' } },
    });
    expect(cleared.statusCode).toBe(200);
    const clearedKey = env.db
      .prepare("SELECT 1 AS ok FROM secrets WHERE key = 'judgeAi.apiKey'")
      .get() as { ok: number } | undefined;
    expect(clearedKey).toBeUndefined();
  });

  it('gestiona 2FA, sesiones y cambio de contraseña', async () => {
    await setup();
    const owner = await login();
    const setup2fa = await app.inject({
      method: 'POST',
      url: '/api/security/2fa/setup',
      headers: authHeaders(owner),
      payload: {},
    });
    expect(setup2fa.statusCode).toBe(200);
    const secret = (setup2fa.json() as { secret: string }).secret;
    const rawTotp = env.db
      .prepare("SELECT totp_secret FROM dashboard_users WHERE username = 'owner'")
      .get() as { totp_secret: string };
    expect(rawTotp.totp_secret).toBe('vault');
    expect(rawTotp.totp_secret).not.toContain(secret);
    const enabled = await app.inject({
      method: 'POST',
      url: '/api/security/2fa/enable',
      headers: authHeaders(owner),
      payload: { code: totp(secret) },
    });
    expect(enabled.statusCode).toBe(200);

    const logout = await app.inject({
      method: 'POST',
      url: '/api/logout',
      headers: authHeaders(owner),
      payload: {},
    });
    expect(logout.statusCode).toBe(200);
    const noCode = await login();
    expect(noCode.response.statusCode).toBe(401);
    expect((noCode.response.json() as { totpRequired: boolean }).totpRequired).toBe(true);
    const withCode = await login('owner', 'test-password-123', totp(secret));
    expect(withCode.response.statusCode).toBe(200);

    const sessions = await app.inject({
      method: 'GET',
      url: '/api/security/sessions',
      headers: { cookie: withCode.cookie },
    });
    expect(sessions.statusCode).toBe(200);
    expect((sessions.json() as { sessions: unknown[] }).sessions.length).toBeGreaterThan(0);

    const changed = await app.inject({
      method: 'POST',
      url: '/api/security/password',
      headers: authHeaders(withCode),
      payload: { current: 'test-password-123', next: 'nueva-password-123' },
    });
    expect(changed.statusCode).toBe(200);
    const oldLogin = await login('owner', 'test-password-123', totp(secret));
    expect(oldLogin.response.statusCode).toBe(401);
    const newLogin = await login('owner', 'nueva-password-123', totp(secret));
    expect(newLogin.response.statusCode).toBe(200);
  });

  it('respeta DASHBOARD_ALLOWED_IPS pero deja sano el healthcheck', async () => {
    await setup({ DASHBOARD_ALLOWED_IPS: '203.0.113.10' });
    const index = await app.inject({ method: 'GET', url: '/' });
    expect(index.statusCode).toBe(403);
    // Sin DASHBOARD_TRUST_PROXY la cabecera no se cree: no se puede falsificar
    // la IP para saltarse la allowlist.
    const spoofed = await app.inject({
      method: 'GET',
      url: '/',
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    expect(spoofed.statusCode).toBe(403);
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
  });

  it('con trust proxy solo confía en un salto loopback', async () => {
    await setup({ DASHBOARD_ALLOWED_IPS: '203.0.113.10', DASHBOARD_TRUST_PROXY: 'true' });
    const viaProxy = await app.inject({
      method: 'GET',
      url: '/',
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    expect(viaProxy.statusCode).toBe(200);
    const direct = await app.inject({ method: 'GET', url: '/' });
    expect(direct.statusCode).toBe(403);
  });

  it('exige el token de métricas con comparación constante', async () => {
    await setup({ METRICS_TOKEN: 'metrics-secret' });
    const wrong = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer otro' },
    });
    expect(wrong.statusCode).toBe(403);
    const missing = await app.inject({ method: 'GET', url: '/metrics' });
    expect(missing.statusCode).toBe(403);
    const ok = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer metrics-secret' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('karakord_uptime_seconds');
  });

  it('rechaza baseUrl de IA mal formadas en conexiones', async () => {
    await setup();
    const owner = await login();
    for (const baseUrl of ['ftp://example.com', 'http://usuario:clave@example.com', 'no-es-url']) {
      const rejected = await app.inject({
        method: 'PUT',
        url: '/api/connections',
        headers: authHeaders(owner),
        payload: { ai: { baseUrl } },
      });
      expect(rejected.statusCode, baseUrl).toBe(400);
    }
    const accepted = await app.inject({
      method: 'PUT',
      url: '/api/connections',
      headers: authHeaders(owner),
      payload: { ai: { baseUrl: 'http://127.0.0.1:9000/v1' } },
    });
    expect(accepted.statusCode).toBe(200);
  });

  it('refleja Discord en healthz: caído solo si hay token configurado', async () => {
    let ready = false;
    const client = { isReady: () => ready } as unknown as Client;
    // Fuera del margen de gracia inicial: ya se esperó a que conectara.
    await setup({}, { client, startedAt: Date.now() - HEALTH_READY_GRACE_MS - 5_000 });
    const down = await app.inject({ method: 'GET', url: '/healthz' });
    expect(down.statusCode).toBe(503);
    expect(down.json()).toMatchObject({ ok: false, discord: { status: 'down' } });
    ready = true;
    const up = await app.inject({ method: 'GET', url: '/healthz' });
    expect(up.statusCode).toBe(200);
    expect(up.json()).toMatchObject({ ok: true, discord: { status: 'ready' } });
  });

  it('tolera un Discord aún no listo durante el margen de arranque', async () => {
    const client = { isReady: () => false } as unknown as Client;
    await setup({}, { client, startedAt: Date.now() });
    const starting = await app.inject({ method: 'GET', url: '/healthz' });
    expect(starting.statusCode).toBe(200);
    expect(starting.json()).toMatchObject({
      ok: true,
      discord: { status: 'down', withinGrace: true },
    });
  });

  it('borra sesiones caducadas con DashboardAuth.cleanup', async () => {
    await setup();
    await login();
    env.db.prepare('UPDATE dashboard_sessions SET expires_at = 0').run();
    expect(
      (env.db.prepare('SELECT COUNT(*) AS count FROM dashboard_sessions').get() as { count: number })
        .count,
    ).toBeGreaterThan(0);
    dashboard.auth.cleanup();
    expect(
      (env.db.prepare('SELECT COUNT(*) AS count FROM dashboard_sessions').get() as { count: number })
        .count,
    ).toBe(0);
  });

  it('sirve la página Humanidad y guarda su bloque completo', async () => {
    await setup();
    const owner = await login();
    const page = await app.inject({ method: 'GET', url: '/app.js' });
    expect(page.statusCode).toBe(200);
    const source = page.body;
    expect(source).toContain("['humanity', 'Humanidad']");
    expect(source).toContain('PLAN_HUMANIZACION.md');
    expect(source).toContain('data-path="humanity.enabled" data-kind="bool"');
    expect(source).toContain('data-path="humanity.disclosure.message" data-kind="text"');

    const paths = [
      'humanity.enabled',
      'humanity.timing.enabled',
      'humanity.timing.readDelayMinMs',
      'humanity.timing.readDelayMaxMs',
      'humanity.timing.perCharMs',
      'humanity.timing.typingCharsPerSecond',
      'humanity.timing.maxTypingMs',
      'humanity.timing.segmentPauseMs',
      'humanity.timing.burstChance',
      'humanity.timing.maxBurstMessages',
      'humanity.timing.doubleTextChance',
      'humanity.timing.selfCorrectChance',
      'humanity.timing.lateReplyChance',
      'humanity.timing.lateReplyMinMs',
      'humanity.timing.lateReplyMaxMs',
      'humanity.attention.enabled',
      'humanity.attention.catchUp',
      'humanity.attention.catchUpWindowHours',
      'humanity.attention.catchUpMaxMessages',
      'humanity.attention.catchUpMaxActions',
      'humanity.attention.quietRespect',
      'humanity.initiative.enabled',
      'humanity.initiative.dmEnabled',
      'humanity.initiative.followUps',
      'humanity.initiative.greetings',
      'humanity.initiative.welcome',
      'humanity.initiative.birthdays',
      'humanity.initiative.events',
      'humanity.initiative.maxPerDay',
      'humanity.initiative.cooldownMs',
      'humanity.relationship.enabled',
      'humanity.relationship.extraction',
      'humanity.relationship.decayDays',
      'humanity.relationship.insideJokes',
      'humanity.actions.threads',
      'humanity.actions.polls',
      'humanity.actions.pins',
      'humanity.actions.forwards',
      'humanity.actions.invites',
      'humanity.actions.mediaOnly',
      'humanity.actions.customEmojis',
      'humanity.actions.linkReading',
      'humanity.actions.attachments',
      'humanity.actions.imageGeneration',
      'humanity.voice.autoJoin',
      'humanity.voice.followUsers',
      'humanity.voice.music',
      'humanity.voice.soundboard',
      'humanity.voice.prosody',
      'humanity.disclosure.honestWhenAsked',
      'humanity.disclosure.discloseProactively',
      'humanity.disclosure.message',
    ];
    for (const path of paths) expect(source).toContain(`data-path="${path}"`);

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: authHeaders(owner),
      payload: {
        humanity: {
          enabled: false,
          timing: { enabled: false, readDelayMinMs: 100, readDelayMaxMs: 4_000, lateReplyChance: 0.25 },
          attention: { enabled: false, catchUp: false },
          initiative: { dmEnabled: true, maxPerDay: 5 },
          relationship: { decayDays: 45 },
          actions: { pins: true, imageGeneration: true },
          voice: { music: true },
          disclosure: { honestWhenAsked: false, message: 'Soy un bot de este servidor.' },
        },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(env.settings.get().humanity).toMatchObject({
      enabled: false,
      timing: { enabled: false, readDelayMinMs: 100, readDelayMaxMs: 4_000, lateReplyChance: 0.25 },
      attention: { enabled: false, catchUp: false },
      initiative: { dmEnabled: true, maxPerDay: 5 },
      relationship: { decayDays: 45 },
      actions: { pins: true, imageGeneration: true },
      voice: { music: true },
      disclosure: { honestWhenAsked: false, message: 'Soy un bot de este servidor.' },
    });
  });

  it('publica identidad y resumen de acceso en overview', async () => {
    await setup();
    const owner = await login();
    await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: authHeaders(owner),
      payload: {
        identity: { name: 'Nova' },
        access: { guildPolicy: 'whitelist', guildWhitelist: ['g1'], adminUsers: ['u1'] },
      },
    });
    const overview = await app.inject({ method: 'GET', url: '/api/overview', headers: { cookie: owner.cookie } });
    expect(overview.json()).toMatchObject({
      identity: { name: 'Nova' },
      access: { guildPolicy: 'whitelist', guilds: 1, admins: 1 },
    });
  });
});

describe('dashboard: estáticos y cabeceras de seguridad', () => {
  function fixturePublicDir(files: Record<string, string>): { root: string; publicDir: string } {
    const root = mkdtempSync(join(tmpdir(), 'karakord-public-'));
    const publicDir = join(root, 'public');
    mkdirSync(publicDir);
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(publicDir, name), content);
    }
    return { root, publicDir };
  }

  it('sirve /theme.js como JavaScript sin caché', async () => {
    const fixture = fixturePublicDir({
      'index.html': '<!doctype html><html><body>KaraKord</body></html>',
      'theme.js': 'export const tema = "claro";\n',
    });
    try {
      await setup({ DASHBOARD_PUBLIC_DIR: fixture.publicDir });
      const response = await app.inject({ method: 'GET', url: '/theme.js' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/javascript');
      expect(response.headers['content-type']).toContain('charset=utf-8');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toContain('export const tema');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('no sirve archivos fuera de publicDir aunque se intente path traversal', async () => {
    const fixture = fixturePublicDir({
      'index.html': '<!doctype html><html><body>KaraKord</body></html>',
      'theme.js': 'export {};\n',
    });
    writeFileSync(join(fixture.root, 'secreto.txt'), 'SECRETO-FUERA-DE-PUBLICDIR');
    try {
      await setup({ DASHBOARD_PUBLIC_DIR: fixture.publicDir });
      const attempts = [
        '/../secreto.txt',
        '/..%2Fsecreto.txt',
        '/theme.js/../../secreto.txt',
        '/theme.js%2F..%2F..%2Fsecreto.txt',
      ];
      for (const url of attempts) {
        const response = await app.inject({ method: 'GET', url });
        expect(response.statusCode, url).toBe(404);
        expect(response.body, url).not.toContain('SECRETO-FUERA-DE-PUBLICDIR');
      }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('aplica CSP, nosniff, frame-ancestors, COOP y CORP en / y /api/me', async () => {
    await setup();
    const owner = await login();
    const responses = [
      await app.inject({ method: 'GET', url: '/' }),
      await app.inject({ method: 'GET', url: '/api/me' }),
      await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: owner.cookie } }),
    ];
    for (const response of responses) {
      expect(response.statusCode).toBeLessThan(500);
      const csp = response.headers['content-security-policy'];
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("style-src 'self' 'unsafe-inline'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("form-action 'self'");
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-frame-options']).toBe('DENY');
      expect(response.headers['cross-origin-opener-policy']).toBe('same-origin');
      expect(response.headers['cross-origin-resource-policy']).toBe('same-origin');
      expect(response.headers['x-permitted-cross-domain-policies']).toBe('none');
      expect(response.headers['x-dns-prefetch-control']).toBe('off');
      expect(response.headers['permissions-policy']).toContain('camera=()');
      expect(response.headers['permissions-policy']).toContain('microphone=()');
      expect(response.headers['permissions-policy']).toContain('interest-cohort=()');
      expect(response.headers['strict-transport-security']).toBeUndefined();
    }
  });

  it('no anuncia HSTS en HTTP local aunque llegue x-forwarded-proto falsificado', async () => {
    await setup();
    const spoofed = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(spoofed.headers['strict-transport-security']).toBeUndefined();
  });

  it('anuncia HSTS por HTTPS detrás de un proxy de confianza', async () => {
    await setup({ DASHBOARD_TRUST_PROXY: 'true' });
    const proxied = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(proxied.headers['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains',
    );
    const plain = await app.inject({ method: 'GET', url: '/health' });
    expect(plain.headers['strict-transport-security']).toBeUndefined();
  });

  it('anuncia HSTS cuando secureCookie está activo y el proxy confirma HTTPS', async () => {
    await setup({ DASHBOARD_SECURE_COOKIE: 'true', DASHBOARD_TRUST_PROXY: 'true' });
    const secure = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(secure.headers['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains',
    );
  });

  it('mantiene el dashboard sin caché y cachea el favicon un día', async () => {
    await setup();
    for (const url of ['/', '/index.html', '/app.js', '/styles.css']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
    }
    const favicon = await app.inject({ method: 'GET', url: '/favicon.svg' });
    expect(favicon.statusCode).toBe(200);
    expect(favicon.headers['cache-control']).toBe('public, max-age=86400');
  });

  it('el 404 no filtra rutas internas', async () => {
    await setup();
    const page = await app.inject({ method: 'GET', url: '/ruta-inexistente' });
    expect(page.statusCode).toBe(404);
    expect(page.body).toBe('No encontrado');
    expect(page.body).not.toContain(process.cwd());
    expect(page.headers['content-security-policy']).toContain("default-src 'self'");
    const api = await app.inject({ method: 'GET', url: '/api/ruta-inexistente' });
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: 'Ruta no encontrada' });
  });
});

describe('dashboard: sistema y backups', () => {
  interface Backup {
    name: string;
    bytes: number;
    createdAt: number;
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

  it('expone /api/system a un viewer autenticado sin filtrar rutas absolutas', async () => {
    await setup();
    const anonymous = await app.inject({ method: 'GET', url: '/api/system' });
    expect(anonymous.statusCode).toBe(401);

    const owner = await login();
    const viewer = await createRole(owner, 'viewer-sistema', 'viewer');
    const response = await app.inject({
      method: 'GET',
      url: '/api/system',
      headers: { cookie: viewer.cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      version: string;
      uptimeSeconds: number;
      node: string;
      stats: Record<string, number>;
      backupDir: string;
      backupKeep: number;
      backups: Backup[];
    };
    expect(body.version).toBe('test');
    expect(body.node).toBe(process.version);
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(body.stats).toMatchObject({
      messages: expect.any(Number),
      facts: expect.any(Number),
      users: expect.any(Number),
    });
    expect(body.backupKeep).toBe(7);
    expect(body.backups).toEqual([]);
    expect(body.backupDir).toBe('backups');
    expect(body.backupDir).not.toContain(env.dir);
    expect(body.backupDir).not.toMatch(/^\//);
  });

  it('crea, lista, descarga y borra un backup como owner', async () => {
    await setup();
    const owner = await login();
    const empty = await app.inject({
      method: 'GET',
      url: '/api/system',
      headers: { cookie: owner.cookie },
    });
    expect(empty.json()).toMatchObject({ backups: [] });

    const created = await app.inject({
      method: 'POST',
      url: '/api/system/backup',
      headers: authHeaders(owner),
    });
    expect(created.statusCode).toBe(201);
    const backup = created.json() as Backup;
    expect(backup.name).toMatch(/^karakord-[0-9TZ-]+\.db$/);
    expect(backup.bytes).toBeGreaterThan(0);
    expect(backup.createdAt).toBeGreaterThan(0);
    expect(existsSync(join(env.config.backupDir, backup.name))).toBe(true);

    // Archivos que no cumplen el patrón no aparecen en el listado.
    writeFileSync(join(env.config.backupDir, 'nota.txt'), 'x');
    writeFileSync(join(env.config.backupDir, 'karakord-invalido.db'), 'x');
    const listed = await app.inject({
      method: 'GET',
      url: '/api/system',
      headers: { cookie: owner.cookie },
    });
    expect(listed.json()).toMatchObject({ backups: [backup] });
    expect(
      env.memory.listAudit(20).find((entry) => entry.action === 'dashboard.backup.create')?.target,
    ).toBe(backup.name);

    const downloaded = await app.inject({
      method: 'GET',
      url: `/api/system/backups/${backup.name}`,
      headers: { cookie: owner.cookie },
    });
    expect(downloaded.statusCode).toBe(200);
    expect(downloaded.headers['content-type']).toBe('application/octet-stream');
    expect(downloaded.headers['content-disposition']).toBe(
      `attachment; filename="${backup.name}"`,
    );
    expect(downloaded.headers['cache-control']).toBe('no-store');
    expect(downloaded.rawPayload.length).toBe(backup.bytes);

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/system/backups/${backup.name}`,
      headers: authHeaders(owner),
    });
    expect(deleted.statusCode).toBe(200);
    expect(existsSync(join(env.config.backupDir, backup.name))).toBe(false);
    expect(
      env.memory
        .listAudit(20)
        .some(
          (entry) =>
            entry.action === 'dashboard.backup.delete' && entry.target === backup.name,
        ),
    ).toBe(true);
    const after = await app.inject({
      method: 'GET',
      url: '/api/system',
      headers: { cookie: owner.cookie },
    });
    expect(after.json()).toMatchObject({ backups: [] });
  });

  it('reserva la gestión de backups al owner', async () => {
    await setup();
    const owner = await login();
    const admin = await createRole(owner, 'admin-backups', 'admin');
    const viewer = await createRole(owner, 'viewer-backups', 'viewer');
    const created = await app.inject({
      method: 'POST',
      url: '/api/system/backup',
      headers: authHeaders(owner),
    });
    expect(created.statusCode).toBe(201);
    const backup = created.json() as Backup;

    for (const user of [admin, viewer]) {
      const create = await app.inject({
        method: 'POST',
        url: '/api/system/backup',
        headers: authHeaders(user),
      });
      expect(create.statusCode).toBe(403);
      const download = await app.inject({
        method: 'GET',
        url: `/api/system/backups/${backup.name}`,
        headers: { cookie: user.cookie },
      });
      expect(download.statusCode).toBe(403);
      const remove = await app.inject({
        method: 'DELETE',
        url: `/api/system/backups/${backup.name}`,
        headers: authHeaders(user),
      });
      expect(remove.statusCode).toBe(403);
    }
    expect(existsSync(join(env.config.backupDir, backup.name))).toBe(true);
  });

  it('exige CSRF para crear y borrar backups', async () => {
    await setup();
    const owner = await login();
    const create = await app.inject({
      method: 'POST',
      url: '/api/system/backup',
      headers: { cookie: owner.cookie },
    });
    expect(create.statusCode).toBe(403);

    const created = await app.inject({
      method: 'POST',
      url: '/api/system/backup',
      headers: authHeaders(owner),
    });
    const backup = created.json() as Backup;
    const remove = await app.inject({
      method: 'DELETE',
      url: `/api/system/backups/${backup.name}`,
      headers: { cookie: owner.cookie },
    });
    expect(remove.statusCode).toBe(403);
    expect(existsSync(join(env.config.backupDir, backup.name))).toBe(true);
  });

  it('rechaza nombres inválidos y path traversal en descarga y borrado', async () => {
    await setup();
    const owner = await login();
    mkdirSync(env.config.backupDir, { recursive: true });
    // Mismo nombre pero fuera de backupDir: no debe ser accesible.
    const outside = join(env.dir, 'karakord-2026-01-01T00-00-00-000Z.db');
    writeFileSync(outside, 'SECRETO-FUERA-DE-BACKUPDIR');

    const invalidNames = [
      'karakord-invalido.db',
      'karakord-2026-01-01T00-00-00-000Z.db',
      '..%2Fkarakord-2026-01-01T00-00-00-000Z.db',
      '%2E%2E%2Fkarakord-2026-01-01T00-00-00-000Z.db',
      'karakord-2026-01-01T00-00-00-000Z.db%00',
    ];
    for (const name of invalidNames) {
      const download = await app.inject({
        method: 'GET',
        url: `/api/system/backups/${name}`,
        headers: { cookie: owner.cookie },
      });
      expect(download.statusCode, name).toBe(404);
      expect(download.body, name).not.toContain('SECRETO-FUERA-DE-BACKUPDIR');
      const remove = await app.inject({
        method: 'DELETE',
        url: `/api/system/backups/${name}`,
        headers: authHeaders(owner),
      });
      expect(remove.statusCode, name).toBe(404);
    }
    expect(existsSync(outside)).toBe(true);
  });
});

describe('dashboard: permisos de owners y borrado de usuarios', () => {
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

  it('un admin no puede tocar ownerUsers/adminUsers ni autopromoverse', async () => {
    await setup();
    const owner = await login();
    const admin = await createRole(owner, 'admin-privilegios', 'admin');
    const viewer = await createRole(owner, 'viewer-privilegios', 'viewer');
    const original = env.settings.get().access;

    for (const field of ['ownerUsers', 'adminUsers'] as const) {
      const denied = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: authHeaders(admin),
        payload: { access: { [field]: ['999999999999999999'] } },
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toMatchObject({
        error: 'Permisos insuficientes',
      });
    }

    // La lista privilegiada no cambió y el intento quedó auditado.
    expect(env.settings.get().access.ownerUsers).toEqual(original.ownerUsers);
    expect(env.settings.get().access.adminUsers).toEqual(original.adminUsers);
    const deniedAudit = env.memory
      .listAudit(50)
      .filter((entry) => entry.action === 'settings.access.denied');
    expect(deniedAudit).toHaveLength(2);
    expect(deniedAudit.every((entry) => entry.actor === 'admin-privilegios')).toBe(true);

    // Los ajustes operativos siguen disponibles para un admin.
    const allowed = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: authHeaders(admin),
      payload: { participation: { contextualReplies: false } },
    });
    expect(allowed.statusCode).toBe(200);
    expect(env.settings.get().participation.contextualReplies).toBe(false);

    // Un viewer no llega ni a la ruta de admin.
    for (const field of ['ownerUsers', 'adminUsers'] as const) {
      const denied = await app.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: authHeaders(viewer),
        payload: { access: { [field]: ['999999999999999999'] } },
      });
      expect(denied.statusCode).toBe(403);
    }

    // El owner sí puede y el cambio queda auditado con el delta exacto.
    const promoted = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: authHeaders(owner),
      payload: {
        access: {
          ownerUsers: ['111111111111111111'],
          adminUsers: ['222222222222222222'],
        },
      },
    });
    expect(promoted.statusCode).toBe(200);
    expect(env.settings.get().access.ownerUsers).toEqual(['111111111111111111']);
    expect(env.settings.get().access.adminUsers).toEqual(['222222222222222222']);
    const accessAudit = env.memory
      .listAudit(50)
      .find((entry) => entry.action === 'settings.access.update');
    expect(accessAudit?.detail).toMatchObject({
      ownerUsers: { added: ['111111111111111111'], removed: [] },
      adminUsers: { added: ['222222222222222222'], removed: [] },
    });
  });

  it('solo el owner crea usuarios y cambia roles del dashboard', async () => {
    await setup();
    const owner = await login();
    const admin = await createRole(owner, 'admin-usuarios', 'admin');
    const viewer = await createRole(owner, 'viewer-usuarios', 'viewer');
    const ownerId = (owner.response.json() as { user: { id: string } }).user.id;

    for (const user of [admin, viewer]) {
      const list = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { cookie: user.cookie },
      });
      expect(list.statusCode).toBe(403);

      const createOwner = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: authHeaders(user),
        payload: {
          username: 'owner-colado',
          password: 'owner-password-123',
          role: 'owner',
        },
      });
      expect(createOwner.statusCode).toBe(403);

      const disableOwner = await app.inject({
        method: 'PATCH',
        url: `/api/users/${ownerId}`,
        headers: authHeaders(user),
        payload: { disabled: true },
      });
      expect(disableOwner.statusCode).toBe(403);
    }

    expect(
      env.db
        .prepare("SELECT COUNT(*) AS count FROM dashboard_users WHERE username = 'owner-colado'")
        .get(),
    ).toMatchObject({ count: 0 });

    const createdOwner = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: authHeaders(owner),
      payload: {
        username: 'owner-segundo',
        password: 'owner-password-123',
        role: 'owner',
      },
    });
    expect(createdOwner.statusCode).toBe(201);
    expect(createdOwner.json()).toMatchObject({
      user: { username: 'owner-segundo', role: 'owner' },
    });

    const createdAdmin = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: authHeaders(owner),
      payload: {
        username: 'admin-segundo',
        password: 'admin-password-123',
        role: 'admin',
      },
    });
    expect(createdAdmin.statusCode).toBe(201);
    expect(createdAdmin.json()).toMatchObject({
      user: { username: 'admin-segundo', role: 'admin' },
    });
  });

  it('borra mensajes, hechos, relaciones y datos sociales desde la API', async () => {
    await setup();
    const owner = await login();
    const admin = await createRole(owner, 'admin-borrado', 'admin');
    const viewer = await createRole(owner, 'viewer-borrado', 'viewer');

    env.memory.ensureUser('u1', 'Alex');
    env.memory.ensureUser('u2', 'Bea');
    env.memory.ensureChannel('c1', 'g1');
    env.memory.recordMessage({
      id: 'm1',
      channelId: 'c1',
      guildId: 'g1',
      userId: 'u1',
      authorName: 'Alex',
      role: 'user',
      content: 'me llamo Alex',
    });
    env.memory.recordMessage({
      id: 'm2',
      channelId: 'c1',
      guildId: 'g1',
      userId: 'u2',
      authorName: 'Bea',
      role: 'user',
      content: 'hola Alex',
      replyToId: 'm1',
    });
    await env.memory.saveFacts('u1', extractFacts('me llamo Alex'), {
      scope: 'guild',
      channelId: 'c1',
    });
    await env.memory.saveFacts('u2', extractFacts('me gusta la pizza'), {
      scope: 'guild',
      channelId: 'c1',
    });
    env.memory.upsertRelation('u1', 'u2', 'amistad');
    env.memory.upsertRelation('u2', 'u1', 'amistad');
    env.social.upsertProfile({ userId: 'u1', guildId: 'g1', notes: 'privado de Alex' });
    env.social.upsertProfile({ userId: 'u2', guildId: 'g1', notes: 'privado de Bea' });
    env.social.upsertRelationship({ userId: 'u1', guildId: 'g1', warmth: 0.9 });
    env.social.addCommitment({ userId: 'u1', guildId: 'g1', description: 'llamar a Alex' });
    env.social.recordFeedback({ userId: 'u1', guildId: 'g1', outcome: 'reply' });
    env.social.upsertJoke({ userId: 'u1', guildId: 'g1', text: 'chiste interno de Alex' });
    env.social.recordEvent('evento-u1', { guildId: 'g1', actorId: 'u1', targetId: 'u2' });
    env.social.logInitiative({ kind: 'follow_up', userId: 'u1', guildId: 'g1' });
    env.memory.createDmApproval({
      targetUserId: 'u1',
      sourceGuildId: 'g1',
      content: 'mensaje pendiente para Alex',
    });
    const human = new HumanStateService(env.db);
    human.rememberMoment({ userId: 'u1', guildId: 'g1', channelId: 'c1', text: 'un momento' });
    human.noteThought({ userId: 'u1', guildId: 'g1', channelId: 'c1', text: 'una idea' });
    human.setFocus('c1', 'g1', {
      topic: 'charla',
      participants: [{ userId: 'u1' }, { userId: 'u2' }],
    });
    const jobs = new JobsRepo(env.db);
    const userJob = jobs.add({
      type: 'reminder',
      runAt: Date.now() + 60_000,
      payload: { userId: 'u1', text: 'recordatorio de Alex' },
    });
    const otherJob = jobs.add({
      type: 'reminder',
      runAt: Date.now() + 60_000,
      payload: { userId: 'u2', text: 'recordatorio de Bea' },
    });
    env.memory.audit({ actor: 'tester', action: 'test.persist', target: 'global' });
    env.settings.update({
      access: {
        dmWhitelist: ['u1', 'u2'],
        adminUsers: ['u1'],
        ownerUsers: ['u1'],
      },
    });

    for (const user of [admin, viewer]) {
      const denied = await app.inject({
        method: 'DELETE',
        url: '/api/memory/users/u1',
        headers: authHeaders(user),
      });
      expect(denied.statusCode).toBe(403);
    }
    const noCsrf = await app.inject({
      method: 'DELETE',
      url: '/api/memory/users/u1',
      headers: { cookie: owner.cookie },
    });
    expect(noCsrf.statusCode).toBe(403);

    const deleted = await app.inject({
      method: 'DELETE',
      url: '/api/memory/users/u1',
      headers: authHeaders(owner),
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toMatchObject({
      ok: true,
      messages: 1,
      facts: expect.any(Number),
      relations: 2,
      profiles: 1,
      commitments: 1,
      feedback: 1,
      jokes: 1,
      humanMemories: 1,
      humanThoughts: 1,
      initiative: 1,
      dmApprovals: 1,
      socialEvents: 1,
      jobs: 1,
    });

    const scalar = (sql: string, ...params: unknown[]): number =>
      (env.db.prepare(sql).get(...params) as { count: number }).count;
    expect(scalar('SELECT COUNT(*) AS count FROM messages WHERE user_id = ?', 'u1')).toBe(0);
    expect(scalar('SELECT COUNT(*) AS count FROM facts WHERE subject_id = ?', 'u1')).toBe(0);
    expect(
      scalar(
        'SELECT COUNT(*) AS count FROM relations WHERE from_user_id = ? OR to_user_id = ?',
        'u1',
        'u1',
      ),
    ).toBe(0);
    expect(scalar('SELECT COUNT(*) AS count FROM users WHERE id = ?', 'u1')).toBe(0);
    expect(scalar('SELECT COUNT(*) AS count FROM user_profiles WHERE user_id = ?', 'u1')).toBe(0);
    expect(
      scalar('SELECT COUNT(*) AS count FROM relationship_state WHERE user_id = ?', 'u1'),
    ).toBe(0);
    expect(scalar('SELECT COUNT(*) AS count FROM commitments WHERE user_id = ?', 'u1')).toBe(0);
    expect(
      scalar('SELECT COUNT(*) AS count FROM interaction_feedback WHERE user_id = ?', 'u1'),
    ).toBe(0);
    expect(scalar('SELECT COUNT(*) AS count FROM inside_jokes WHERE user_id = ?', 'u1')).toBe(0);
    expect(scalar('SELECT COUNT(*) AS count FROM human_memories WHERE user_id = ?', 'u1')).toBe(0);
    expect(scalar('SELECT COUNT(*) AS count FROM human_thoughts WHERE user_id = ?', 'u1')).toBe(0);
    expect(scalar('SELECT COUNT(*) AS count FROM initiative_log WHERE user_id = ?', 'u1')).toBe(0);
    expect(
      scalar('SELECT COUNT(*) AS count FROM dm_approvals WHERE target_user_id = ?', 'u1'),
    ).toBe(0);
    expect(
      scalar(
        'SELECT COUNT(*) AS count FROM social_events WHERE actor_id = ? OR target_id = ?',
        'u1',
        'u1',
      ),
    ).toBe(0);

    // Los datos de terceros siguen ahí y la referencia al mensaje borrado se limpia.
    expect(env.memory.getUser('u2')).not.toBeNull();
    expect(env.social.getProfile('u2', 'g1')).not.toBeNull();
    expect(env.memory.listFacts({ userId: 'u2' })).toHaveLength(1);
    expect(
      (env.db.prepare('SELECT reply_to_id FROM messages WHERE id = ?').get('m2') as {
        reply_to_id: string | null;
      }).reply_to_id,
    ).toBeNull();
    expect(jobs.get(otherJob.id)).not.toBeNull();
    expect(jobs.get(userJob.id)).toBeNull();
    expect(human.getFocus('c1')?.participants.map((entry) => entry.userId)).toEqual(['u2']);

    // Tampoco queda en las listas de acceso del bot.
    expect(env.settings.get().access.dmWhitelist).toEqual(['u2']);
    expect(env.settings.get().access.adminUsers).toEqual([]);
    expect(env.settings.get().access.ownerUsers).toEqual([]);

    // La auditoría global se conserva y registra el borrado.
    const audit = env.memory.listAudit(100);
    expect(audit.some((entry) => entry.action === 'test.persist')).toBe(true);
    expect(
      audit.some(
        (entry) => entry.action === 'memory.user.delete' && entry.target === 'u1',
      ),
    ).toBe(true);
    expect(
      audit.some(
        (entry) =>
          entry.action === 'memory.user.access_cleanup' && entry.target === 'u1',
      ),
    ).toBe(true);
  });
});
