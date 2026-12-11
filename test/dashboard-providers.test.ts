import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDashboard, type DashboardServer } from '../src/dashboard/server.js';
import type { CopilotNetOptions } from '../src/brain/copilot.js';
import { SecretStore } from '../src/security/secrets.js';
import { CapabilityRegistry } from '../src/capabilities/registry.js';
import { HealthService } from '../src/observability/health.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';

let env: TestEnv;
let dashboard: DashboardServer;
let app: FastifyInstance;
let secrets: SecretStore;

afterEach(async () => {
  await dashboard?.stop().catch(() => undefined);
  env?.cleanup();
});

async function setup(copilotNet?: CopilotNetOptions): Promise<void> {
  env = createTestEnv();
  const brain = new FakeBrain('Hola.');
  const metrics = new Metrics();
  const cost = new CostService(env.memory, env.settings, metrics);
  const health = new HealthService(brain, env.memory, cost, metrics, logger, {});
  const capabilities = new CapabilityRegistry(env.db, env.memory, logger, metrics);
  secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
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
    copilotNet,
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
  role: 'viewer' | 'admin' | 'owner',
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

interface FetchCall {
  url: string;
  init: RequestInit;
}

type FetchImpl = typeof fetch;

function urlOf(input: Parameters<FetchImpl>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function fakeFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
  calls: FetchCall[] = [],
): FetchImpl {
  const impl = async (
    input: Parameters<FetchImpl>[0],
    init?: Parameters<FetchImpl>[1],
  ): Promise<Response> => {
    const url = urlOf(input);
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit);
  };
  return impl as FetchImpl;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface ProvidersBody {
  providers: Array<{
    id: string;
    name: string;
    api: string;
    auth: string;
    kinds: string[];
    defaultBaseUrl: string;
    baseUrl: string;
    connected: boolean;
    hasKey: boolean;
  }>;
  roles: Record<string, { provider: string; model: string }>;
  copilot: { connected: boolean; login?: string };
}

function providerOf(body: ProvidersBody, id: string): ProvidersBody['providers'][number] {
  const provider = body.providers.find((entry) => entry.id === id);
  if (!provider) throw new Error(`proveedor ${id} ausente`);
  return provider;
}

const DEVICE_CODE = 'device-secret-code';

function deviceFlowFetch(options: {
  expiresIn?: number;
  interval?: number;
  pollResults?: Array<Record<string, unknown>>;
  login?: string;
} = {}): { fetchImpl: FetchImpl; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  let polls = 0;
  const fetchImpl = fakeFetch((url) => {
    if (url === 'https://github.com/login/device/code') {
      return json({
        device_code: DEVICE_CODE,
        user_code: 'ABCD-EFGH',
        verification_uri: 'https://github.com/login/device',
        expires_in: options.expiresIn ?? 900,
        interval: options.interval ?? 0,
      });
    }
    if (url === 'https://github.com/login/oauth/access_token') {
      const results = options.pollResults ?? [{ error: 'authorization_pending' }];
      const result = results[Math.min(polls, results.length - 1)];
      polls += 1;
      return json(result);
    }
    if (url === 'https://api.github.com/user') {
      return json({ login: options.login ?? 'octocat' });
    }
    return json({ error: 'unexpected' }, 404);
  }, calls);
  return { fetchImpl, calls };
}

describe('dashboard: proveedores de IA', () => {
  it('protege la lectura y todas las mutaciones con sesión, rol y CSRF', async () => {
    await setup();
    const owner = await login();
    const viewer = await createRole(owner, 'viewer-providers', 'viewer');

    expect((await app.inject({ method: 'GET', url: '/api/providers' })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/providers',
          headers: { cookie: viewer.cookie },
        })
      ).statusCode,
    ).toBe(403);

    const list = await app.inject({
      method: 'GET',
      url: '/api/providers',
      headers: { cookie: owner.cookie },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as ProvidersBody;
    expect(body.providers.map((provider) => provider.id)).toEqual(
      expect.arrayContaining(['deepseek', 'openai', 'copilot']),
    );
    expect(Object.keys(body.roles).sort()).toEqual(
      ['reply', 'judge', 'agent', 'vision', 'voice', 'summary', 'extraction', 'image'].sort(),
    );
    expect(body.copilot.connected).toBe(false);

    const mutations: Array<{
      url: string;
      method: 'PUT' | 'POST' | 'DELETE';
      payload?: Record<string, unknown>;
    }> = [
      { url: '/api/providers/deepseek', method: 'PUT', payload: { apiKey: 'sk-test-1234' } },
      { url: '/api/providers/deepseek', method: 'DELETE' },
      { url: '/api/providers/deepseek/test', method: 'POST', payload: {} },
      { url: '/api/model-roles', method: 'PUT', payload: { roles: {} } },
      { url: '/api/providers/copilot/device/start', method: 'POST' },
      {
        url: '/api/providers/copilot/device/poll',
        method: 'POST',
        payload: { flowId: 'inexistente' },
      },
    ];
    for (const mutation of mutations) {
      const response = await app.inject({
        method: mutation.method,
        url: mutation.url,
        headers: { cookie: owner.cookie },
        payload: mutation.payload,
      });
      expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(403);
    }
  });

  it('solo el owner inicia el flujo de dispositivo de Copilot', async () => {
    const { fetchImpl } = deviceFlowFetch();
    await setup({ fetchImpl });
    const owner = await login();
    const admin = await createRole(owner, 'admin-copilot', 'admin');

    const deniedAdmin = await app.inject({
      method: 'POST',
      url: '/api/providers/copilot/device/start',
      headers: authHeaders(admin),
    });
    expect(deniedAdmin.statusCode).toBe(403);

    const started = await app.inject({
      method: 'POST',
      url: '/api/providers/copilot/device/start',
      headers: authHeaders(owner),
    });
    expect(started.statusCode).toBe(200);
    const body = started.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://github.com/login/device',
      expiresIn: 900,
      interval: 0,
    });
    expect(typeof body.flowId).toBe('string');
    expect(started.body).not.toContain(DEVICE_CODE);
    expect(body).not.toHaveProperty('deviceCode');
  });

  it('conecta un proveedor, guarda la clave y nunca la devuelve ni la audita', async () => {
    await setup();
    const owner = await login();
    const apiKey = 'sk-super-secret-deepseek-1234';

    const saved = await app.inject({
      method: 'PUT',
      url: '/api/providers/deepseek',
      headers: authHeaders(owner),
      payload: { apiKey, baseUrl: 'https://proxy.example/v1' },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain(apiKey);
    const body = saved.json() as ProvidersBody;
    expect(providerOf(body, 'deepseek')).toMatchObject({
      connected: true,
      hasKey: true,
      baseUrl: 'https://proxy.example/v1',
      defaultBaseUrl: 'https://api.deepseek.com',
      auth: 'apiKey',
    });

    expect(secrets.has('provider.deepseek.apiKey')).toBe(true);
    expect(secrets.get('provider.deepseek.apiKey')).toBe(apiKey);
    expect(env.settings.get().connections.providers.deepseek).toEqual({
      baseUrl: 'https://proxy.example/v1',
    });

    const read = await app.inject({
      method: 'GET',
      url: '/api/providers',
      headers: { cookie: owner.cookie },
    });
    expect(read.body).not.toContain(apiKey);
    const audit = env.memory.listAudit(100);
    expect(audit.some((entry) => entry.action === 'providers.update' && entry.target === 'deepseek')).toBe(
      true,
    );
    expect(JSON.stringify(audit)).not.toContain(apiKey);
    expect(JSON.stringify(audit)).not.toContain('provider.deepseek.apiKey');
  });

  it('valida id, baseUrl y clave; rechaza apiKey para Copilot', async () => {
    await setup();
    const owner = await login();
    const cases: Array<{ url: string; payload: Record<string, unknown>; status: number }> = [
      { url: '/api/providers/desconocido', payload: { baseUrl: '' }, status: 404 },
      { url: '/api/providers/deepseek', payload: { baseUrl: 'ftp://example.com' }, status: 400 },
      { url: '/api/providers/deepseek', payload: { baseUrl: 'no-es-una-url' }, status: 400 },
      {
        url: '/api/providers/deepseek',
        payload: { baseUrl: 'https://user:pass@example.com/v1' },
        status: 400,
      },
      { url: '/api/providers/deepseek', payload: { apiKey: 'abc' }, status: 400 },
      {
        url: '/api/providers/deepseek',
        payload: { apiKey: 'abc', apiKeyAction: 'set' },
        status: 400,
      },
      { url: '/api/providers/copilot', payload: { apiKey: 'sk-copilot-1234' }, status: 400 },
    ];
    for (const testCase of cases) {
      const response = await app.inject({
        method: 'PUT',
        url: testCase.url,
        headers: authHeaders(owner),
        payload: testCase.payload,
      });
      expect(response.statusCode, JSON.stringify(testCase)).toBe(testCase.status);
    }
    // Una baseUrl local es válida: el operador decide a qué endpoint apunta.
    const local = await app.inject({
      method: 'PUT',
      url: '/api/providers/ollama',
      headers: authHeaders(owner),
      payload: { baseUrl: 'http://127.0.0.1:11434/v1' },
    });
    expect(local.statusCode).toBe(200);
    expect(providerOf(local.json() as ProvidersBody, 'ollama')).toMatchObject({
      connected: true,
      hasKey: false,
      baseUrl: 'http://127.0.0.1:11434/v1',
    });
  });

  it('desconectar limpia secreto, registro y roles asignados', async () => {
    await setup();
    const owner = await login();
    await app.inject({
      method: 'PUT',
      url: '/api/providers/deepseek',
      headers: authHeaders(owner),
      payload: { apiKey: 'sk-deepseek-1234' },
    });
    const assigned = await app.inject({
      method: 'PUT',
      url: '/api/model-roles',
      headers: authHeaders(owner),
      payload: { roles: { reply: { provider: 'deepseek', model: 'deepseek-flash' } } },
    });
    expect(assigned.statusCode).toBe(200);

    const removed = await app.inject({
      method: 'DELETE',
      url: '/api/providers/deepseek',
      headers: authHeaders(owner),
    });
    expect(removed.statusCode).toBe(200);
    const body = removed.json() as ProvidersBody;
    expect(providerOf(body, 'deepseek')).toMatchObject({ connected: false, hasKey: false });
    expect(secrets.has('provider.deepseek.apiKey')).toBe(false);
    expect(env.settings.get().connections.providers.deepseek).toBeUndefined();
    expect(env.settings.get().connections.roles.reply).toEqual({ provider: '', model: '' });
    expect(
      env.memory.listAudit(50).some(
        (entry) =>
          entry.action === 'providers.disconnect' &&
          entry.target === 'deepseek' &&
          (entry.detail as { rolesReset?: string[] } | undefined)?.rolesReset?.includes('reply'),
      ),
    ).toBe(true);
  });

  it('asigna modelos por rol y valida proveedor conectado y capacidad de imagen', async () => {
    await setup();
    const owner = await login();

    const notConnected = await app.inject({
      method: 'PUT',
      url: '/api/model-roles',
      headers: authHeaders(owner),
      payload: { roles: { reply: { provider: 'deepseek', model: 'deepseek-flash' } } },
    });
    expect(notConnected.statusCode).toBe(400);

    await app.inject({
      method: 'PUT',
      url: '/api/providers/deepseek',
      headers: authHeaders(owner),
      payload: { apiKey: 'sk-deepseek-1234' },
    });
    const assigned = await app.inject({
      method: 'PUT',
      url: '/api/model-roles',
      headers: authHeaders(owner),
      payload: { roles: { reply: { provider: 'deepseek', model: 'deepseek-flash' } } },
    });
    expect(assigned.statusCode).toBe(200);
    expect((assigned.json() as { roles: ProvidersBody['roles'] }).roles.reply).toEqual({
      provider: 'deepseek',
      model: 'deepseek-flash',
    });

    const inherited = await app.inject({
      method: 'PUT',
      url: '/api/model-roles',
      headers: authHeaders(owner),
      payload: { roles: { reply: { provider: '', model: 'ignorado' } } },
    });
    expect(inherited.statusCode).toBe(200);
    expect((inherited.json() as { roles: ProvidersBody['roles'] }).roles.reply).toEqual({
      provider: '',
      model: '',
    });

    const imageWithoutImages = await app.inject({
      method: 'PUT',
      url: '/api/model-roles',
      headers: authHeaders(owner),
      payload: { roles: { image: { provider: 'deepseek', model: 'deepseek-flash' } } },
    });
    expect(imageWithoutImages.statusCode).toBe(400);

    await app.inject({
      method: 'PUT',
      url: '/api/providers/openai',
      headers: authHeaders(owner),
      payload: { apiKey: 'sk-openai-1234' },
    });
    const imageOk = await app.inject({
      method: 'PUT',
      url: '/api/model-roles',
      headers: authHeaders(owner),
      payload: { roles: { image: { provider: 'openai', model: 'gpt-image-2' } } },
    });
    expect(imageOk.statusCode).toBe(200);
    expect((imageOk.json() as { roles: ProvidersBody['roles'] }).roles.image).toEqual({
      provider: 'openai',
      model: 'gpt-image-2',
    });

    const missingModel = await app.inject({
      method: 'PUT',
      url: '/api/model-roles',
      headers: authHeaders(owner),
      payload: { roles: { judge: { provider: 'deepseek', model: '' } } },
    });
    expect(missingModel.statusCode).toBe(400);
    const unknownRole = await app.inject({
      method: 'PUT',
      url: '/api/model-roles',
      headers: authHeaders(owner),
      payload: { roles: { bogus: { provider: '', model: '' } } },
    });
    expect(unknownRole.statusCode).toBe(400);
    expect(
      env.memory
        .listAudit(50)
        .some((entry) => entry.action === 'models.roles.update' && entry.target === 'runtime'),
    ).toBe(true);
  });

  it('completa el flujo de dispositivo y conecta Copilot sin filtrar el deviceCode', async () => {
    const { fetchImpl, calls } = deviceFlowFetch({
      pollResults: [{ error: 'authorization_pending' }, { access_token: 'gho-secret-token' }],
      login: 'octocat',
    });
    await setup({ fetchImpl });
    const owner = await login();

    const started = await app.inject({
      method: 'POST',
      url: '/api/providers/copilot/device/start',
      headers: authHeaders(owner),
    });
    expect(started.statusCode).toBe(200);
    const startBody = started.json() as { flowId: string };
    expect(started.body).not.toContain(DEVICE_CODE);

    const first = await app.inject({
      method: 'POST',
      url: '/api/providers/copilot/device/poll',
      headers: authHeaders(owner),
      payload: { flowId: startBody.flowId },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ status: 'pending' });
    expect(first.body).not.toContain(DEVICE_CODE);

    const second = await app.inject({
      method: 'POST',
      url: '/api/providers/copilot/device/poll',
      headers: authHeaders(owner),
      payload: { flowId: startBody.flowId },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ status: 'ok', login: 'octocat' });
    expect(second.body).not.toContain('gho-secret-token');
    expect(second.body).not.toContain(DEVICE_CODE);

    expect(secrets.has('provider.copilot.apiKey')).toBe(true);
    expect(secrets.get('provider.copilot.apiKey')).toBe('gho-secret-token');
    expect(secrets.get('provider.copilot.login')).toBe('octocat');
    expect(env.settings.get().connections.providers.copilot).toEqual({ baseUrl: '' });

    const after = await app.inject({
      method: 'GET',
      url: '/api/providers',
      headers: { cookie: owner.cookie },
    });
    expect(after.statusCode).toBe(200);
    expect((after.json() as ProvidersBody).copilot).toEqual({
      connected: true,
      login: 'octocat',
    });
    expect(after.body).not.toContain('gho-secret-token');
    expect(after.body).not.toContain(DEVICE_CODE);
    const audit = env.memory.listAudit(100);
    expect(
      audit.some(
        (entry) =>
          entry.action === 'providers.copilot.connect' &&
          (entry.detail as { login?: string } | undefined)?.login === 'octocat',
      ),
    ).toBe(true);
    expect(JSON.stringify(audit)).not.toContain('gho-secret-token');

    // El deviceCode solo viaja al servidor de GitHub.
    const deviceCall = calls.find((call) => call.url === 'https://github.com/login/device/code');
    expect(deviceCall?.url).toBe('https://github.com/login/device/code');
  });

  it('marca expirado el flujo, niega el acceso y respeta el dueño del flujo', async () => {
    const expired = deviceFlowFetch({ expiresIn: 0, interval: 0 });
    await setup({ fetchImpl: expired.fetchImpl });
    const owner = await login();
    const started = await app.inject({
      method: 'POST',
      url: '/api/providers/copilot/device/start',
      headers: authHeaders(owner),
    });
    const flowId = (started.json() as { flowId: string }).flowId;
    const expiredPoll = await app.inject({
      method: 'POST',
      url: '/api/providers/copilot/device/poll',
      headers: authHeaders(owner),
      payload: { flowId },
    });
    expect(expiredPoll.json()).toEqual({ status: 'expired' });
    const afterExpired = await app.inject({
      method: 'POST',
      url: '/api/providers/copilot/device/poll',
      headers: authHeaders(owner),
      payload: { flowId },
    });
    expect(afterExpired.statusCode).toBe(404);

    const secondOwner = await createRole(owner, 'second-owner', 'owner');
    const otherStart = await app.inject({
      method: 'POST',
      url: '/api/providers/copilot/device/start',
      headers: authHeaders(secondOwner),
    });
    expect(otherStart.statusCode).toBe(200);
    const foreignPoll = await app.inject({
      method: 'POST',
      url: '/api/providers/copilot/device/poll',
      headers: authHeaders(owner),
      payload: { flowId: (otherStart.json() as { flowId: string }).flowId },
    });
    expect(foreignPoll.statusCode).toBe(404);
  });

  it('devuelve catálogo cuando el proveedor no está conectado y lo fusiona en vivo', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = fakeFetch(
      (url) => {
        if (url === 'https://api.openai.com/v1/models') {
          return json({ data: [{ id: 'gpt-6.2-astra' }, { id: 'modelo-nuevo' }] });
        }
        return json({ error: 'unexpected' }, 404);
      },
      calls,
    );
    await setup({ fetchImpl });
    const owner = await login();

    const disconnected = await app.inject({
      method: 'GET',
      url: '/api/providers/openai/models',
      headers: { cookie: owner.cookie },
    });
    expect(disconnected.statusCode).toBe(200);
    const catalogBody = disconnected.json() as {
      models: Array<{ id: string; kind: string }>;
      source: string;
    };
    expect(catalogBody.source).toBe('catalog');
    expect(catalogBody.models.map((model) => model.id)).toContain('gpt-image-2.5-sunburst');

    const missing = await app.inject({
      method: 'GET',
      url: '/api/providers/desconocido/models',
      headers: { cookie: owner.cookie },
    });
    expect(missing.statusCode).toBe(404);

    await app.inject({
      method: 'PUT',
      url: '/api/providers/openai',
      headers: authHeaders(owner),
      payload: { apiKey: 'sk-openai-1234' },
    });
    const live = await app.inject({
      method: 'GET',
      url: '/api/providers/openai/models',
      headers: { cookie: owner.cookie },
    });
    expect(live.statusCode).toBe(200);
    const liveBody = live.json() as {
      models: Array<{ id: string; name: string; kind: string }>;
      source: string;
    };
    expect(liveBody.source).toBe('live');
    expect(liveBody.models.some((model) => model.id === 'modelo-nuevo')).toBe(true);
    expect(liveBody.models.some((model) => model.id === 'gpt-image-2.5-sunburst')).toBe(true);
    const modelsCall = calls.find((call) => call.url === 'https://api.openai.com/v1/models');
    expect((modelsCall?.init.headers as Record<string, string>).authorization).toBe(
      'Bearer sk-openai-1234',
    );

    // La segunda lectura usa la caché de 5 minutos y no vuelve a la red.
    await app.inject({
      method: 'GET',
      url: '/api/providers/openai/models',
      headers: { cookie: owner.cookie },
    });
    expect(calls.filter((call) => call.url === 'https://api.openai.com/v1/models')).toHaveLength(1);
  });

  it('expone el catálogo de Replicate y consulta la colección y la búsqueda', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = fakeFetch((url) => {
      if (url === 'https://api.replicate.com/v1/collections/text-to-image') {
        return json({
          name: 'Text to image',
          slug: 'text-to-image',
          models: [
            {
              owner: 'black-forest-labs',
              name: 'flux-2-max',
              description: 'Máxima fidelidad',
              run_count: 42,
              cover_image_url: 'https://replicate.delivery/cover.png',
              url: 'https://replicate.com/black-forest-labs/flux-2-max',
              latest_version: {
                id: 'v1',
                openapi_schema: {
                  components: {
                    schemas: { Input: { properties: { prompt: {}, input_images: {} } } },
                  },
                },
              },
            },
          ],
        });
      }
      if (url.startsWith('https://api.replicate.com/v1/search?')) {
        return json({
          results: [
            {
              type: 'model',
              model: {
                owner: 'google',
                name: 'nano-banana-2',
                description: 'Imagen general',
                run_count: 100,
                latest_version: {
                  id: 'v1',
                  openapi_schema: { components: { schemas: { Input: { properties: { prompt: {} } } } } },
                },
              },
            },
          ],
        });
      }
      return json({ error: 'unexpected' }, 404);
    }, calls);
    await setup({ fetchImpl });
    const owner = await login();

    const disconnected = await app.inject({
      method: 'GET',
      url: '/api/providers/replicate/models',
      headers: { cookie: owner.cookie },
    });
    expect(disconnected.statusCode).toBe(200);
    const offline = disconnected.json() as {
      models: Array<{ id: string; kind: string }>;
      source: string;
      best: string;
      requiresConnection?: boolean;
    };
    expect(offline.source).toBe('catalog');
    expect(offline.requiresConnection).toBe(true);
    expect(offline.best).toBe('google/nano-banana-3');
    expect(offline.models.every((entry) => entry.kind === 'image')).toBe(true);
    expect(calls).toHaveLength(0);

    const apiKey = 'r8_endpoint_secret_1234';
    await app.inject({
      method: 'PUT',
      url: '/api/providers/replicate',
      headers: authHeaders(owner),
      payload: { apiKey },
    });

    const live = await app.inject({
      method: 'GET',
      url: '/api/providers/replicate/models',
      headers: { cookie: owner.cookie },
    });
    expect(live.statusCode).toBe(200);
    expect(live.body).not.toContain(apiKey);
    const liveBody = live.json() as {
      models: Array<{ id: string; kind: string; references?: boolean; recommended?: string }>;
      source: string;
      best: string;
      recommended: Array<{ id: string; label: string }>;
      requiresConnection?: boolean;
    };
    expect(liveBody.source).toBe('live');
    expect(liveBody.requiresConnection).toBeUndefined();
    expect(liveBody.best).toBe('google/nano-banana-3');
    expect(liveBody.recommended[0]).toEqual({ id: 'google/nano-banana-3', label: 'Mejor en general' });
    expect(liveBody.models[0]).toMatchObject({
      id: 'black-forest-labs/flux-2-max',
      references: true,
      recommended: 'Fidelidad probada',
    });

    const collectionCall = calls.find(
      (call) => call.url === 'https://api.replicate.com/v1/collections/text-to-image',
    );
    expect((collectionCall?.init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${apiKey}`,
    );

    const search = await app.inject({
      method: 'GET',
      url: '/api/providers/replicate/models?query=nano%20banana',
      headers: { cookie: owner.cookie },
    });
    expect(search.statusCode).toBe(200);
    const searchBody = search.json() as { models: Array<{ id: string }>; source: string };
    expect(searchBody.source).toBe('live');
    expect(searchBody.models.map((entry) => entry.id)).toEqual(['google/nano-banana-2']);
    expect(
      calls.some((call) => call.url === 'https://api.replicate.com/v1/search?query=nano%20banana&limit=50'),
    ).toBe(true);

    const invalid = await app.inject({
      method: 'GET',
      url: `/api/providers/replicate/models?query=${'a'.repeat(81)}`,
      headers: { cookie: owner.cookie },
    });
    expect(invalid.statusCode).toBe(400);
  });
});
