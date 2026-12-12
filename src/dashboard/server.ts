import { timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, rm } from 'node:fs/promises';
import { basename, extname, isAbsolute, resolve, sep } from 'node:path';
import type { Client } from 'discord.js';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { Brain } from '../brain/types.js';
import type { CopilotNetOptions } from '../brain/copilot.js';
import { resolveConnection } from '../brain/roles.js';
import { BrainRouter } from '../brain/router.js';
import { buildDiscordMessages } from '../brain/context.js';
import { MODEL_CATALOG, MODEL_PROVIDERS } from '../brain/catalog.js';
import type { CapabilityRegistry } from '../capabilities/registry.js';
import type { Logger } from '../logger.js';
import { logBuffer } from '../logger.js';
import type { Db } from '../memory/db.js';
import type { MemoryStore } from '../memory/store.js';
import { backupDatabase } from '../observability/backup.js';
import type { CostService } from '../observability/cost.js';
import type { HealthService } from '../observability/health.js';
import type { Metrics } from '../observability/metrics.js';
import type { SecretStore } from '../security/secrets.js';
import { summarizeAccess } from '../security/access.js';
import { applyNickname } from '../actions/nickname.js';
import {
  aiConnectionSettingsSchema,
  privilegedAccessKeys,
  type SettingsService,
} from '../settings/service.js';
import { collectPresence } from '../actions/presence.js';
import type { VoiceManager } from '../voice/manager.js';
import type { TtsService } from '../voice/tts.js';
import type { SummaryService } from '../memory/summaries.js';
import { JobsRepo } from '../scheduler/jobs.js';
import type { Scheduler } from '../scheduler/scheduler.js';
import { BondMemory } from '../memory/bonds.js';
import { SocialMemory } from '../memory/social.js';
import { DashboardAuth, type DashboardSession } from './auth.js';
import { registerProviderRoutes, parseBaseUrl } from './providers.js';
import {
  buildInsights,
  cancelJob,
  exportPrivacyUser,
  getPrivacyUser,
  jobCounts,
  listAuditFiltered,
  retryJob,
  toJobView,
  updateConsent,
} from './operations.js';

export const SESSION_COOKIE = 'karakord_session';
const MAX_BODY = 1_000_000;

/**
 * Margen tras arrancar el proceso durante el cual un Discord aún no listo no
 * degrada `/healthz`. Sin esto, un healthcheck agresivo reinicia el contenedor
 * antes de que el gateway termine de conectar (bucle de arranque).
 */
export const HEALTH_READY_GRACE_MS = 90_000;

import type { MessageRecord } from '../memory/store.js';
import type { SelfPresentation } from '../human/selfPresentation.js';
import type { ImageGenerationService } from '../actions/imageGeneration.js';
import type { KnowledgeService } from '../memory/knowledge.js';
import {
  botActivity,
  chatFailures,
  enrichChatMessages,
  formatChatExportText,
  type ChatExportMessage,
} from './chats.js';

export interface DashboardDeps {
  config: AppConfig;
  db: Db;
  memory: MemoryStore;
  settings: SettingsService;
  brain: Brain;
  /** Cerebro opcional para probar la IA de decisión sin usar el de respuesta. */
  judgeBrain?: Brain;
  cost: CostService;
  metrics: Metrics;
  logger: Logger;
  health: HealthService;
  capabilities: CapabilityRegistry;
  summaries?: SummaryService;
  tts?: TtsService;
  voice?: VoiceManager;
  secrets: SecretStore;
  client?: Client;
  /** Runner de jobs; permite abortar un handler en vuelo al cancelarlo. */
  scheduler?: Pick<Scheduler, 'abort'>;
  image?: ImageGenerationService;
  /** Base de conocimiento del servidor. */
  knowledge?: KnowledgeService;
  /** Estatus, foto de perfil y banner que elige el bot. */
  selfPresentation?: SelfPresentation;
  invalidateBrain?: () => void;
  /** Solo para pruebas: inyecta `fetch` en el flujo de GitHub Copilot. */
  copilotNet?: CopilotNetOptions;
  startedAt: number;
  version?: string;
}

