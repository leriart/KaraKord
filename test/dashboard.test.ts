import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDashboard, type DashboardServer } from '../src/dashboard/server.js';
import { SecretStore } from '../src/security/secrets.js';
import { totp } from '../src/security/totp.js';
import { CapabilityRegistry } from '../src/capabilities/registry.js';
import { HealthService } from '../src/observability/health.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { extractFacts } from '../src/memory/facts.js';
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
  options: { judgeBrain?: FakeBrain } = {},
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
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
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
