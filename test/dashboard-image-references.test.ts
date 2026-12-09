import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDashboard, type DashboardServer } from '../src/dashboard/server.js';
import { SecretStore } from '../src/security/secrets.js';
import { CapabilityRegistry } from '../src/capabilities/registry.js';
import { HealthService } from '../src/observability/health.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { ImageGenerationService } from '../src/actions/imageGeneration.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';

let env: TestEnv;
let dashboard: DashboardServer;
let app: FastifyInstance;

afterEach(async () => {
  await dashboard?.stop().catch(() => undefined);
  env?.cleanup();
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function setup(): Promise<void> {
  env = createTestEnv();
  const brain = new FakeBrain('Hola.');
  const metrics = new Metrics();
  const cost = new CostService(env.memory, env.settings, metrics);
  const health = new HealthService(brain, env.memory, cost, metrics, logger, {});
  const capabilities = new CapabilityRegistry(env.db, env.memory, logger, metrics);
  const secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
  const image = new ImageGenerationService({
    getConfig: () => ({ ...env.config.image, outputDir: `${env.dir}/images` }),
    logger,
  });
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
    image,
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


describe('dashboard: imágenes de referencia', () => {
  it('solo el owner las gestiona, con CSRF y validación de imagen', async () => {
    await setup();
    const owner = await login();
    const admin = await createRole(owner, 'admin-refs', 'admin');

    expect((await app.inject({ method: 'GET', url: '/api/image-references' })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/api/image-references', headers: { cookie: admin.cookie } }))
        .statusCode,
    ).toBe(403);

    const payload = { name: 'Apariencia', data: PNG.toString('base64') };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/image-references',
          headers: { cookie: owner.cookie },
          payload,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/image-references',
          headers: authHeaders(admin),
          payload,
        })
      ).statusCode,
    ).toBe(403);

    const notImage = await app.inject({
      method: 'POST',
      url: '/api/image-references',
      headers: authHeaders(owner),
      payload: { name: 'texto', data: Buffer.from('esto no es una imagen').toString('base64') },
    });
    expect(notImage.statusCode).toBe(400);

    const created = await app.inject({
      method: 'POST',
      url: '/api/image-references',
      headers: authHeaders(owner),
      payload,
    });
    expect(created.statusCode).toBe(200);
    const id = (created.json() as { reference: { id: string } }).reference.id;

    const listed = await app.inject({
      method: 'GET',
      url: '/api/image-references',
      headers: { cookie: owner.cookie },
    });
    expect(listed.json()).toMatchObject({ enabled: true, references: [{ id, mime: 'image/png' }] });

    const bytes = await app.inject({
      method: 'GET',
      url: `/api/image-references/${id}`,
      headers: { cookie: owner.cookie },
    });
    expect(bytes.statusCode).toBe(200);
    expect(bytes.headers['content-type']).toContain('image/png');
    expect(bytes.rawPayload.equals(PNG)).toBe(true);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/image-references/..%2F..%2Fsecret',
          headers: { cookie: owner.cookie },
        })
      ).statusCode,
    ).toBe(404);

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/image-references/${id}`,
      headers: authHeaders(owner),
    });
    expect(removed.statusCode).toBe(200);
    expect((removed.json() as { references: unknown[] }).references).toHaveLength(0);
    expect(
      env.memory.listAudit(30).some((entry) => entry.action === 'image.reference.add' && entry.target === id),
    ).toBe(true);
  });
});