export interface DashboardServer {
  app: FastifyInstance;
  auth: DashboardAuth;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export async function createDashboard(deps: DashboardDeps): Promise<DashboardServer> {
  const app = Fastify({
    logger: false,
    bodyLimit: MAX_BODY,
    // `X-Forwarded-For` solo se cree si el salto inmediato es loopback (el
    // proxy local). Con `true` cualquier cliente directo podía falsificar su IP
    // y saltarse la allowlist y el rate limit. Un proxy en otra interfaz debe
    // ir en DASHBOARD_ALLOWED_IPS y no podrá reescribir la IP del cliente.
    trustProxy: deps.config.dashboard.trustProxy ? 'loopback' : false,
  });
  await app.register(cookie);
  const auth = new DashboardAuth(deps.db, deps.memory, {
    sessionHours: deps.config.dashboard.sessionHours,
    totpIssuer: deps.config.dashboard.totpIssuer,
    secrets: deps.secrets,
  });
  const secretConfigured = (name: string): boolean => {
    try {
      return deps.secrets.has(name);
    } catch {
      return false;
    }
  };
  let restartRequired = false;
  let fallbackJudgeBrain: BrainRouter | undefined;
  const apiKeyConfigured = (secretName: string, provider: string): boolean =>
    secretConfigured(secretName) ||
    Boolean(deps.config.ai.apiKey) ||
    (provider === 'openclaw' && Boolean(deps.config.karakord.gatewayToken));
  const connectionsView = (): Record<string, unknown> => {
    const settings = deps.settings.get();
    const primary = resolveConnection(settings, 'reply');
    return {
      useSeparateJudge: settings.connections.useSeparateJudge,
      // Lo que responde de verdad, ya resuelto por rol: la tarjeta del panel
      // no debe seguir enseñando la conexión heredada si el rol la sustituye.
      primary: {
        provider: primary.providerId || settings.connections.ai.provider,
        model: primary.model,
        source: primary.source,
        apiKeyConfigured: apiKeyConfigured(primary.secretName, primary.providerId || settings.connections.ai.provider),
      },
      ai: {
        ...settings.connections.ai,
        apiKeyConfigured: apiKeyConfigured('ai.apiKey', settings.connections.ai.provider),
      },
      judgeAi: {
        ...settings.connections.judgeAi,
        apiKeyConfigured: apiKeyConfigured('judgeAi.apiKey', settings.connections.judgeAi.provider),
      },
      discord: {
        ...settings.connections.discord,
        tokenConfigured: secretConfigured('discord.token') || Boolean(deps.config.discord.token),
        connected: Boolean(deps.client?.isReady()),
        user: deps.client?.user
          ? { id: deps.client.user.id, username: deps.client.user.username }
          : null,
      },
      restartRequired,
      security: {
        dashboardHost: deps.config.dashboard.host,
        allowedIps: [...deps.config.dashboard.allowedIps],
        trustProxy: deps.config.dashboard.trustProxy,
        totpIssuer: deps.config.dashboard.totpIssuer,
        metricsTokenConfigured: Boolean(deps.config.dashboard.metricsToken),
      },
    };
  };
  if (deps.config.dashboard.password) {
    auth.bootstrap('owner', deps.config.dashboard.password);
  }
  const limiter = new RateLimiter();
  const startedAt = deps.startedAt;

  app.addHook('onRequest', async (request, reply) => {
    applySecurityHeaders(reply, request, deps.config);
    const path = request.url.split('?')[0] ?? '/';
    if (
      deps.config.dashboard.allowedIps.size > 0 &&
      path !== '/health' &&
      path !== '/healthz' &&
      !deps.config.dashboard.allowedIps.has(clientIp(request))
    ) {
      return reply.code(403).send({ error: 'IP no autorizada' });
    }
    if (!request.url.startsWith('/api')) return;
    const ip = clientIp(request);
    const isLogin = request.url.startsWith('/api/login');
    const allowed = isLogin
      ? limiter.hit(`login:${ip}`, 8, 5 * 60_000)
      : limiter.hit(`api:${ip}`, 300, 60_000);
    if (!allowed) {
      return reply.code(429).send({ error: 'Demasiadas peticiones; espera un momento.' });
    }
  });

  app.addHook('onResponse', async (request, reply) => {
    deps.metrics.observe('karakord_http_duration_ms', reply.elapsedTime, {
      method: request.method,
      // Solo rutas registradas: la URL cruda de un 404 es cardinalidad sin
      // límite (scanners, ids aleatorios). Lo no emparejado va a `unmatched`.
      route: request.routeOptions.url ?? 'unmatched',
      status: String(reply.statusCode),
    });
  });

  // ------------------------------------------------------------- public
  app.get('/health', async (_request, reply) => {
    const snapshot = await deps.health.check();
    return reply.code(snapshot.ok ? 200 : 503).send(snapshot);
  });
  app.get('/healthz', async (_request, reply) => {
    try {
      const stats = deps.memory.stats();
      // Liveness con Discord: si hay token configurado pero el cliente no está
      // listo, el bot no puede hacer su trabajo. Durante los primeros 90 s tras
      // arrancar se tolera (`withinGrace`) para no reiniciar en bucle antes de
      // que el gateway conecte. Sin token (modo configuración) se considera
      // sano para no reiniciar el contenedor mientras el operador configura.
      const withinGrace = Date.now() - startedAt < HEALTH_READY_GRACE_MS;
      let discord:
        | { status: 'unmanaged' | 'unconfigured' | 'ready' | 'down'; withinGrace?: boolean }
        | undefined;
      let discordOk = true;
      if (deps.client) {
        const configured =
          Boolean(deps.config.discord.token) || secretConfigured('discord.token');
        const ready = deps.client.isReady();
        const status = !configured ? 'unconfigured' : ready ? 'ready' : 'down';
        discord = { status };
        if (status === 'down') discord.withinGrace = withinGrace;
        discordOk = !configured || ready || withinGrace;
      }
      return reply.code(discordOk ? 200 : 503).send({
        ok: discordOk,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1_000),
        database: { messages: stats.messages, facts: stats.facts },
        ...(discord ? { discord } : {}),
      });
    } catch (error) {
      return reply.code(503).send({ ok: false, error: 'database' });
    }
  });
  app.get('/version', async () => ({
    name: 'KaraKord',
    version: deps.version ?? '0.1.0',
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1_000),
    node: process.version,
  }));
  app.get('/metrics', async (request, reply) => {
    if (!metricsAllowed(request, deps.config)) {
      return reply.code(403).send({ error: 'Metricas restringidas' });
    }
    return reply.type('text/plain; version=0.0.4; charset=utf-8').send(deps.metrics.prometheus());
  });

  // --------------------------------------------------------------- auth
  app.post('/api/login', async (request, reply) => {
    const body = loginSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Credenciales invalidas' });
    try {
      const { token, session } = auth.login(
        body.data.username,
        body.data.password,
        body.data.code,
        clientIp(request),
      );
      setSessionCookie(reply, token, deps.config);
      return { user: session.user, csrf: session.csrf, expiresAt: session.expiresAt };
    } catch (error) {
      const status = typeof (error as { status?: unknown }).status === 'number' ? (error as { status: number }).status : 401;
      return reply.code(status).send({
        error: error instanceof Error ? error.message : 'No autorizado',
        totpRequired: Boolean((error as { totpRequired?: boolean }).totpRequired),
      });
    }
  });

  app.post('/api/logout', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'viewer');
    if (!session) return;
    auth.logout(request.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/me', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    return { user: session.user, csrf: session.csrf, expiresAt: session.expiresAt };
  });
  app.get('/api/models', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    return { providers: MODEL_PROVIDERS, models: MODEL_CATALOG };
  });

  registerProviderRoutes(app, deps, {
    requireRole: (request, reply, role) => requireRole(request, reply, auth, role),
    requireMutation: (request, reply, role) => requireMutation(request, reply, auth, role),
    clientIp,
    validationMessage,
  });

  // ------------------------------------------------------------- overview
  app.get('/api/overview', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    const query = z
      .object({ guildId: z.string().min(1).max(32).optional() })
      .safeParse(request.query);
    const guildId = query.success ? query.data.guildId : undefined;
    const health = await deps.health.check();
    const stats = deps.memory.stats(guildId);
    const cost = deps.cost.snapshot(guildId);
    const latency = deps.metrics.histogram('karakord_response_latency_ms');
    const voiceSessions = (deps.voice?.status() ?? []).filter(
      (session) => !guildId || session.guildId === guildId,
    );
    const selected = guildId ? deps.client?.guilds.cache.get(guildId) : undefined;
    const savedGuild = guildId ? deps.memory.getGuild(guildId) : null;
    return {
      version: deps.version ?? '0.1.0',
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1_000),
      health,
      stats,
      cost,
      latency,
      voice: voiceSessions,
      identity: deps.settings.get().identity,
      filter: {
        guildId: guildId ?? null,
        guildName: selected?.name ?? savedGuild?.name ?? null,
        lastActivity: deps.memory.lastActivity(guildId),
      },
      discord: {
        connected: Boolean(deps.client?.isReady()),
        guilds: deps.client?.guilds.cache.size ?? 0,
        user: deps.client?.user
          ? { id: deps.client.user.id, username: deps.client.user.username }
          : null,
      },
      access: summarizeAccess(deps.settings.get()),
      paused: deps.settings.get().behavior.paused,
      ai: {
        provider: deps.settings.get().connections.ai.provider,
        baseUrl: deps.settings.get().connections.ai.baseUrl,
        model: deps.settings.get().connections.ai.model,
        applicationId: deps.client?.application?.id ?? deps.config.discord.clientId ?? '',
        apiKeyConfigured: secretConfigured('ai.apiKey') || Boolean(deps.config.ai.apiKey),
      },
      // Modelo que responde de verdad, ya resuelto por rol.
      primary: (() => {
        const settings = deps.settings.get();
        const resolved = resolveConnection(settings, 'reply');
        const provider = resolved.providerId || settings.connections.ai.provider;
        return {
          provider,
          model: resolved.model,
          source: resolved.source,
          apiKeyConfigured:
            secretConfigured(resolved.secretName) ||
            Boolean(deps.config.ai.apiKey) ||
            provider === 'openclaw',
        };
      })(),
      memory: {
        topK: deps.settings.get().memory.recallTopK,
        minConfidence: deps.settings.get().memory.minConfidence,
      },
      decisions: deps.metrics
        .snapshot()
        .counters.filter(
          (entry) =>
            entry.name === 'karakord_decisions_total' && (!guildId || entry.labels.guild === guildId),
        ),
      gateway: {
        url: deps.config.karakord.gatewayUrl,
        agent: deps.config.karakord.agentId,
        tokenConfigured: Boolean(deps.config.karakord.gatewayToken),
      },
      user: session.user,
    };
  });

  // --------------------------------------------------------------- control
  app.get('/api/control', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    return { paused: deps.settings.get().behavior.paused };
  });

  app.post('/api/control/pause', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const body = z.object({ paused: z.boolean() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Estado de pausa invalido' });
    const settings = deps.settings.update(
      { behavior: { paused: body.data.paused } },
      session.user.username,
      clientIp(request),
    );
    deps.memory.audit({
      actor: session.user.username,
      action: 'control.pause',
      target: 'runtime',
      detail: { paused: settings.behavior.paused },
      ip: clientIp(request),
    });
    return { paused: settings.behavior.paused };
  });

  // ------------------------------------------------------------ tareas (jobs)
  app.get('/api/jobs', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({
        status: z.preprocess(
          (value) => (value === '' ? undefined : value),
          z.enum(['pending', 'running', 'done', 'failed', 'cancelled']).optional(),
        ),
        limit: z.preprocess(
          (value) => (value === '' ? undefined : value),
          z.coerce.number().int().min(1).max(200).default(100),
        ),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    const repo = new JobsRepo(deps.db);
    const jobs = repo.list({ status: query.data.status, limit: query.data.limit });
    return { jobs: jobs.map(toJobView), counts: jobCounts(deps.db) };
  });

  app.post('/api/jobs/:id/cancel', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = z.object({ id: z.string().min(1).max(100) }).safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'Tarea no encontrada' });
    const repo = new JobsRepo(deps.db);
    if (!cancelJob(repo, params.data.id, deps.scheduler)) {
      return reply.code(404).send({ error: 'Tarea no encontrada' });
    }
    deps.memory.audit({
      actor: session.user.username,
      action: 'jobs.cancel',
      target: params.data.id,
      ip: clientIp(request),
    });
    return { ok: true };
  });

  app.post('/api/jobs/:id/retry', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = z.object({ id: z.string().min(1).max(100) }).safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'Tarea no encontrada' });
    if (!retryJob(deps.db, params.data.id)) {
      return reply.code(404).send({ error: 'Tarea no encontrada' });
    }
    deps.memory.audit({
      actor: session.user.username,
      action: 'jobs.retry',
      target: params.data.id,
      ip: clientIp(request),
    });
    return { ok: true };
  });

  // -------------------------------------------------------------- histórico
  app.get('/api/insights', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    const query = z
      .object({
        days: z.preprocess(
          (value) => (value === '' ? undefined : value),
          z.coerce.number().int().min(1).max(90).default(14),
        ),
        guildId: z.preprocess(
          (value) => (value === '' ? undefined : value),
          z.string().min(1).max(32).optional(),
        ),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    return buildInsights(deps.db, {
      days: query.data.days,
      guildId: query.data.guildId,
      timezone: deps.config.karakord.timezone,
    });
  });

  // -------------------------------------------------- privacidad/consentimiento
  const privacyParams = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

  app.get('/api/privacy/users/:id', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const params = privacyParams.safeParse(request.params);
    const query = z
      .object({
        guildId: z.preprocess(
          (value) => (value === '' ? undefined : value),
          z.string().min(1).max(32).optional(),
        ),
      })
      .safeParse(request.query);
    if (!params.success || !query.success) {
      return reply.code(400).send({ error: 'Parametros invalidos' });
    }
    const user = getPrivacyUser(deps.db, params.data.id, query.data.guildId);
    if (!user) return reply.code(404).send({ error: 'Usuario no encontrado' });
    return user;
  });

  app.put('/api/privacy/users/:id/consent', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = privacyParams.safeParse(request.params);
    const body = z
      .object({
        guildId: z.string().min(1).max(32).optional(),
        memory: z.boolean().optional(),
        dm: z.boolean().optional(),
        proactive: z.boolean().optional(),
      })
      .safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.code(400).send({ error: 'Parametros invalidos' });
    }
    if (!deps.memory.getUser(params.data.id)) {
      return reply.code(404).send({ error: 'Usuario no encontrado' });
    }
    const consent = updateConsent(deps.db, {
      userId: params.data.id,
      guildId: body.data.guildId,
      memory: body.data.memory,
      dm: body.data.dm,
      proactive: body.data.proactive,
    });
    deps.memory.audit({
      actor: session.user.username,
      action: 'privacy.consent.update',
      target: params.data.id,
      detail: { guildId: body.data.guildId ?? '', ...consent },
      ip: clientIp(request),
    });
    return { consent };
  });

  app.get('/api/privacy/users/:id/export', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'owner');
    if (!session) return;
    const params = privacyParams.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'Usuario no encontrado' });
    const data = exportPrivacyUser(deps.db, params.data.id);
    if (!data) return reply.code(404).send({ error: 'Usuario no encontrado' });
    deps.memory.audit({
      actor: session.user.username,
      action: 'privacy.export',
      target: params.data.id,
      detail: {
        profiles: data.profiles.length,
        facts: data.facts.length,
        commitments: data.commitments.length,
        relationships: data.relationships.length,
      },
      ip: clientIp(request),
    });
    return reply
      .type('application/json; charset=utf-8')
      .header(
        'content-disposition',
        `attachment; filename="karakord-user-${params.data.id}.json"`,
      )
      .header('cache-control', 'no-store')
      .send(data);
  });

  app.get('/api/presence', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    const parsed = z.object({ guildId: z.string().min(1).max(32) }).safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'guildId invalido' });
    const guild = deps.client?.guilds.cache.get(parsed.data.guildId);
    if (!guild) return reply.code(404).send({ error: 'servidor no encontrado' });
    return collectPresence(guild, { limit: 20 });
  });

/** Describe cada mensaje (voz, dibujo, adjuntos) para pintarlo en el panel. */
function describeChatMessages<T extends MessageRecord>(
  messages: T[],
): Array<T & { kind: string; body: string; label?: string }> {
  return messages.map((message) => {
    const described = describeMessageContent(message.content ?? '');
    return {
      ...message,
      ...described,
      ...(message.attachments && message.attachments.length > 0
        ? {
            attachments: message.attachments,
            kind: message.attachments[0]?.kind === 'image' ? 'image' : described.kind,
          }
        : {}),
    };
  });
}

/**
 * Separa la etiqueta interna del mensaje para que el panel muestre el contenido
 * real: una nota de voz, un dibujo o un texto normal.
 */
