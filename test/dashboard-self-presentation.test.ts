import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDashboard, type DashboardServer } from '../src/dashboard/server.js';
import { SelfPresentation } from '../src/human/selfPresentation.js';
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
let setAvatar: ReturnType<typeof vi.fn>;
let setBanner: ReturnType<typeof vi.fn>;

afterEach(async () => {
  await dashboard?.stop().catch(() => undefined);
  env?.cleanup();
});

// PNG 1×1 válido: solo importa la firma para `sniffImageMime`.
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function setup(): Promise<{ cookie: string; csrf: string }> {
  env = createTestEnv();
  const brain = new FakeBrain('ok');
  const metrics = new Metrics();
  const cost = new CostService(env.memory, env.settings, metrics);
  setAvatar = vi.fn();
  setBanner = vi.fn();
  const fakeClient = {
    user: {
      fetch: async () => ({
        displayAvatarURL: () => 'https://cdn.invalid/a.png',
        bannerURL: () => null,
      }),
      setAvatar,
      setBanner,
      displayAvatarURL: () => 'https://cdn.invalid/a.png',
    },
  } as never;
  const selfPresentation = new SelfPresentation({
    client: fakeClient,
    settings: env.settings,
    memory: env.memory,
    logger,
    getDir: () => env.dir,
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
    health: new HealthService(brain, env.memory, cost, metrics, logger, {}),
    capabilities: new CapabilityRegistry(env.db, env.memory, logger, metrics),
    secrets: new SecretStore({ db: env.db, file: `${env.dir}/secret.key` }),
    selfPresentation,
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
  return {
    cookie: (header ?? '').split(';')[0] ?? '',
    csrf: (response.json() as { csrf: string }).csrf,
  };
}

async function upload(cookie: string, csrf: string, name = 'retrato'): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/self-presentation/wardrobe',
    headers: { cookie, 'x-csrf-token': csrf },
    payload: { name, data: PNG_1X1 },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { image: { id: string } }).image.id;
}

describe('dashboard: presentación de Neisa', () => {
  it('exige sesión para leer la presentación', async () => {
    await setup();
    const response = await app.inject({ method: 'GET', url: '/api/self-presentation' });
    expect(response.statusCode).toBe(401);
  });

  it('devuelve configuración, estado actual y armario', async () => {
    const { cookie } = await setup();
    const response = await app.inject({ method: 'GET', url: '/api/self-presentation', headers: { cookie } });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      enabled: boolean;
      config: Record<string, unknown>;
      current: Record<string, unknown>;
      wardrobe: unknown[];
      limits: { avatar: { allowed: boolean }; banner: { allowed: boolean } };
    };
    expect(body.enabled).toBe(true);
    expect(body.config).toMatchObject({
      enabled: expect.any(Boolean),
      avatar: expect.any(Boolean),
      banner: expect.any(Boolean),
      dailyImageChanges: expect.any(Number),
    });
    expect(body.current).toMatchObject({
      avatarUrl: 'https://cdn.invalid/a.png',
      bannerUrl: null,
      status: 'online',
    });
    expect(body.wardrobe).toEqual([]);
    expect(body.limits.avatar).toHaveProperty('allowed');
    expect(body.limits.banner).toHaveProperty('waitMinutes');
  });

  it('sube una imagen al armario, aparece como candidata y se sirve', async () => {
    const { cookie, csrf } = await setup();
    const id = await upload(cookie, csrf);
    const list = await app.inject({ method: 'GET', url: '/api/self-presentation', headers: { cookie } });
    const body = list.json() as {
      candidates: Array<{ id: string; source: string; label: string }>;
      wardrobe: Array<{ id: string; name: string }>;
    };
    expect(body.wardrobe.map((image) => image.id)).toContain(id);
    expect(body.candidates.find((candidate) => candidate.id === `wardrobe:${id}`)?.source).toBe('wardrobe');
    const image = await app.inject({
      method: 'GET',
      url: `/api/self-presentation/candidates/${encodeURIComponent(`wardrobe:${id}`)}/image`,
      headers: { cookie },
    });
    expect(image.statusCode).toBe(200);
    expect(image.headers['content-type']).toContain('image/png');
    expect(image.headers['x-content-type-options']).toBe('nosniff');
    expect(image.headers['cache-control']).toContain('no-store');
    expect(image.rawPayload.length).toBeGreaterThan(8);
  });

  it('rechaza una imagen que no es PNG, JPEG o WEBP', async () => {
    const { cookie, csrf } = await setup();
    const response = await app.inject({
      method: 'POST',
      url: '/api/self-presentation/wardrobe',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { name: 'basura', data: Buffer.from('no soy una imagen').toString('base64') },
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: string }).error).toContain('PNG');
  });

  it('aplica una foto con setAvatar y lo audita', async () => {
    const { cookie, csrf } = await setup();
    const id = await upload(cookie, csrf);
    const response = await app.inject({
      method: 'POST',
      url: '/api/self-presentation/apply',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { kind: 'avatar', id: `wardrobe:${id}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true, kind: 'avatar' });
    expect(setAvatar).toHaveBeenCalledTimes(1);
    expect(setBanner).not.toHaveBeenCalled();
    const audit = env.memory.listAudit(50).find((row) => row.action === 'self.avatar');
    expect(audit?.target).toBe(`wardrobe:${id}`);
  });

  it('responde 400 si la imagen a aplicar no existe', async () => {
    const { cookie, csrf } = await setup();
    const response = await app.inject({
      method: 'POST',
      url: '/api/self-presentation/apply',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { kind: 'banner', id: 'wardrobe:noexiste' },
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: string }).error).toContain('no existe');
    expect(setBanner).not.toHaveBeenCalled();
  });

  it('fija el estatus en los ajustes', async () => {
    const { cookie, csrf } = await setup();
    const response = await app.inject({
      method: 'POST',
      url: '/api/self-presentation/status',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { status: 'idle', text: 'descansando', emoji: '🌙', activity: 'leyendo' },
    });
    expect(response.statusCode).toBe(200);
    const presence = env.settings.get().presence;
    expect(presence.status).toBe('idle');
    expect(presence.customStatus).toBe('descansando');
    expect(presence.customEmoji).toBe('🌙');
    // La actividad entra al frente de la rotación sin borrar el resto.
    expect(presence.activities[0]).toBe('leyendo');
  });

  it('quita una imagen del armario y audita el borrado', async () => {
    const { cookie, csrf } = await setup();
    const id = await upload(cookie, csrf);
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/self-presentation/wardrobe/${id}`,
      headers: { cookie, 'x-csrf-token': csrf },
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { wardrobe: unknown[] }).wardrobe).toEqual([]);
    expect(env.memory.listAudit(50).some((row) => row.action === 'self.wardrobe.remove' && row.target === id)).toBe(true);
    const again = await app.inject({
      method: 'DELETE',
      url: `/api/self-presentation/wardrobe/${id}`,
      headers: { cookie, 'x-csrf-token': csrf },
    });
    expect(again.statusCode).toBe(404);
  });
});
