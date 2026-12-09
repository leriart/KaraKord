import { createDashboard } from '../src/dashboard/server.js';
import { CapabilityRegistry } from '../src/capabilities/registry.js';
import { HealthService } from '../src/observability/health.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { SecretStore } from '../src/security/secrets.js';
import { logger } from '../src/logger.js';
import { ImageGenerationService } from '../src/actions/imageGeneration.js';
import { createTestEnv } from '../test/helpers/env.js';
import { FakeBrain } from '../test/helpers/fakeBrain.js';

/**
 * Dashboard local de desarrollo con datos falsos. No necesita token de
 * Discord ni base de producción. Útil para revisar la interfaz.
 *
 *   npm run dashboard:preview
 */
async function main(): Promise<void> {
  const env = createTestEnv({
    DASHBOARD_PORT: process.env.DASHBOARD_PREVIEW_PORT ?? '8899',
    DASHBOARD_HOST: '127.0.0.1',
    DASHBOARD_PASSWORD: process.env.DASHBOARD_PREVIEW_PASSWORD ?? 'kara-preview-123',
    LOG_LEVEL: 'error',
  });
  const brain = new FakeBrain('Hola desde el dashboard de desarrollo.');
  env.memory.upsertGuild('guild-preview', 'Comunidad KaraKord', null, 128);
  env.memory.ensureUser('user-preview', 'alex', 'Alex');
  env.memory.ensureChannel('channel-preview', 'guild-preview', 'general');
  for (const [index, content] of [
    'Hola, ¿cómo va todo?',
    'Estoy probando el dashboard nuevo.',
    'Se ve bastante mejor, ¿no?',
  ].entries()) {
    env.memory.recordMessage({
      id: `preview-message-${index}`,
      channelId: 'channel-preview',
      guildId: 'guild-preview',
      userId: index % 2 === 0 ? 'user-preview' : 'bot-preview',
      authorName: index % 2 === 0 ? 'Alex' : 'KaraKord',
      role: index % 2 === 0 ? 'user' : 'assistant',
      content,
      createdAt: Date.now() - (3 - index) * 60_000,
    });
  }
  await env.memory.saveFacts(
    'user-preview',
    [{ predicate: 'likes', object: 'el café de especialidad', confidence: 0.9, raw: '' }],
    {
      scope: 'guild',
      channelId: 'channel-preview',
      subjectName: 'Alex',
      source: 'preview',
    },
  );
  const metrics = new Metrics();
  const cost = new CostService(env.memory, env.settings, metrics);
  const health = new HealthService(brain, env.memory, cost, metrics, logger, {});
  const capabilities = new CapabilityRegistry(env.db, env.memory, logger, metrics);
  const secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
  const dashboard = await createDashboard({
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
    image: new ImageGenerationService({
      getConfig: () => ({ ...env.config.image, outputDir: `${env.dir}/images` }),
      logger,
    }),
    startedAt: Date.now(),
    version: 'preview',
  });
  await dashboard.start();
  const port = env.config.dashboard.port;
  const password = env.config.dashboard.password ?? 'kara-preview-123';
  console.log(`\n  KaraKord dashboard: http://127.0.0.1:${port}`);
  console.log(`  Usuario: owner`);
  console.log(`  Contraseña: ${password}\n`);
  const stop = async (): Promise<void> => {
    await dashboard.stop().catch(() => undefined);
    env.cleanup();
    process.exit(0);
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
