import { createDashboard } from '../src/dashboard/server.js';
import { CapabilityRegistry } from '../src/capabilities/registry.js';
import { HealthService } from '../src/observability/health.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { SecretStore } from '../src/security/secrets.js';
import { logger } from '../src/logger.js';
import { ImageGenerationService } from '../src/actions/imageGeneration.js';
import { SelfPresentation } from '../src/human/selfPresentation.js';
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
  const guild = '610000000000000001';
  const general = '810000000000000001';
  const dmChannel = '810000000000000002';
  const alex = '710000000000000001';
  const bot = '710000000000000009';
  const now = Date.now();
  env.memory.upsertGuild(guild, 'Comunidad KaraKord', null, 128);
  env.memory.ensureUser(alex, 'alex', 'Alex');
  env.memory.ensureChannel(general, guild, 'general');
  env.memory.ensureDmChannel(dmChannel, 'alex');
  const seed = (
    index: number,
    input: {
      channelId: string;
      guildId?: string;
      from: 'user' | 'bot';
      content: string;
      ago: number;
      replyToId?: string;
      isDm?: boolean;
      surface?: 'text' | 'voice' | 'dm';
      attachments?: Array<{ kind: 'image' | 'gif' | 'sticker' | 'audio' | 'video' | 'file'; url: string; name?: string }>;
    },
  ): string => {
    const id = `91000000000000${String(index).padStart(4, '0')}`;
    env.memory.recordMessage({
      id,
      channelId: input.channelId,
      ...(input.guildId ? { guildId: input.guildId } : {}),
      userId: input.from === 'user' ? alex : bot,
      authorName: input.from === 'user' ? 'Alex' : 'KaraKord',
      role: input.from === 'user' ? 'user' : 'assistant',
      content: input.content,
      createdAt: now - input.ago,
      ...(input.replyToId ? { replyToId: input.replyToId } : {}),
      ...(input.isDm ? { isDm: true } : {}),
      ...(input.surface ? { surface: input.surface } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
    });
    return id;
  };
  const first = seed(1, { channelId: general, guildId: guild, from: 'user', content: 'Hola, ¿cómo va todo? mira <#' + general + '>', ago: 600_000 });
  seed(2, { channelId: general, guildId: guild, from: 'bot', content: `Hola <@${alex}>, todo bien. Ya vi el canal.`, ago: 540_000, replyToId: first });
  seed(3, {
    channelId: general,
    guildId: guild,
    from: 'user',
    content: 'Mira este gif y esta foto',
    ago: 420_000,
    attachments: [
      { kind: 'gif', url: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', name: 'risa.gif' },
      { kind: 'image', url: 'data:image/gif;base64,R0lGODlhAQABAIAAAP8AAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', name: 'foto.png' },
      { kind: 'file', url: 'https://example.invalid/informe.pdf', name: 'informe.pdf' },
    ],
  });
  seed(4, { channelId: general, guildId: guild, from: 'bot', content: 'Qué bueno el gif jaja', ago: 400_000 });
  seed(5, { channelId: general, guildId: guild, from: 'user', content: 'Cuéntame en voz algo', ago: 300_000, surface: 'voice' });
  seed(6, { channelId: dmChannel, from: 'user', content: 'Te cuento algo por privado', ago: 200_000, isDm: true });
  const dmReply = seed(7, { channelId: dmChannel, from: 'bot', content: 'Te escucho, dime.', ago: 180_000, isDm: true });
  env.memory.audit({ actor: 'KaraKord', action: 'agent.send_dm', target: dmReply, detail: { ok: true } });
  env.memory.audit({ actor: 'KaraKord', action: 'agent.send_message', target: general, createdAt: now - 150_000, detail: { ok: false, error: 'Missing Permissions' } });
  env.memory.audit({ actor: 'KaraKord', action: 'agent.send_message', target: general, createdAt: now - 120_000, detail: { ok: false, error: 'límite de acciones por hora' } });
  env.memory.audit({ actor: 'KaraKord', action: 'reaction.add', target: general, createdAt: now - 100_000, detail: { ok: true } });
  env.memory.audit({ actor: 'KaraKord', action: 'voice.join', target: general, createdAt: now - 90_000, detail: { ok: true } });
  await env.memory.saveFacts(
    alex,
    [{ predicate: 'likes', object: 'el café de especialidad', confidence: 0.9, raw: '' }],
    {
      scope: 'guild',
      channelId: general,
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
    selfPresentation: new SelfPresentation({
      client: {
        user: {
          fetch: async () => ({ displayAvatarURL: () => 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', bannerURL: () => null }),
          setAvatar: async () => undefined,
          setBanner: async () => undefined,
        },
      } as never,
      settings: env.settings,
      memory: env.memory,
      logger,
      getDir: () => env.dir,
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