function describeMessageContent(content: string): {
  kind: 'text' | 'voice' | 'image' | 'poll';
  body: string;
  label?: string;
} {
  const voice = /^\[nota de voz(?: por MD para ([^\]]+))?\]\s*([\s\S]*)$/i.exec(content);
  if (voice) {
    return { kind: 'voice', body: voice[2] ?? '', label: voice[1] ? `Nota de voz para ${voice[1]}` : 'Nota de voz' };
  }
  const drawing = /^\[Envié un dibujo:\s*([\s\S]*)\]$/.exec(content) ?? /^\[dibujo:\s*([\s\S]*)\]$/i.exec(content);
  if (drawing) return { kind: 'image', body: drawing[1] ?? '', label: 'Dibujo' };
  const poll = /^\[Encuesta\]\s*([\s\S]*)$/.exec(content);
  if (poll) return { kind: 'poll', body: poll[1] ?? '', label: 'Encuesta' };
  return { kind: 'text', body: content };
}

  // -------------------------------------------------------------- gallery
  app.get('/api/gallery', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    if (!deps.image) return { items: [], enabled: false };
    const parsed = z.object({ limit: z.coerce.number().int().min(1).max(200).optional() }).safeParse(
      request.query,
    );
    const limit = parsed.success ? (parsed.data.limit ?? 60) : 60;
    const records = await deps.image.gallery(limit);
    return {
      enabled: true,
      items: records.map((record) => ({
        id: record.id,
        prompt: record.prompt,
        promptUsed: record.promptUsed ?? record.prompt,
        model: record.model,
        corrections: record.corrections,
        createdAt: record.createdAt,
        ...(record.guildId ? { guildId: record.guildId } : {}),
        channelId: record.channelId,
        ...(record.parentId ? { parentId: record.parentId } : {}),
      })),
    };
  });

  // -------------------------------------------- referencias de imagen (owner)
  app.get('/api/image-references', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'owner');
    if (!session) return;
    if (!deps.image) return { enabled: false, references: [], max: 8 };
    return { enabled: true, references: await deps.image.listReferenceImages(), max: 8 };
  });

  app.get('/api/image-references/:id', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'owner');
    if (!session) return;
    const params = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).safeParse(request.params);
    if (!params.success || !deps.image) return reply.code(404).send({ error: 'Referencia no encontrada' });
    const found = await deps.image.readReferenceImage(params.data.id);
    if (!found) return reply.code(404).send({ error: 'Referencia no encontrada' });
    return reply
      .type(found.reference.mime)
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(found.data);
  });

  app.post('/api/image-references', { bodyLimit: 12 * 1024 * 1024 }, async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    if (!deps.image) return reply.code(400).send({ error: 'La generación de imágenes no está disponible' });
    const body = z
      .object({
        name: z.string().min(1).max(120),
        // Imagen en base64 (sin prefijo data:). 8 MB como máximo una vez decodificada.
        data: z.string().min(16).max(11_500_000).regex(/^[A-Za-z0-9+/=\s]+$/),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Imagen invalida' });
    try {
      const reference = await deps.image.addReferenceImage({
        name: body.data.name,
        data: Buffer.from(body.data.data, 'base64'),
      });
      deps.memory.audit({
        actor: session.user.username,
        action: 'image.reference.add',
        target: reference.id,
        detail: { mime: reference.mime, bytes: reference.bytes },
        ip: clientIp(request),
      });
      return { reference, references: await deps.image.listReferenceImages() };
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.delete('/api/image-references/:id', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    const params = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).safeParse(request.params);
    if (!params.success || !deps.image) return reply.code(404).send({ error: 'Referencia no encontrada' });
    if (!(await deps.image.removeReferenceImage(params.data.id))) {
      return reply.code(404).send({ error: 'Referencia no encontrada' });
    }
    deps.memory.audit({
      actor: session.user.username,
      action: 'image.reference.remove',
      target: params.data.id,
      ip: clientIp(request),
    });
    return { references: await deps.image.listReferenceImages() };
  });

  app.get('/api/gallery/:id', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    if (!deps.image) return reply.code(404).send({ error: 'galería desactivada' });
    const params = z.object({ id: z.string().min(1).max(80) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'id inválido' });
    const record = await deps.image.findImage(params.data.id);
    if (!record) return reply.code(404).send({ error: 'no encontrado' });
    try {
      const bytes = await readFile(record.path);
      const ext = extname(record.path).toLowerCase();
      const type = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
      return reply
        .header('content-type', type)
        .header('cache-control', 'private, max-age=3600')
        .send(bytes);
    } catch {
      return reply.code(404).send({ error: 'archivo no disponible' });
    }
  });

  app.delete('/api/gallery/:id', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    if (!deps.image) return reply.code(404).send({ error: 'galería desactivada' });
    const params = z.object({ id: z.string().min(1).max(80) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'id inválido' });
    if (!(await deps.image.removeImage(params.data.id))) {
      return reply.code(404).send({ error: 'no encontrado' });
    }
    deps.memory.audit({
      actor: session.user.username,
      action: 'gallery.remove',
      target: params.data.id,
      ip: clientIp(request),
    });
    return { removed: params.data.id };
  });

  // ------------------------- presentación de Neisa (estatus, foto y banner)
  // El servicio `SelfPresentation` valida formatos y límites; estas rutas solo
  // exponen su estado y dejan al owner aplicar cambios a mano.
  const SELF_CANDIDATE_ID = /^(drawing|wardrobe):[A-Za-z0-9_-]{1,80}$/;

  app.get('/api/self-presentation', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    if (!deps.selfPresentation) return { enabled: false };
    const presentation = deps.selfPresentation;
    return {
      enabled: true,
      config: deps.settings.get().presence.selfExpression,
      current: await presentation.current(),
      candidates: await presentation.candidates(),
      wardrobe: await presentation.listWardrobe(),
      limits: {
        avatar: presentation.imageLimit('avatar'),
        banner: presentation.imageLimit('banner'),
      },
    };
  });

  app.get('/api/self-presentation/candidates/:id/image', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const params = z.object({ id: z.string().regex(SELF_CANDIDATE_ID) }).safeParse(request.params);
    if (!params.success || !deps.selfPresentation) {
      return reply.code(404).send({ error: 'Imagen no encontrada' });
    }
    const found = await deps.selfPresentation.readCandidate(params.data.id);
    if (!found) return reply.code(404).send({ error: 'Imagen no encontrada' });
    return reply
      .type(found.mime)
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(found.data);
  });

  app.post('/api/self-presentation/wardrobe', { bodyLimit: 12 * 1024 * 1024 }, async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    if (!deps.selfPresentation) {
      return reply.code(400).send({ error: 'La presentación no está disponible' });
    }
    const body = z
      .object({
        name: z.string().min(1).max(120),
        // Imagen en base64 (sin prefijo data:). 8 MB como máximo una vez decodificada.
        data: z.string().min(16).max(11_500_000).regex(/^[A-Za-z0-9+/=\s]+$/),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Imagen invalida' });
    try {
      const image = await deps.selfPresentation.addToWardrobe({
        name: body.data.name,
        data: Buffer.from(body.data.data, 'base64'),
      });
      deps.memory.audit({
        actor: session.user.username,
        action: 'self.wardrobe.add',
        target: image.id,
        detail: { mime: image.mime, bytes: image.bytes },
        ip: clientIp(request),
      });
      return { image, wardrobe: await deps.selfPresentation.listWardrobe() };
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.delete('/api/self-presentation/wardrobe/:id', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    const params = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).safeParse(request.params);
    if (!params.success || !deps.selfPresentation) {
      return reply.code(404).send({ error: 'Imagen no encontrada' });
    }
    if (!(await deps.selfPresentation.removeFromWardrobe(params.data.id))) {
      return reply.code(404).send({ error: 'Imagen no encontrada' });
    }
    deps.memory.audit({
      actor: session.user.username,
      action: 'self.wardrobe.remove',
      target: params.data.id,
      ip: clientIp(request),
    });
    return { wardrobe: await deps.selfPresentation.listWardrobe() };
  });

  app.post('/api/self-presentation/apply', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    if (!deps.selfPresentation) {
      return reply.code(400).send({ error: 'La presentación no está disponible' });
    }
    const body = z
      .object({ kind: z.enum(['avatar', 'banner']), id: z.string().regex(SELF_CANDIDATE_ID) })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Datos invalidos' });
    const result = await deps.selfPresentation.setImage(body.data.kind, body.data.id, {
      actor: session.user.username,
      reason: 'elegido desde el panel',
      force: true,
    });
    if (!result.ok) {
      return reply.code(400).send({ error: result.error ?? 'No se pudo aplicar la imagen' });
    }
    return { ok: true, kind: body.data.kind };
  });

  app.post('/api/self-presentation/status', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    if (!deps.selfPresentation) {
      return reply.code(400).send({ error: 'La presentación no está disponible' });
    }
    const body = z
      .object({
        status: z.enum(['online', 'idle', 'dnd', 'invisible']).optional(),
        text: z.string().max(200).optional(),
        emoji: z.string().max(32).optional(),
        activity: z.string().max(200).optional(),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Datos invalidos' });
    const result = deps.selfPresentation.setStatus(body.data, {
      actor: session.user.username,
      force: true,
    });
    if (!result.ok) {
      return reply.code(400).send({ error: result.error ?? 'No se pudo cambiar el estatus' });
    }
    return { ok: true, applied: result.applied };
  });

  // ------------------------------------------------------------- settings
  app.get('/api/settings', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    return { settings: deps.settings.get(), csrf: session.csrf };
  });

  app.put('/api/settings', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    // Los admins pueden ajustar la configuración operativa, pero los dueños del
    // bot (ownerUsers/adminUsers) solo los cambia un owner desde el dashboard.
    const privileged = privilegedAccessKeys(request.body);
    if (privileged.length > 0 && session.user.role !== 'owner') {
      deps.memory.audit({
        actor: session.user.username,
        action: 'settings.access.denied',
        target: 'runtime',
        detail: { fields: privileged },
        ip: clientIp(request),
      });
      return reply.code(403).send({ error: 'Permisos insuficientes' });
    }
    try {
      const beforeAccess = privileged.length > 0 ? deps.settings.get().access : null;
      const settings = deps.settings.update(request.body, session.user.username, clientIp(request));
      if (beforeAccess) {
        deps.memory.audit({
          actor: session.user.username,
          action: 'settings.access.update',
          target: 'runtime',
          detail: {
            ownerUsers: accessDelta(beforeAccess.ownerUsers, settings.access.ownerUsers),
            adminUsers: accessDelta(beforeAccess.adminUsers, settings.access.adminUsers),
          },
          ip: clientIp(request),
        });
      }
      return { settings };
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.post('/api/settings/reset', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    return { settings: deps.settings.reset(session.user.username, clientIp(request)) };
  });

  app.get('/api/guild-persona', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const parsed = z.object({ guildId: z.string().min(1).max(32) }).safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'guildId invalido' });
    const override = deps.memory.getGuildPersona(parsed.data.guildId);
    return {
      guildId: parsed.data.guildId,
      override,
      effective: { ...deps.settings.get().identity, ...(override ?? {}) },
    };
  });

  app.put('/api/guild-persona', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const parsed = z
      .object({
        guildId: z.string().min(1).max(32),
        name: z.string().min(1).max(32).optional(),
        nickname: z.string().max(32).optional(),
        tone: z.string().max(500).optional(),
        systemPrompt: z.string().max(20_000).optional(),
        language: z.enum(['es', 'en', 'auto']).optional(),
      })
      .safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: validationMessage(parsed.error) });
    const { guildId, ...patch } = parsed.data;
    const persona = deps.memory.setGuildPersona(guildId, patch);
    if (patch.nickname !== undefined) {
      const guild = deps.client?.guilds.cache.get(guildId);
      const me = guild?.members.me;
      if (me) await me.setNickname(patch.nickname || null).catch(() => undefined);
    }
    deps.memory.audit({
      actor: session.user.username,
      action: 'guild.persona.update',
      target: guildId,
      detail: patch,
      ip: clientIp(request),
    });
    return { guildId, persona, effective: { ...deps.settings.get().identity, ...persona } };
  });

  // ---------------------------------------------------------- connections
  app.get('/api/connections', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    return connectionsView();
  });

  app.put('/api/connections', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const parsed = connectionsSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: validationMessage(parsed.error) });
    const { ai = {}, judgeAi = {}, useSeparateJudge, discord = {} } = parsed.data;
    // Misma validación que /api/providers: una baseUrl mal formada o con
    // credenciales no debe llegar a guardarse y romper el cerebro después.
    if (ai.baseUrl !== undefined) {
      const check = parseBaseUrl(ai.baseUrl);
      if (!check.ok) return reply.code(400).send({ error: check.error });
    }
    if (judgeAi.baseUrl !== undefined) {
      const check = parseBaseUrl(judgeAi.baseUrl);
      if (!check.ok) return reply.code(400).send({ error: `juez: ${check.error}` });
    }
    const aiPatch: Record<string, unknown> = {};
    const judgeAiPatch: Record<string, unknown> = {};
    for (const key of AI_CONNECTION_FIELDS) {
      if (ai[key] !== undefined) aiPatch[key] = ai[key];
      if (judgeAi[key] !== undefined) judgeAiPatch[key] = judgeAi[key];
    }
    const discordPatch: Record<string, unknown> = {};
    if (discord.clientId !== undefined) discordPatch.clientId = discord.clientId;
    if (discord.guildId !== undefined) discordPatch.guildId = discord.guildId;
    let discordChanged = Object.keys(discordPatch).length > 0;
    let aiChanged = Object.keys(aiPatch).length > 0;
    let judgeChanged = Object.keys(judgeAiPatch).length > 0;

    const aiKeyAction = ai.apiKeyAction ?? (ai.apiKey ? 'set' : 'keep');
    if (aiKeyAction === 'set') {
      if (!ai.apiKey || ai.apiKey.length < 4) return reply.code(400).send({ error: 'API key invalida' });
      deps.secrets.set('ai.apiKey', ai.apiKey);
      aiChanged = true;
    } else if (aiKeyAction === 'clear') {
      deps.secrets.delete('ai.apiKey');
      aiChanged = true;
    }

    const judgeKeyAction = judgeAi.apiKeyAction ?? (judgeAi.apiKey ? 'set' : 'keep');
    if (judgeKeyAction === 'set') {
      if (!judgeAi.apiKey || judgeAi.apiKey.length < 4) {
        return reply.code(400).send({ error: 'API key del juez invalida' });
      }
      deps.secrets.set('judgeAi.apiKey', judgeAi.apiKey);
      judgeChanged = true;
    } else if (judgeKeyAction === 'clear') {
      deps.secrets.delete('judgeAi.apiKey');
      judgeChanged = true;
    }

    const tokenAction = discord.tokenAction ?? (discord.token ? 'set' : 'keep');
    if (tokenAction === 'set') {
      if (!discord.token || discord.token.length < 20) {
        return reply.code(400).send({ error: 'Token de Discord invalido' });
      }
      deps.secrets.set('discord.token', discord.token);
      discordChanged = true;
    } else if (tokenAction === 'clear') {
      deps.secrets.delete('discord.token');
      discordChanged = true;
    }

    const connectionsPatch: Record<string, unknown> = {
      ...(Object.keys(aiPatch).length > 0 ? { ai: aiPatch } : {}),
      ...(Object.keys(judgeAiPatch).length > 0 ? { judgeAi: judgeAiPatch } : {}),
      ...(useSeparateJudge !== undefined ? { useSeparateJudge } : {}),
      ...(Object.keys(discordPatch).length > 0 ? { discord: discordPatch } : {}),
    };
    if (Object.keys(connectionsPatch).length > 0) {
      deps.settings.update(
        { connections: connectionsPatch },
        session.user.username,
        clientIp(request),
      );
    }
    if (aiChanged || judgeChanged || useSeparateJudge !== undefined) deps.invalidateBrain?.();
    restartRequired ||= discordChanged;
    deps.memory.audit({
      actor: session.user.username,
      action: 'connections.update',
      target: 'runtime',
      detail: {
        aiFields: Object.keys(aiPatch),
        aiKeyAction,
        judgeAiFields: Object.keys(judgeAiPatch),
        judgeKeyAction,
        useSeparateJudge: useSeparateJudge ?? deps.settings.get().connections.useSeparateJudge,
        discordFields: Object.keys(discordPatch),
        tokenAction,
        restartRequired: discordChanged,
      },
      ip: clientIp(request),
    });
    return connectionsView();
  });

  app.post('/api/connections/test/ai', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const body = z
      .object({ target: z.enum(['reply', 'judge']).default('reply') })
      .safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'Objetivo de prueba invalido' });
    const target = body.data.target;
    const settings = deps.settings.get().connections;
    const effective = target === 'judge' && settings.useSeparateJudge ? settings.judgeAi : settings.ai;
    const brain =
      target === 'judge'
        ? deps.judgeBrain ??
          (settings.useSeparateJudge
            ? fallbackJudgeBrain ??= new BrainRouter(deps.settings, deps.secrets, deps.config, 'judge')
            : deps.brain)
        : deps.brain;
    const started = Date.now();
    try {
      const result = await brain.chat({
        sessionKey: 'karakord:connection-test',
        messages: [
          { role: 'system', content: 'Responde solo con la palabra OK.' },
          { role: 'user', content: 'ping' },
        ],
        maxTokens: 16,
        temperature: 0,
      });
      deps.cost.record({ kind: 'connection.test', usage: result.usage, promptText: 'ping', responseText: result.text });
      deps.memory.audit({
        actor: session.user.username,
        action: target === 'judge' ? 'connections.test.judge' : 'connections.test.ai',
        detail: { target, provider: effective.provider, ms: Date.now() - started },
        ip: clientIp(request),
      });
      return {
        ok: true,
        target,
        text: result.text.slice(0, 200),
        model: result.model,
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      return reply.code(502).send({
        error: error instanceof Error ? error.message.slice(0, 500) : 'El proveedor de IA no respondio',
      });
    }
  });

  app.post('/api/connections/test/discord', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    let token: string | undefined;
    try {
      token = deps.secrets.get('discord.token') ?? deps.config.discord.token;
    } catch {
      token = deps.config.discord.token;
    }
    if (!token) return reply.code(400).send({ error: 'No hay token de Discord configurado' });
    try {
      const response = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { authorization: `Bot ${token}` },
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) return reply.code(502).send({ error: `Discord respondio ${response.status}` });
      const user = (await response.json()) as { id?: string; username?: string };
      deps.memory.audit({
        actor: session.user.username,
        action: 'connections.test.discord',
        detail: { ok: true },
        ip: clientIp(request),
      });
      return { ok: true, id: user.id, username: user.username };
    } catch {
      return reply.code(502).send({ error: 'No se pudo contactar a Discord' });
    }
  });

  app.post('/api/connections/reload', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    deps.settings.invalidate();
    deps.invalidateBrain?.();
    // Un reinicio lógico de configuración no reconecta el cliente de Discord:
    // el aviso persiste hasta reiniciar el proceso.
    deps.memory.audit({
      actor: session.user.username,
      action: 'connections.reload',
      ip: clientIp(request),
    });
    return { ok: true };
  });

  app.get('/api/servers', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    const settings = deps.settings.get();
    const connected = deps.client?.guilds.cache;
    const stored = new Map(deps.memory.listGuilds(500).map((guild) => [guild.id, guild]));
    const ids = new Set<string>(deps.memory.listGuildIds());
    for (const id of settings.access.guildWhitelist) ids.add(id);
    if (connected) for (const id of connected.keys()) ids.add(id);
    const guilds = [...ids].map((id) => {
      const guild = connected?.get(id);
      const saved = stored.get(id);
      const stats = deps.memory.stats(id);
      return {
        id,
        name: guild?.name ?? saved?.name ?? id,
        icon: guild?.iconURL({ size: 128 }) ?? saved?.icon ?? null,
        memberCount: guild?.memberCount ?? saved?.memberCount ?? null,
        connected: Boolean(guild),
        allowed: settings.access.guildPolicy === 'all' || settings.access.guildWhitelist.includes(id),
        lastActivity: deps.memory.lastActivity(id) ?? null,
        stats,
      };
    });
    guilds.sort((a, b) => {
      if (a.connected !== b.connected) return a.connected ? -1 : 1;
      return (b.lastActivity ?? 0) - (a.lastActivity ?? 0);
    });
    return {
      guilds,
      connected: Boolean(deps.client?.isReady()),
      totals: deps.memory.stats(),
      policy: settings.access.guildPolicy,
    };
  });

  app.get('/api/discord/guilds', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const guilds = deps.client
      ? [...deps.client.guilds.cache.values()].map((guild) => ({
          id: guild.id,
          name: guild.name,
          memberCount: guild.memberCount,
          icon: guild.iconURL({ size: 64 }) ?? null,
          stats: deps.memory.stats(guild.id),
        }))
      : [];
    return { guilds, connected: Boolean(deps.client?.isReady()) };
  });

  app.get('/api/discord/users', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({ guildId: z.string().min(1).max(32).optional() })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    return {
      users: deps.memory.listUsers(500, query.data.guildId).map((user) => ({
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        lastSeen: user.lastSeen,
      })),
    };
  });

  app.post('/api/connections/discord/nickname', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const body = z.object({ nickname: z.string().max(32).default('') }).safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'Apodo invalido' });
    if (!deps.client?.isReady()) {
      return reply.code(400).send({ error: 'Discord no esta conectado en este proceso' });
    }
    const settings = deps.settings.get();
    const ids =
      settings.access.guildPolicy === 'whitelist'
        ? settings.access.guildWhitelist
        : [...deps.client.guilds.cache.keys()];
    const results = await applyNickname(deps.client, ids, body.data.nickname);
    deps.settings.update({ identity: { nickname: body.data.nickname } }, session.user.username, clientIp(request));
    deps.memory.audit({
      actor: session.user.username,
      action: 'identity.nickname',
      detail: { nickname: body.data.nickname, results },
      ip: clientIp(request),
    });
    return { results };
  });

  app.post('/api/connections/discord/username', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const body = z
      .object({ username: z.string().regex(/^[a-zA-Z0-9_.]{2,32}$/, 'Username invalido') })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Username invalido (2-32: letras, números, _ o .)' });
    if (!deps.client?.isReady() || !deps.client.user) {
      return reply.code(400).send({ error: 'Discord no esta conectado en este proceso' });
    }
    try {
      await deps.client.user.setUsername(body.data.username);
      deps.settings.update({ identity: { name: body.data.username } }, session.user.username, clientIp(request));
      deps.memory.audit({
        actor: session.user.username,
        action: 'identity.discord_username',
        detail: { username: body.data.username },
        ip: clientIp(request),
      });
      return { ok: true, username: body.data.username };
    } catch (error) {
      return reply.code(502).send({
        error: `Discord rechazo el cambio de username: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  });

  // ------------------------------------------------------------- security
  app.post('/api/security/password', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'viewer');
    if (!session) return;
    const body = z
      .object({ current: z.string().min(1).max(200), next: z.string().min(12).max(200) })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Contraseña invalida (mínimo 12)' });
    try {
      auth.changePassword(session.user.id, body.data.current, body.data.next);
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return { ok: true, relogin: true };
    } catch (error) {
      const status = (error as { status?: number }).status ?? 400;
      return reply.code(status).send({ error: error instanceof Error ? error.message : 'Error' });
    }
  });

  app.get('/api/security/sessions', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    return {
      current: session.id,
      sessions: auth.listSessions(session.user.id),
      security: {
        ipAllowlistEnabled: deps.config.dashboard.allowedIps.size > 0,
        trustProxy: deps.config.dashboard.trustProxy,
        totpIssuer: deps.config.dashboard.totpIssuer,
      },
    };
  });

  app.delete('/api/security/sessions/:id', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'viewer');
    if (!session) return;
    const params = idParams(request.params);
    if (!params) return reply.code(400).send({ error: 'Id invalido' });
    const ok = auth.revokeSession(session.user.id, params.id);
    deps.memory.audit({
      actor: session.user.username,
      action: 'dashboard.session.revoke',
      target: params.id,
      ip: clientIp(request),
    });
    return { ok };
  });

  app.post('/api/security/2fa/setup', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'viewer');
    if (!session) return;
    try {
      const result = auth.startTotp(session.user.id);
      deps.memory.audit({
        actor: session.user.username,
        action: 'dashboard.2fa.setup',
        target: session.user.username,
        ip: clientIp(request),
      });
      return result;
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : 'Error' });
    }
  });

  app.post('/api/security/2fa/enable', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'viewer');
    if (!session) return;
    const body = z.object({ code: z.string().min(6).max(8) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Código invalido' });
    try {
      auth.enableTotp(session.user.id, body.data.code);
      return { ok: true };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : 'Error' });
    }
  });

  app.post('/api/security/2fa/disable', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'viewer');
    if (!session) return;
    const body = z.object({ password: z.string().min(1).max(200) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Contraseña requerida' });
    try {
      auth.disableTotp(session.user.id, body.data.password);
      return { ok: true };
    } catch (error) {
      const status = (error as { status?: number }).status ?? 400;
      return reply.code(status).send({ error: error instanceof Error ? error.message : 'Error' });
    }
  });

  // ------------------------------------------------------------- channels
  app.get('/api/channels', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    const query = z
      .object({
        guildId: z.string().min(1).max(32).optional(),
        limit: z.coerce.number().int().min(1).max(1_000).default(200),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    return { channels: deps.memory.listChannels(query.data.limit, query.data.guildId) };
  });

  app.put('/api/channels/:id', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = z.object({ id: z.string().min(1).max(32) }).safeParse(request.params);
    const body = z.object({ policy: z.enum(['social', 'on-topic', 'off']) }).safeParse(request.body);
    if (!params.success || !body.success) return reply.code(400).send({ error: 'Canal o politica invalida' });
    deps.memory.setChannelPolicy(params.data.id, body.data.policy);
    deps.memory.audit({
      actor: session.user.username,
      action: 'channel.policy',
      target: params.data.id,
      detail: body.data,
      ip: clientIp(request),
    });
    return { channel: deps.memory.getChannel(params.data.id) };
  });

  // --------------------------------------------------------------- memory
  app.get('/api/memory/search', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({
        q: z.string().min(1).max(300),
        limit: z.coerce.number().int().min(1).max(20).default(8),
        guildId: z.string().min(1).max(32).optional(),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Consulta invalida' });
    const result = await deps.memory.recall({
      query: query.data.q,
      topK: query.data.limit,
      minConfidence: 0.2,
      scope: query.data.guildId ? 'guild' : 'all',
      guildId: query.data.guildId,
    });
    return { hits: result.hits, context: result.context };
  });

  app.get('/api/memory/facts', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({
        userId: z.string().optional(),
        guildId: z.string().min(1).max(32).optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    return {
      facts: deps.memory.listFacts({
        userId: query.data.userId,
        guildId: query.data.guildId,
        limit: query.data.limit,
        includeExpired: true,
      }),
    };
  });

  app.delete('/api/memory/facts/:id', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = z.object({ id: z.string().min(1).max(100) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'Id invalido' });
    const fact = deps.memory.getFact(params.data.id);
    if (!fact) return reply.code(404).send({ error: 'Hecho no encontrado' });
    deps.memory.deleteFact(params.data.id);
    deps.memory.audit({
      actor: session.user.username,
      action: 'memory.fact.delete',
      target: params.data.id,
      detail: { subjectId: fact.subjectId, text: fact.text },
      ip: clientIp(request),
    });
    return { ok: true };
  });

  app.delete('/api/memory/users/:id', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    const params = z.object({ id: z.string().min(1).max(64) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'Id invalido' });
    const result = deps.memory.deleteUserData(params.data.id);
    new BondMemory(deps.db).purgeUser(params.data.id);
    // El perfil social (consentimientos, notas, relación) también entra en el
    // borrado: sin esto el consentimiento quedaba vivo tras un borrado total.
    new SocialMemory(deps.db).deleteProfile(params.data.id);
    // El borrado de memoria no debe dejar a la persona en listas de acceso.
    const access = deps.settings.get().access;
    const dmWhitelist = access.dmWhitelist.filter((id) => id !== params.data.id);
    const adminUsers = access.adminUsers.filter((id) => id !== params.data.id);
    const ownerUsers = access.ownerUsers.filter((id) => id !== params.data.id);
    if (
      dmWhitelist.length !== access.dmWhitelist.length ||
      adminUsers.length !== access.adminUsers.length ||
      ownerUsers.length !== access.ownerUsers.length
    ) {
      deps.settings.update(
        { access: { dmWhitelist, adminUsers, ownerUsers } },
        session.user.username,
        clientIp(request),
      );
      deps.memory.audit({
        actor: session.user.username,
        action: 'memory.user.access_cleanup',
        target: params.data.id,
        detail: {
          dmWhitelist: access.dmWhitelist.length - dmWhitelist.length,
          adminUsers: access.adminUsers.length - adminUsers.length,
          ownerUsers: access.ownerUsers.length - ownerUsers.length,
        },
        ip: clientIp(request),
      });
    }
    deps.memory.audit({
      actor: session.user.username,
      action: 'memory.user.delete',
      target: params.data.id,
      detail: result,
      ip: clientIp(request),
    });
    return { ok: true, ...result };
  });

  app.get('/api/memory/episodes', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({ guildId: z.string().min(1).max(32).optional() })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    return { episodes: deps.memory.listEpisodes({ guildId: query.data.guildId, limit: 100 }) };
  });

  app.post('/api/memory/summarize', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    if (!deps.summaries) {
      return reply.code(503).send({ error: 'Servicio de resúmenes no disponible' });
    }
    try {
      const episodes = await deps.summaries.runDaily();
      return { ok: true, count: episodes.length, episodes };
    } catch (error) {
      deps.logger.warn({ err: error }, 'Fallo el resumen manual de memoria');
      return reply.code(502).send({ error: 'No se pudieron generar los resúmenes' });
    }
  });

  app.get('/api/memory/users', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({ guildId: z.string().min(1).max(32).optional() })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    return { users: deps.memory.listUsers(200, query.data.guildId) };
  });

  // ---------------------------------------------------------- capabilities
  app.get('/api/capabilities', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    return {
      capabilities: deps.capabilities.list(),
      proposals: deps.capabilities.listProposals(),
      runs: deps.capabilities.listRuns(undefined, 30),
    };
  });

  app.post('/api/capabilities/proposals', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    try {
      const proposal = deps.capabilities.propose(request.body, {
        actor: session.user.username,
        role: session.user.role,
        ip: clientIp(request),
      });
      return reply.code(201).send({ proposal });
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.post('/api/capabilities/proposals/:id/approve', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = idParams(request.params);
    if (!params) return reply.code(400).send({ error: 'Id invalido' });
    try {
      return { capability: deps.capabilities.approve(params.id, contextOf(session, request)) };
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.post('/api/capabilities/proposals/:id/reject', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = idParams(request.params);
    if (!params) return reply.code(400).send({ error: 'Id invalido' });
    try {
      deps.capabilities.reject(params.id, contextOf(session, request));
      return { ok: true };
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.post('/api/capabilities/:id/enable', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = idParams(request.params);
    if (!params) return reply.code(400).send({ error: 'Id invalido' });
    try {
      return { capability: deps.capabilities.setEnabled(params.id, true, contextOf(session, request)) };
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.post('/api/capabilities/:id/disable', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = idParams(request.params);
    if (!params) return reply.code(400).send({ error: 'Id invalido' });
    try {
      return { capability: deps.capabilities.setEnabled(params.id, false, contextOf(session, request)) };
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.post('/api/capabilities/:id/rollback', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = idParams(request.params);
    if (!params) return reply.code(400).send({ error: 'Id invalido' });
    try {
      return { capability: deps.capabilities.rollback(params.id, contextOf(session, request)) };
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.post('/api/capabilities/:id/invoke', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = idParams(request.params);
    if (!params) return reply.code(400).send({ error: 'Id invalido' });
    const body = z.object({ input: z.unknown().optional() }).safeParse(request.body ?? {});
    try {
      const result = await deps.capabilities.invoke(
        params.id,
        body.success ? body.data.input : {},
        contextOf(session, request),
      );
      return result;
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.get('/api/capabilities/:id/runs', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const params = idParams(request.params);
    if (!params) return reply.code(400).send({ error: 'Id invalido' });
    return { runs: deps.capabilities.listRuns(params.id, 100) };
  });

  // ---------------------------------------------------------------- voice
  app.get('/api/voice', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    const voiceSettings = deps.settings.get().voice;
    return {
      available: deps.voice?.available ?? false,
      sessions: deps.voice?.status() ?? [],
      tts: {
        enabled: Boolean(deps.tts?.enabled) && voiceSettings.ttsEnabled,
        provider: deps.config.tts.provider,
        voice: deps.config.tts.voice,
        maxChars: deps.config.tts.maxChars,
      },
      stt: {
        enabled: Boolean(deps.config.stt.provider !== 'none') && voiceSettings.sttEnabled,
        provider: deps.config.stt.provider,
        language: deps.config.stt.language,
      },
    };
  });

  app.post('/api/voice/test', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const body = z
      .object({ text: z.string().min(1).max(500), speak: z.boolean().optional(), guildId: z.string().optional() })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Texto invalido' });
    if (!deps.tts?.enabled) return reply.code(400).send({ error: 'TTS no configurado' });
    try {
      const result = await deps.tts.synthesize(body.data.text);
      let spoken = false;
      if (body.data.speak && body.data.guildId && deps.voice) {
        spoken = await deps.voice.speakFile(body.data.guildId, result.path);
      }
      deps.memory.audit({
        actor: session.user.username,
        action: 'voice.test',
        detail: { provider: result.provider, cached: result.cached, spoken },
        ip: clientIp(request),
      });
      return { ok: true, provider: result.provider, durationMs: result.durationMs, cached: result.cached, spoken };
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  app.post('/api/voice/leave', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const body = z.object({ guildId: z.string().min(1) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'guildId invalido' });
    const left = (await deps.voice?.leave(body.data.guildId)) ?? false;
    deps.memory.audit({ actor: session.user.username, action: 'voice.leave.remote', target: body.data.guildId });
    return { ok: left };
  });

  // ------------------------------------------------------------- logs/audit
  app.get('/api/logs', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({
        limit: z.coerce.number().int().min(1).max(500).default(100),
        level: z.coerce.number().int().min(0).max(60).default(0),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    return { logs: logBuffer.recent(query.data.limit, query.data.level) };
  });

  app.get('/api/audit', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({
        limit: z.preprocess(
          (value) => (value === '' ? undefined : value),
          z.coerce.number().int().min(1).max(500).default(100),
        ),
        actor: z.preprocess((value) => (value === '' ? undefined : value), z.string().max(120).optional()),
        action: z.preprocess((value) => (value === '' ? undefined : value), z.string().max(120).optional()),
        q: z.preprocess((value) => (value === '' ? undefined : value), z.string().max(300).optional()),
        since: z.preprocess(
          (value) => (value === '' ? undefined : value),
          z.coerce.number().int().min(0).optional(),
        ),
        until: z.preprocess(
          (value) => (value === '' ? undefined : value),
          z.coerce.number().int().min(0).optional(),
        ),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    return { audit: listAuditFiltered(deps.db, query.data) };
  });

  app.get('/api/metrics', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    return deps.metrics.snapshot();
  });

  // ---------------------------------------------------------------- system
  app.get('/api/system', async (request, reply) => {
    const session = requireAuth(request, reply, auth);
    if (!session) return;
    return {
      version: deps.version ?? '0.1.0',
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1_000),
      node: process.version,
      stats: deps.memory.stats(),
      // Nunca exponemos la ruta absoluta del filesystem.
      backupDir: publicDirectoryLabel(deps.config.backupDir),
      backupKeep: deps.config.backupKeep,
      backups: await listBackups(deps.config.backupDir),
    };
  });

  app.post('/api/system/backup', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    try {
      const target = await backupDatabase(
        deps.db,
        deps.config.backupDir,
        deps.config.backupKeep,
      );
      const name = basename(target);
      const info = await lstat(target);
      deps.memory.audit({
        actor: session.user.username,
        action: 'dashboard.backup.create',
        target: name,
        detail: { bytes: info.size },
        ip: clientIp(request),
      });
      return reply.code(201).send({
        name,
        bytes: info.size,
        createdAt: Math.round(info.mtimeMs),
      });
    } catch (error) {
      deps.logger.error({ err: error }, 'Fallo al crear un backup desde el dashboard');
      return reply.code(500).send({ error: 'No se pudo crear el backup' });
    }
  });

  app.get('/api/system/backups/:name', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'owner');
    if (!session) return;
    const params = z.object({ name: z.string().min(1).max(120) }).safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'Backup no encontrado' });
    const filePath = resolveBackupPath(deps.config.backupDir, params.data.name);
    if (!filePath) return reply.code(404).send({ error: 'Backup no encontrado' });
    try {
      const info = await lstat(filePath);
      if (!info.isFile()) return reply.code(404).send({ error: 'Backup no encontrado' });
      return reply
        .type('application/octet-stream')
        .header('content-disposition', `attachment; filename="${params.data.name}"`)
        .header('content-length', String(info.size))
        .header('cache-control', 'no-store')
        .send(createReadStream(filePath));
    } catch {
      return reply.code(404).send({ error: 'Backup no encontrado' });
    }
  });

  app.delete('/api/system/backups/:name', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    const params = z.object({ name: z.string().min(1).max(120) }).safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'Backup no encontrado' });
    const filePath = resolveBackupPath(deps.config.backupDir, params.data.name);
    if (!filePath) return reply.code(404).send({ error: 'Backup no encontrado' });
    let bytes: number;
    try {
      const info = await lstat(filePath);
      if (!info.isFile()) return reply.code(404).send({ error: 'Backup no encontrado' });
      bytes = info.size;
    } catch {
      return reply.code(404).send({ error: 'Backup no encontrado' });
    }
    try {
      await rm(filePath);
    } catch (error) {
      deps.logger.error({ err: error, name: params.data.name }, 'Fallo al borrar un backup');
      return reply.code(500).send({ error: 'No se pudo borrar el backup' });
    }
    deps.memory.audit({
      actor: session.user.username,
      action: 'dashboard.backup.delete',
      target: params.data.name,
      detail: { bytes },
      ip: clientIp(request),
    });
    return { ok: true };
  });

  // ------------------------------------------------------------ playground
  app.post('/api/playground', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const body = z
      .object({ message: z.string().min(1).max(2_000), session: z.string().max(64).optional() })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Mensaje invalido' });
    const settings = deps.settings.get();
    const started = Date.now();
    try {
      const recall = await deps.memory.recall({
        query: body.data.message,
        semantic: settings.memory.semanticRecall,
        topK: settings.memory.recallTopK,
        minConfidence: settings.memory.minConfidence,
        scope: 'all',
        userId: session.user.id,
      });
      const messages = buildDiscordMessages({
        authorId: session.user.id,
        authorName: session.user.username,
        content: body.data.message,
        channelId: 'dashboard:playground',
        channelName: 'playground',
        isDM: true,
        isMentioned: true,
        replyToBot: false,
        recallContext: recall.context,
        persona: settings.identity,
        botName: settings.identity.name,
      });
      const replyResult = await deps.brain.chat({
        sessionKey: `karakord:dashboard:playground:${body.data.session ?? session.user.username}`,
        messages,
      });
      deps.cost.record({
        kind: 'playground',
        usage: replyResult.usage,
        promptText: body.data.message,
        responseText: replyResult.text,
      });
      deps.metrics.counter('karakord_playground_total');
      return {
        text: replyResult.text,
        latencyMs: Date.now() - started,
        model: replyResult.model,
        usage: replyResult.usage,
      };
    } catch (error) {
      deps.logger.warn({ err: error, user: session.user.username }, 'Fallo el playground');
      return reply.code(502).send({ error: 'El proveedor de IA no respondio.' });
    }
  });

  // ---------------------------------------------------------------- users
  app.get('/api/users', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'owner');
    if (!session) return;
    return { users: auth.listUsers() };
  });

  app.post('/api/users', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    const body = z
      .object({
        username: z.string().min(3).max(32),
        password: z.string().min(8).max(200),
        role: z.enum(['owner', 'admin', 'viewer']),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Usuario invalido' });
    try {
      const user = auth.createUser(
        body.data.username,
        body.data.password,
        body.data.role,
        session.user.username,
        clientIp(request),
      );
      return reply.code(201).send({ user });
    } catch (error) {
      const status = typeof (error as { status?: unknown }).status === 'number' ? (error as { status: number }).status : 400;
      return reply.code(status).send({ error: validationMessage(error) });
    }
  });

  app.patch('/api/users/:id', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    const params = idParams(request.params);
    const body = z.object({ disabled: z.boolean() }).safeParse(request.body);
    if (!params || !body.success) return reply.code(400).send({ error: 'Peticion invalida' });
    if (params.id === session.user.id && body.data.disabled) {
      return reply.code(400).send({ error: 'No puedes deshabilitar tu propia sesion' });
    }
    try {
      auth.setDisabled(params.id, body.data.disabled, session.user.username, clientIp(request));
      return { ok: true };
    } catch (error) {
      return reply.code(400).send({ error: validationMessage(error) });
    }
  });

  // ------------------------------------------------------------------- dms
  app.get('/api/dms', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const botId = deps.client?.user?.id ?? '';
    const access = deps.settings.get().access;
    const conversations = await Promise.all(
      deps.memory.listDmConversations(botId, 200).map(async (conversation) => {
        let partnerId = conversation.partnerId;
        let user: { username?: string; displayName?: string } | undefined = partnerId
          ? deps.client?.users.cache.get(partnerId)
          : undefined;
        if (!partnerId && deps.client) {
          const channel =
            deps.client.channels.cache.get(conversation.channelId) ??
            (await deps.client.channels.fetch(conversation.channelId).catch(() => null));
          const dm = channel as
            | {
                recipient?: { id: string; username: string; displayName?: string };
                recipientId?: string;
              }
            | null;
          // Los DM parciales (recién reiniciado) revientan al leer recipient:
          // discord.js recorre recipients y encuentra nulls.
          let recipient: { id: string; username: string; displayName?: string } | null = null;
          let recipientId: string | undefined;
          try {
            recipient = dm?.recipient ?? null;
            recipientId = dm?.recipientId;
          } catch {
            recipient = null;
            recipientId = undefined;
          }
          partnerId = recipient?.id ?? recipientId ?? '';
          user = recipient ?? (partnerId ? deps.client.users.cache.get(partnerId) : undefined);
        }
        const allowedSource = access.ownerUsers.includes(partnerId)
          ? 'owner'
          : access.adminUsers.includes(partnerId)
            ? 'admin'
            : access.dmPolicy !== 'off' && access.dmWhitelist.includes(partnerId)
              ? 'whitelist'
              : null;
        return {
          ...conversation,
          partnerId,
          partnerUsername: user?.username ?? null,
          partnerDisplayName: user?.displayName ?? null,
          allowed: allowedSource !== null,
          allowedSource,
        };
      }),
    );
    return { conversations, dmPolicy: access.dmPolicy };
  });

  app.get('/api/dms/:channelId', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const params = z
      .object({ channelId: z.string().regex(/^\d{10,25}$/) })
      .safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'channelId invalido' });
    const messages = deps.memory.dmTranscript(params.data.channelId, 500);
    // Estos mensajes se ven en el panel tal cual: se anota si son nota de voz,
    // imagen de la galería o texto, para no mostrar las etiquetas internas.
    return {
      channelId: params.data.channelId,
      messages: messages.map((message) => {
        const described = describeMessageContent(message.content ?? '');
        return {
          ...message,
          ...described,
          // Si hay adjuntos reales, el panel los pinta; el cuerpo queda de pie.
          ...(message.attachments && message.attachments.length > 0
            ? { attachments: message.attachments, kind: message.attachments[0]?.kind === 'image' ? 'image' : described.kind }
            : {}),
        };
      }),
    };
  });

  // ------------------------------------------------------------ chat (todo)
  app.get('/api/chats', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({
        guildId: z.string().min(1).max(32).optional(),
        dmOnly: z.coerce.boolean().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(200),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    const chats = deps.memory.listChatSummaries({
      ...(query.data.guildId ? { guildId: query.data.guildId } : {}),
      ...(query.data.dmOnly ? { dmOnly: true } : {}),
      limit: query.data.limit,
    });
    return {
      botName: deps.settings.get().identity.name,
      chats: chats.map((chat) => ({
        ...chat,
        name: chat.name ?? (chat.isDm ? 'MD' : chat.channelId),
        guildName: chat.guildId ? (deps.memory.getGuild?.(chat.guildId)?.name ?? undefined) : undefined,
      })),
    };
  });

  app.get('/api/chats/:channelId', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const params = z.object({ channelId: z.string().regex(/^\d{10,25}$/) }).safeParse(request.params);
    const query = z
      .object({
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(300).default(80),
        q: z.string().max(200).optional(),
      })
      .safeParse(request.query);
    if (!params.success || !query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    const messages = deps.memory.messagesPage(params.data.channelId, {
      ...(query.data.before ? { before: query.data.before } : {}),
      limit: query.data.limit,
      ...(query.data.q ? { query: query.data.q } : {}),
    });
    // Envíos del agente a este chat que NO salieron (bloqueados o con error).
    // Los mensajes enviados con éxito ya están en el historial; los fallidos
    // solo viven en la auditoría y sin esto el panel no los mostraba.
    const since = messages[0]?.createdAt ?? Date.now() - 7 * 24 * 3_600_000;
    return {
      channelId: params.data.channelId,
      failures: chatFailures(deps.db, params.data.channelId, since),
      hasMore: messages.length >= query.data.limit,
      messages: enrichChatMessages(deps.db, describeChatMessages(messages)),
    };
  });

  app.get('/api/chats/search', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({
        q: z.string().trim().min(2).max(200),
        guildId: z.string().min(1).max(32).optional(),
        dmOnly: z.coerce.boolean().optional(),
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(60),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Escribe al menos 2 caracteres' });
    const found = deps.memory.searchAllMessages({
      query: query.data.q,
      ...(query.data.guildId ? { guildId: query.data.guildId } : {}),
      ...(query.data.dmOnly ? { dmOnly: true } : {}),
      ...(query.data.before ? { before: query.data.before } : {}),
      limit: query.data.limit,
    });
    const names = new Map(found.map((message) => [message.id, message.channelName]));
    const guildNames = new Map<string, string | undefined>();
    for (const message of found) {
      if (message.guildId && !guildNames.has(message.guildId)) {
        guildNames.set(message.guildId, deps.memory.getGuild?.(message.guildId)?.name ?? undefined);
      }
    }
    const enriched = enrichChatMessages(deps.db, describeChatMessages(found));
    return {
      query: query.data.q,
      hasMore: found.length >= query.data.limit,
      results: enriched.map((message) => ({
        ...message,
        channelName: names.get(message.id) ?? (message.isDm ? 'MD' : message.channelId),
        ...(message.guildId && guildNames.get(message.guildId) ? { guildName: guildNames.get(message.guildId) } : {}),
      })),
    };
  });

  app.get('/api/chats/:channelId/export', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const params = z.object({ channelId: z.string().regex(/^\d{10,25}$/) }).safeParse(request.params);
    const query = z
      .object({ format: z.enum(['txt', 'json']).default('txt'), limit: z.coerce.number().int().min(1).max(20_000).default(5000) })
      .safeParse(request.query);
    if (!params.success || !query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    const channelId = params.data.channelId;
    const messages = enrichChatMessages(
      deps.db,
      describeChatMessages(deps.memory.exportMessages(channelId, query.data.limit)),
    );
    const chat = deps.memory.getChannel(channelId);
    const title = chat?.name ?? (messages[0]?.isDm ? 'MD' : channelId);
    const exported: ChatExportMessage[] = messages.map((message) => ({
      at: new Date(message.createdAt).toISOString(),
      author: message.role === 'assistant' ? deps.settings.get().identity.name : message.authorName ?? 'Persona',
      role: message.role,
      text: message.body,
      ...(message.surface && message.surface !== 'text' ? { surface: message.surface } : {}),
      ...(message.replyTo ? { replyTo: message.replyTo.found ? `${message.replyTo.author ?? ''}: ${message.replyTo.preview}` : message.replyTo.id } : {}),
      ...(message.attachments && message.attachments.length > 0
        ? { attachments: message.attachments.map((file) => ({ kind: file.kind, ...(file.name ? { name: file.name } : {}), url: file.url })) }
        : {}),
    }));
    deps.memory.audit({
      actor: session.user.username,
      action: 'chats.export',
      target: channelId,
      detail: { format: query.data.format, messages: exported.length },
      ip: clientIp(request),
    });
    const fileBase = `chat-${channelId}`;
    if (query.data.format === 'json') {
      return reply
        .type('application/json; charset=utf-8')
        .header('content-disposition', `attachment; filename="${fileBase}.json"`)
        .send(JSON.stringify({ channelId, title, exportedAt: new Date().toISOString(), messages: exported }, null, 2));
    }
    return reply
      .type('text/plain; charset=utf-8')
      .header('content-disposition', `attachment; filename="${fileBase}.txt"`)
      .send(formatChatExportText(title, exported));
  });

  // ------------------------------------------- actividad del bot (todo)
  app.get('/api/activity', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({
        category: z.enum(['message', 'dm', 'drawing', 'reaction', 'voice', 'profile', 'other']).optional(),
        status: z.enum(['ok', 'failed', 'blocked']).optional(),
        hours: z.coerce.number().int().min(1).max(24 * 90).default(24 * 7),
        limit: z.coerce.number().int().min(1).max(500).default(150),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    const since = Date.now() - query.data.hours * 3_600_000;
    let entries = botActivity(deps.db, {
      since,
      limit: query.data.limit,
      ...(query.data.category ? { category: query.data.category } : {}),
    });
    if ((!query.data.category || query.data.category === 'drawing') && deps.image) {
      const gallery = await deps.image.gallery(40).catch(() => []);
      for (const record of gallery) {
        if (record.createdAt < since) continue;
        const delivered = (record.deliveries ?? []).map((delivery) => delivery.target).join(', ');
        entries.push({
          id: `drawing:${record.id}`,
          at: record.createdAt,
          category: 'drawing',
          action: 'dibujo',
          status: 'ok',
          detail: `${record.prompt.slice(0, 140)}${delivered ? ` → ${delivered}` : ''}`,
        });
      }
      entries.sort((a, b) => b.at - a.at);
    }
    if (query.data.status) entries = entries.filter((entry) => entry.status === query.data.status);
    const counts: Record<string, number> = {};
    for (const entry of entries) counts[entry.category] = (counts[entry.category] ?? 0) + 1;
    return { entries: entries.slice(0, query.data.limit), counts };
  });

  /** Servidor por defecto del panel: el conectado o el primero de la lista. */
  const defaultGuildId = (): string =>
    deps.client?.guilds.cache.first()?.id ??
    deps.settings.get().access.guildWhitelist[0] ??
    'global';

  app.get('/api/knowledge', async (request, reply) => {
    const session = requireRole(request, reply, auth, 'admin');
    if (!session) return;
    const query = z
      .object({ guildId: z.string().regex(/^\d{10,25}$/).optional() })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'Parametros invalidos' });
    if (!deps.knowledge) return { documents: [], available: false };
    const guildId = query.data.guildId ?? defaultGuildId();
    return { available: true, guildId, documents: deps.knowledge.list(guildId) };
  });

  app.post('/api/knowledge', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const body = z
      .object({
        guildId: z.string().regex(/^\d{10,25}$/).optional(),
        title: z.string().min(1).max(200),
        text: z.string().min(1).max(200_000),
        source: z.string().max(300).optional(),
      })
      .safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'Faltan el titulo o el texto, o son demasiado largos' });
    }
    if (!deps.knowledge) {
      return reply.code(503).send({ error: 'La base de conocimiento no esta disponible' });
    }
    const guildId = body.data.guildId ?? defaultGuildId();
    try {
      const added = await deps.knowledge.addDocument({
        guildId,
        title: body.data.title,
        text: body.data.text,
        ...(body.data.source ? { source: body.data.source } : {}),
      });
      return { ok: true, ...added };
    } catch (error) {
      return reply
        .code(400)
        .send({ error: error instanceof Error ? error.message : 'No se pudo guardar' });
    }
  });

  app.delete('/api/knowledge/:documentId', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const params = z.object({ documentId: z.string().min(1).max(120) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'Documento no valido' });
    if (!deps.knowledge) return reply.code(503).send({ error: 'No disponible' });
    const removed = deps.knowledge.remove(params.data.documentId, defaultGuildId());
    return removed ? { ok: true } : reply.code(404).send({ error: 'No encuentro ese documento' });
  });

  app.post('/api/dms/allow', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'admin');
    if (!session) return;
    const body = z
      .object({ userId: z.string().regex(/^\d{10,25}$/) })
      .safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'ID no válido: usa solo números, entre 10 y 25 dígitos' });
    }
    const current = deps.settings.get().access.dmWhitelist;
    if (current.includes(body.data.userId)) {
      return { ok: true, alreadyAllowed: true, dmWhitelist: current };
    }
    const dmWhitelist = [...current, body.data.userId];
    const settings = deps.settings.update(
      { access: { dmWhitelist } },
      session.user.username,
      clientIp(request),
    );
    return { ok: true, alreadyAllowed: false, dmWhitelist: settings.access.dmWhitelist };
  });

  app.delete('/api/dms/allow/:userId', async (request, reply) => {
    const session = requireMutation(request, reply, auth, 'owner');
    if (!session) return;
    const params = z.object({ userId: z.string().regex(/^\d{10,25}$/) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'Usuario invalido' });
    if (!deps.settings.get().access.dmWhitelist.includes(params.data.userId)) {
      return reply.code(404).send({ error: 'Ese ID no está en la whitelist de MD' });
    }
    const dmWhitelist = deps.settings
      .get()
      .access.dmWhitelist.filter((id) => id !== params.data.userId);
    const settings = deps.settings.update(
      { access: { dmWhitelist } },
      session.user.username,
      clientIp(request),
    );
    return { ok: true, dmWhitelist: settings.access.dmWhitelist };
  });

  // --------------------------------------------------------------- static
  const staticFiles: Record<string, { file: string; type: string; cacheControl: string }> = {
    '/': { file: 'index.html', type: 'text/html; charset=utf-8', cacheControl: 'no-store' },
    '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8', cacheControl: 'no-store' },
    '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8', cacheControl: 'no-store' },
    '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8', cacheControl: 'no-store' },
    '/theme.js': {
      file: 'theme.js',
      type: 'text/javascript; charset=utf-8',
      cacheControl: 'no-store',
    },
    '/favicon.svg': {
      file: 'favicon.svg',
      type: 'image/svg+xml',
      cacheControl: 'public, max-age=86400',
    },
  };
  for (const [route, meta] of Object.entries(staticFiles)) {
    app.get(route, async (_request, reply) => {
      // El nombre del archivo es fijo: nunca se interpola la URL de la petición.
      // resolveStaticPath evita que un futuro cambio pueda salir de publicDir.
      const filePath = resolveStaticPath(deps.config.dashboard.publicDir, meta.file);
      if (!filePath) return reply.code(404).send({ error: 'No encontrado' });
      try {
        const content = await readFile(filePath);
        return reply.type(meta.type).header('cache-control', meta.cacheControl).send(content);
      } catch {
        if (meta.file === 'index.html') {
          return reply
            .type('text/html; charset=utf-8')
            .header('cache-control', 'no-store')
            .send('<h1>KaraKord</h1><p>Falta dashboard/index.html. Ejecuta desde la raiz del repo.</p>');
        }
        return reply.code(404).send({ error: 'No encontrado' });
      }
    });
  }

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api')) return reply.code(404).send({ error: 'Ruta no encontrada' });
    return reply.code(404).type('text/plain').send('No encontrado');
  });

  app.setErrorHandler((error, request, reply) => {
    const status = typeof (error as { statusCode?: unknown }).statusCode === 'number' ? (error as { statusCode: number }).statusCode : 500;
    if (status >= 500) deps.logger.error({ err: error, url: request.url }, 'Error en dashboard');
    return reply.code(status).send({ error: status >= 500 ? 'Error interno' : String((error as Error).message ?? error) });
  });

  return {
    app,
    auth,
    async start(): Promise<void> {
      await app.listen({
        host: deps.config.dashboard.host,
        port: deps.config.dashboard.port,
      });
      deps.logger.info(
        { host: deps.config.dashboard.host, port: deps.config.dashboard.port },
        'Dashboard escuchando',
      );
    },
    async stop(): Promise<void> {
      await app.close();
    },
  };
}

// ------------------------------------------------------------------ helpers

const loginSchema = z.object({
  username: z.string().min(1).max(64).default('owner'),
  password: z.string().min(1).max(200),
  code: z.string().max(8).optional(),
});

const AI_CONNECTION_FIELDS = [
  'provider',
  'baseUrl',
  'model',
  'agentId',
  'temperature',
  'topP',
  'frequencyPenalty',
  'presencePenalty',
  'stop',
  'seed',
  'maxTokens',
  'timeoutMs',
  'maxRetries',
  'streaming',
] as const;

const aiConnectionSchema = aiConnectionSettingsSchema
  .partial()
  .extend({
    apiKey: z.string().max(1_000).optional(),
    apiKeyAction: z.enum(['keep', 'set', 'clear']).optional(),
  });

const connectionsSchema = z.object({
  ai: aiConnectionSchema.optional(),
  judgeAi: aiConnectionSchema.optional(),
  useSeparateJudge: z.boolean().optional(),
  discord: z
    .object({
      clientId: z.string().max(32),
      guildId: z.string().max(32),
      token: z.string().max(200).optional(),
      tokenAction: z.enum(['keep', 'set', 'clear']).optional(),
    })
    .partial()
    .optional(),
});

function requireAuth(
  request: FastifyRequest,
  reply: FastifyReply,
  auth: DashboardAuth,
): DashboardSession | null {
  const session = auth.session(request.cookies[SESSION_COOKIE]);
  if (!session) {
    reply.code(401).send({ error: 'No autenticado' });
    return null;
  }
  return session;
}

function requireRole(
  request: FastifyRequest,
  reply: FastifyReply,
  auth: DashboardAuth,
  role: 'viewer' | 'admin' | 'owner',
): DashboardSession | null {
  const session = requireAuth(request, reply, auth);
  if (!session) return null;
  if (!roleAllows(session.user.role, role)) {
    reply.code(403).send({ error: 'Permisos insuficientes' });
    return null;
  }
  return session;
}

function requireMutation(
  request: FastifyRequest,
  reply: FastifyReply,
  auth: DashboardAuth,
  role: 'viewer' | 'admin' | 'owner',
): DashboardSession | null {
  const session = requireRole(request, reply, auth, role);
  if (!session) return null;
  const header = request.headers['x-csrf-token'];
  const token = Array.isArray(header) ? header[0] : header;
  if (!token || !safeEqual(token, session.csrf)) {
    reply.code(403).send({ error: 'CSRF invalido' });
    return null;
  }
  return session;
}

function roleAllows(actual: string, required: 'viewer' | 'admin' | 'owner'): boolean {
  if (required === 'viewer') return true;
  if (required === 'admin') return actual === 'admin' || actual === 'owner';
  return actual === 'owner';
}

function accessDelta(
  before: readonly string[],
  after: readonly string[],
): { added: string[]; removed: string[] } {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  return {
    added: after.filter((id) => !beforeSet.has(id)),
    removed: before.filter((id) => !afterSet.has(id)),
  };
}

function setSessionCookie(reply: FastifyReply, token: string, config: AppConfig): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.dashboard.secureCookie,
    maxAge: config.dashboard.sessionHours * 3_600,
  });
}

function applySecurityHeaders(
  reply: FastifyReply,
  request: FastifyRequest,
  config: AppConfig,
): void {
  reply.header('x-content-type-options', 'nosniff');
  reply.header('x-frame-options', 'DENY');
  reply.header('referrer-policy', 'no-referrer');
  reply.header(
    'content-security-policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://cdn.discordapp.com https://media.discordapp.net; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  reply.header('cross-origin-opener-policy', 'same-origin');
  reply.header('cross-origin-resource-policy', 'same-origin');
  reply.header('x-permitted-cross-domain-policies', 'none');
  reply.header('x-dns-prefetch-control', 'off');
  reply.header(
    'permissions-policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  );
  // HSTS solo si el dashboard se sirve por HTTPS (directo o tras un proxy de
  // confianza). En HTTP local no se anuncia, para no romper el acceso.
  if (
    (config.dashboard.secureCookie || config.dashboard.trustProxy) &&
    request.protocol === 'https'
  ) {
    reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
  }
}

function resolveStaticPath(publicDir: string, file: string): string | null {
  const root = resolve(publicDir);
  const target = resolve(root, file);
  if (target === root || !target.startsWith(`${root}${sep}`)) return null;
  return target;
}

// Los backups se nombran con el ISO timestamp de backupDatabase, que incluye
// la "Z" final (karakord-2026-12-09T14-12-28-062Z.db). Solo se aceptan esos
// caracteres: sin separadores, puntos ni rutas.
const BACKUP_NAME_PATTERN = /^karakord-[0-9TZ-]+\.db$/;

interface BackupInfo {
  name: string;
  bytes: number;
  createdAt: number;
}

function publicDirectoryLabel(dir: string): string {
  // Las rutas absolutas revelan la estructura del servidor; solo mostramos el
  // nombre final. Las relativas (p. ej. ./data/backups) se dejan tal cual.
  return isAbsolute(dir) ? basename(dir) : dir;
}

function resolveBackupPath(dir: string, name: string): string | null {
  if (!BACKUP_NAME_PATTERN.test(name)) return null;
  const root = resolve(dir);
  const target = resolve(root, name);
  if (target === root || !target.startsWith(`${root}${sep}`)) return null;
  return target;
}

async function listBackups(dir: string): Promise<BackupInfo[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const infos = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && BACKUP_NAME_PATTERN.test(entry.name))
      .map(async (entry): Promise<BackupInfo | null> => {
        const filePath = resolveBackupPath(dir, entry.name);
        if (!filePath) return null;
        try {
          const info = await lstat(filePath);
          if (!info.isFile()) return null;
          return {
            name: entry.name,
            bytes: info.size,
            createdAt: Math.round(info.mtimeMs),
          };
        } catch {
          return null;
        }
      }),
  );
  return infos
    .filter((info): info is BackupInfo => info !== null)
    .sort((a, b) => b.createdAt - a.createdAt || a.name.localeCompare(b.name));
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function clientIp(request: FastifyRequest): string {
  return request.ip.replace(/^::ffff:/, '');
}

function metricsAllowed(request: FastifyRequest, config: AppConfig): boolean {
  if (config.dashboard.metricsToken) {
    const auth = request.headers.authorization;
    // Comparación constante: un `===` filtra longitud/prefijo por tiempo.
    return typeof auth === 'string' && safeEqual(auth, `Bearer ${config.dashboard.metricsToken}`);
  }
  const ip = clientIp(request);
  return ip === '127.0.0.1' || ip === '::1';
}

function idParams(params: unknown): { id: string } | null {
  const result = z.object({ id: z.string().min(1).max(100) }).safeParse(params);
  return result.success ? result.data : null;
}

function contextOf(
  session: DashboardSession,
  request: FastifyRequest,
): {
  actor: string;
  role: DashboardSession['user']['role'];
  ip: string;
} {
  return { actor: session.user.username, role: session.user.role, ip: clientIp(request) };
}

function validationMessage(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
  }
  return error instanceof Error ? error.message : String(error);
}

class RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  hit(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      if (this.buckets.size > 10_000) {
        for (const [entry, value] of this.buckets) {
          if (value.resetAt <= now) this.buckets.delete(entry);
        }
      }
      return true;
    }
    bucket.count += 1;
    return bucket.count <= limit;
  }
}
