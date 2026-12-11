import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { listReplicateImageModels } from '../actions/replicateModels.js';
import { AnthropicBrain } from '../brain/anthropic.js';
import { MODEL_PROVIDERS, modelsFor, providerFor, type ModelProvider } from '../brain/catalog.js';
import {
  CopilotBrain,
  fetchCopilotUser,
  listCopilotModels,
  pollCopilotDeviceFlow,
  startCopilotDeviceFlow,
  type CopilotNetOptions,
} from '../brain/copilot.js';
import { OpenClawBrain } from '../brain/openclaw.js';
import { providerSecretName } from '../brain/roles.js';
import type { Brain } from '../brain/types.js';
import type { Db } from '../memory/db.js';
import type { MemoryStore } from '../memory/store.js';
import type { SecretStore } from '../security/secrets.js';
import {
  MODEL_ROLES,
  roleModelSchema,
  runtimeSettingsSchema,
  type ModelRole,
  type RoleModel,
  type RuntimeSettings,
  type SettingsService,
} from '../settings/service.js';
import { withTimeout } from '../util/async.js';

/** Secreto auxiliar para recordar el login de GitHub sin tocar el esquema. */
const COPILOT_LOGIN_SECRET = 'provider.copilot.login';

const MODELS_CACHE_TTL_MS = 5 * 60_000;
const MODELS_FETCH_TIMEOUT_MS = 8_000;
const MODELS_MAX_BYTES = 2_000_000;
const TEST_TIMEOUT_MS = 20_000;
const TEST_LIMIT_PER_MINUTE = 10;
const COPILOT_FLOWS_PER_OWNER = 3;
const COPILOT_STARTS_PER_HOUR = 5;

export interface ProvidersDeps {
  settings: SettingsService;
  secrets: SecretStore;
  memory: MemoryStore;
  db: Db;
  invalidateBrain?: () => void;
  /** Solo se usa en pruebas para inyectar `fetch` en el flujo de Copilot. */
  copilotNet?: CopilotNetOptions;
}

export interface ProviderRouteGuards {
  requireRole(
    request: FastifyRequest,
    reply: FastifyReply,
    role: 'viewer' | 'admin' | 'owner',
  ): { user: { username: string; id: string; role: string } } | null;
  requireMutation(
    request: FastifyRequest,
    reply: FastifyReply,
    role: 'viewer' | 'admin' | 'owner',
  ): { user: { username: string; id: string; role: string } } | null;
  clientIp(request: FastifyRequest): string;
  validationMessage(error: unknown): string;
}

interface ProviderView {
  id: string;
  name: string;
  api: string;
  auth: string;
  kinds: string[];
  defaultBaseUrl: string;
  baseUrl: string;
  connected: boolean;
  hasKey: boolean;
  docsUrl?: string;
  notes?: string;
}

interface CopilotView {
  connected: boolean;
  login?: string;
}

interface ProvidersResponse {
  providers: ProviderView[];
  roles: Record<ModelRole, RoleModel>;
  copilot: CopilotView;
}

interface ModelView {
  id: string;
  name: string;
  kind: 'chat' | 'image' | 'audio';
  vision?: boolean;
  reasoning?: boolean;
  tools?: boolean;
}

interface CopilotFlow {
  deviceCode: string;
  interval: number;
  expiresAt: number;
  owner: string;
  nextPollAt: number;
}

interface CachedModels {
  at: number;
  models: ModelView[];
}

/** Limitador de ventana fija sin dependencias. */
class WindowLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  hit(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= limit;
  }
}

function safeHas(secrets: SecretStore, name: string): boolean {
  try {
    return secrets.has(name);
  } catch {
    return false;
  }
}

function safeSecret(secrets: SecretStore, name: string): string | undefined {
  try {
    return secrets.get(name);
  } catch {
    return undefined;
  }
}

function isConnected(
  settings: RuntimeSettings,
  secrets: SecretStore,
  provider: ModelProvider,
): boolean {
  if (!settings.connections.providers[provider.id]) return false;
  if (provider.auth === 'none') return true;
  return safeHas(secrets, providerSecretName(provider.id));
}

function buildView(deps: ProvidersDeps): ProvidersResponse {
  const settings = deps.settings.get();
  const providers = MODEL_PROVIDERS.map((provider): ProviderView => {
    const entry = settings.connections.providers[provider.id];
    const hasKey = safeHas(deps.secrets, providerSecretName(provider.id));
    return {
      id: provider.id,
      name: provider.name,
      api: provider.api,
      auth: provider.auth,
      kinds: [...provider.kinds],
      defaultBaseUrl: provider.baseUrl,
      baseUrl: entry?.baseUrl ?? '',
      connected: Boolean(entry) && (provider.auth === 'none' || hasKey),
      hasKey,
      ...(provider.docsUrl ? { docsUrl: provider.docsUrl } : {}),
      ...(provider.notes ? { notes: provider.notes } : {}),
    };
  });
  const copilotProvider = providerFor('copilot');
  const login = safeSecret(deps.secrets, COPILOT_LOGIN_SECRET);
  return {
    providers,
    roles: { ...settings.connections.roles },
    copilot: {
      connected: copilotProvider ? isConnected(settings, deps.secrets, copilotProvider) : false,
      ...(login ? { login } : {}),
    },
  };
}

/** `update` mezcla registros y no puede borrar una clave; `replace` sí. */
function persistSettings(deps: ProvidersDeps, next: RuntimeSettings): void {
  deps.settings.replace(next, 'dashboard', undefined, { reason: 'providers.disconnect' });
}

export function parseBaseUrl(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: '' };
  if (trimmed.length > 500) return { ok: false, error: 'baseUrl demasiado larga (máx. 500)' };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: 'baseUrl invalida' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'baseUrl debe usar http o https' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'baseUrl no puede incluir credenciales' };
  }
  return { ok: true, value: trimmed };
}

function effectiveBaseUrl(
  settings: RuntimeSettings,
  provider: ModelProvider,
): string {
  return settings.connections.providers[provider.id]?.baseUrl || provider.baseUrl;
}

function buildTestBrain(
  deps: ProvidersDeps,
  settings: RuntimeSettings,
  provider: ModelProvider,
  model: string,
  apiKey: string | undefined,
): Brain {
  const baseUrl = effectiveBaseUrl(settings, provider);
  const fetchImpl = deps.copilotNet?.fetchImpl;
  if (provider.api === 'anthropic') {
    return new AnthropicBrain({
      baseUrl,
      apiKey,
      model,
      timeoutMs: TEST_TIMEOUT_MS,
      maxRetries: 0,
      streamEnabled: false,
      maxTokens: 16,
      temperature: 0,
      fetchImpl,
    });
  }
  if (provider.api === 'copilot') {
    return new CopilotBrain({
      githubToken: apiKey ?? '',
      model,
      baseUrl: baseUrl || undefined,
      timeoutMs: TEST_TIMEOUT_MS,
      maxRetries: 0,
      streamEnabled: false,
      maxTokens: 16,
      temperature: 0,
      fetchImpl,
    });
  }
  const base = baseUrl.replace(/\/+$/, '');
  if (provider.api === 'openclaw') {
    return new OpenClawBrain({
      baseUrl: base,
      token: apiKey,
      agentId: 'default',
      model: model || 'openclaw/default',
      timeoutMs: TEST_TIMEOUT_MS,
      maxRetries: 0,
      streamEnabled: false,
      maxTokens: 16,
      temperature: 0,
      healthPath: '/health',
      providerName: 'openclaw',
      fetchImpl,
    });
  }
  return new OpenClawBrain({
    baseUrl: base,
    token: apiKey,
    agentId: 'default',
    model,
    timeoutMs: TEST_TIMEOUT_MS,
    maxRetries: 0,
    streamEnabled: false,
    maxTokens: 16,
    temperature: 0,
    openclawHeaders: false,
    sessionHeader: false,
    requireToken: false,
    healthPath: base.endsWith('/v1') ? '/models' : '/v1/models',
    providerName: 'openai-compatible',
    fetchImpl,
  });
}

/** Mensaje de error sin URL interna, clave ni stack. */
function genericTestError(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return `HTTP ${status}`;
  const message = error instanceof Error ? error.message : '';
  const match = /\bHTTP (\d{3})\b/.exec(message);
  if (match) return `HTTP ${match[1]}`;
  return 'sin respuesta';
}

function catalogModels(providerId: string): ModelView[] {
  return modelsFor(providerId).map((model): ModelView => ({
    id: model.id,
    name: model.name,
    kind: model.kind,
    vision: model.vision,
    reasoning: model.reasoning,
    tools: model.tools,
  }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function fetchLiveModels(
  deps: ProvidersDeps,
  provider: ModelProvider,
  settings: RuntimeSettings,
  apiKey: string | undefined,
): Promise<ModelView[] | null> {
  if (provider.api === 'copilot') {
    if (!apiKey) return null;
    try {
      const live = await listCopilotModels(apiKey, deps.copilotNet);
      return live.map((model): ModelView => ({
        id: model.id,
        name: model.name || model.id,
        kind: 'chat',
        vision: model.vision,
      }));
    } catch {
      return null;
    }
  }
  if (provider.api !== 'openai-compatible') return null;
  const entry = settings.connections.providers[provider.id];
  if (!entry) return null;
  if (provider.auth !== 'none' && !apiKey) return null;

  const base = effectiveBaseUrl(settings, provider).replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(`${base}/models`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const headers: Record<string, string> = { accept: 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const fetchImpl = deps.copilotNet?.fetchImpl ?? fetch;
  try {
    const response = await withTimeout(
      fetchImpl(url.toString(), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
      }),
      MODELS_FETCH_TIMEOUT_MS + 1_000,
      'modelos del proveedor',
    );
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return null;
    }
    const text = await response.text();
    if (text.length > MODELS_MAX_BYTES) return null;
    const data = JSON.parse(text) as unknown;
    const entries = isRecord(data) && Array.isArray(data.data) ? data.data : [];
    const models: ModelView[] = [];
    for (const entryValue of entries) {
      if (!isRecord(entryValue)) continue;
      const id = entryValue.id;
      if (typeof id !== 'string' || id.length === 0) continue;
      models.push({ id, name: id, kind: 'chat' });
    }
    return models;
  } catch {
    return null;
  }
}

function mergeModels(catalog: ModelView[], live: ModelView[] | null): ModelView[] {
  const byId = new Map(catalog.map((model) => [model.id, model]));
  if (live) {
    for (const model of live) {
      if (byId.has(model.id)) continue;
      // Se conserva el `kind` real: forzarlo a `chat` ocultaba las imágenes.
      byId.set(model.id, { ...model });
    }
  }
  return [...byId.values()];
}

function cleanExpiredFlows(flows: Map<string, CopilotFlow>, now: number): void {
  for (const [id, flow] of flows) {
    if (flow.expiresAt <= now) flows.delete(id);
  }
}

function pruneStarts(starts: number[], now: number): number[] {
  return starts.filter((at) => now - at < 3_600_000);
}

export function registerProviderRoutes(
  app: FastifyInstance,
  deps: ProvidersDeps,
  guards: ProviderRouteGuards,
): void {
  const testLimiter = new WindowLimiter();
  const copilotStarts = new Map<string, number[]>();
  const flows = new Map<string, CopilotFlow>();
  const modelsCache = new Map<string, CachedModels>();

  const paramsSchema = z.object({ id: z.string().min(1).max(40) });
  const replicateModelsQuerySchema = z.object({
    query: z.string().max(80).optional(),
    refresh: z.enum(['1', '0', 'true', 'false']).optional(),
  });

  // ------------------------------------------------------------ catálogo
  app.get('/api/providers', async (request, reply) => {
    const session = guards.requireRole(request, reply, 'admin');
    if (!session) return;
    return buildView(deps);
  });

  app.get('/api/providers/:id/models', async (request, reply) => {
    const session = guards.requireRole(request, reply, 'admin');
    if (!session) return;
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'Proveedor no encontrado' });
    const provider = providerFor(params.data.id);
    if (!provider) return reply.code(404).send({ error: 'Proveedor no encontrado' });

    const settings = deps.settings.get();
    const connected = isConnected(settings, deps.secrets, provider);

    if (provider.id === 'replicate') {
      const query = replicateModelsQuerySchema.safeParse(request.query ?? {});
      if (!query.success) {
        return reply.code(400).send({ error: guards.validationMessage(query.error) });
      }
      const apiKey = connected ? safeSecret(deps.secrets, providerSecretName(provider.id)) : undefined;
      const result = await listReplicateImageModels({
        ...(apiKey ? { apiKey } : {}),
        baseUrl: effectiveBaseUrl(settings, provider),
        ...(query.data.query?.trim() ? { query: query.data.query.trim() } : {}),
        refresh: query.data.refresh === '1' || query.data.refresh === 'true',
        ...(deps.copilotNet?.fetchImpl ? { fetchImpl: deps.copilotNet.fetchImpl } : {}),
      });
      return {
        models: result.models,
        source: result.source,
        best: result.best,
        recommended: result.recommended,
        updatedAt: result.updatedAt,
        ...(result.error ? { error: result.error } : {}),
        ...(apiKey ? {} : { requiresConnection: true }),
      };
    }

    const catalog = catalogModels(provider.id);
    if (!connected) {
      return { models: catalog, source: 'catalog' as const };
    }

    const baseUrl = effectiveBaseUrl(settings, provider);
    const cacheKey = `${provider.id}|${baseUrl}`;
    const cached = modelsCache.get(cacheKey);
    if (cached && Date.now() - cached.at < MODELS_CACHE_TTL_MS) {
      return { models: cached.models, source: 'live' as const };
    }

    const apiKey = safeSecret(deps.secrets, providerSecretName(provider.id));
    const live = await fetchLiveModels(deps, provider, settings, apiKey);
    if (!live) return { models: catalog, source: 'catalog' as const };
    const models = mergeModels(catalog, live);
    modelsCache.set(cacheKey, { at: Date.now(), models });
    return { models, source: 'live' as const };
  });

  app.put('/api/providers/:id', async (request, reply) => {
    const session = guards.requireMutation(request, reply, 'admin');
    if (!session) return;
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'Proveedor no encontrado' });
    const provider = providerFor(params.data.id);
    if (!provider) return reply.code(404).send({ error: 'Proveedor no encontrado' });
    const body = z
      .object({
        baseUrl: z.string().max(1_000).optional(),
        apiKey: z.string().max(1_000).optional(),
        apiKeyAction: z.enum(['keep', 'set', 'clear']).optional(),
      })
      .safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: guards.validationMessage(body.error) });

    const keyAction =
      body.data.apiKeyAction ?? (body.data.apiKey !== undefined ? 'set' : 'keep');
    if (provider.id === 'copilot' && (body.data.apiKey !== undefined || keyAction === 'set')) {
      return reply
        .code(400)
        .send({ error: 'Copilot se conecta con el flujo de dispositivo, no con una API key' });
    }
    if (
      keyAction === 'set' &&
      (!body.data.apiKey ||
        body.data.apiKey.length < 4 ||
        body.data.apiKey.length > 500)
    ) {
      return reply.code(400).send({ error: 'API key invalida (4-500 caracteres)' });
    }

    let normalizedBase: string | undefined;
    if (body.data.baseUrl !== undefined) {
      const parsed = parseBaseUrl(body.data.baseUrl);
      if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
      normalizedBase = parsed.value;
    }

    const current = deps.settings.get();
    const existing = current.connections.providers[provider.id];
    const nextBaseUrl = normalizedBase ?? existing?.baseUrl ?? '';

    if (keyAction === 'set') {
      deps.secrets.set(providerSecretName(provider.id), body.data.apiKey as string);
    } else if (keyAction === 'clear') {
      deps.secrets.delete(providerSecretName(provider.id));
    }

    if (existing || body.data.baseUrl !== undefined || keyAction === 'set') {
      deps.settings.update(
        { connections: { providers: { [provider.id]: { baseUrl: nextBaseUrl } } } },
        session.user.username,
        guards.clientIp(request),
      );
    }
    deps.invalidateBrain?.();
    deps.memory.audit({
      actor: session.user.username,
      action: 'providers.update',
      target: provider.id,
      detail: {
        id: provider.id,
        baseUrlChanged:
          body.data.baseUrl !== undefined && nextBaseUrl !== (existing?.baseUrl ?? ''),
        keyAction,
      },
      ip: guards.clientIp(request),
    });
    return buildView(deps);
  });

  app.delete('/api/providers/:id', async (request, reply) => {
    const session = guards.requireMutation(request, reply, 'admin');
    if (!session) return;
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'Proveedor no encontrado' });
    const provider = providerFor(params.data.id);
    if (!provider) return reply.code(404).send({ error: 'Proveedor no encontrado' });

    deps.secrets.delete(providerSecretName(provider.id));
    if (provider.id === 'copilot') deps.secrets.delete(COPILOT_LOGIN_SECRET);

    const current = deps.settings.get();
    const providers = { ...current.connections.providers };
    delete providers[provider.id];
    const roles = { ...current.connections.roles };
    const rolesReset: ModelRole[] = [];
    for (const role of MODEL_ROLES) {
      if (roles[role].provider === provider.id) {
        roles[role] = { provider: '', model: '' };
        rolesReset.push(role);
      }
    }
    persistSettings(deps, {
      ...current,
      connections: { ...current.connections, providers, roles },
    });
    deps.invalidateBrain?.();
    deps.memory.audit({
      actor: session.user.username,
      action: 'providers.disconnect',
      target: provider.id,
      detail: { id: provider.id, rolesReset },
      ip: guards.clientIp(request),
    });
    return buildView(deps);
  });

  app.post('/api/providers/:id/test', async (request, reply) => {
    const session = guards.requireMutation(request, reply, 'admin');
    if (!session) return;
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'Proveedor no encontrado' });
    const provider = providerFor(params.data.id);
    if (!provider) return reply.code(404).send({ error: 'Proveedor no encontrado' });
    const body = z
      .object({ model: z.string().max(200).optional() })
      .safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'Modelo invalido' });
    if (!testLimiter.hit(`provider-test:${session.user.id}`, TEST_LIMIT_PER_MINUTE, 60_000)) {
      return reply.code(429).send({ error: 'Demasiadas pruebas; espera un minuto.' });
    }

    const model = body.data.model?.trim() || modelsFor(provider.id, 'chat')[0]?.id || '';
    if (!model) return reply.code(400).send({ error: 'El proveedor no tiene modelos de chat' });

    const settings = deps.settings.get();
    const apiKey = safeSecret(deps.secrets, providerSecretName(provider.id));
    if (provider.auth !== 'none' && !apiKey) {
      deps.memory.audit({
        actor: session.user.username,
        action: 'providers.test',
        target: provider.id,
        detail: { id: provider.id, model, ok: false },
        ip: guards.clientIp(request),
      });
      return { ok: false, model, error: 'Sin clave configurada' };
    }

    const started = Date.now();
    try {
      const brain = buildTestBrain(deps, settings, provider, model, apiKey);
      const result = await brain.chat({
        sessionKey: 'karakord:provider-test',
        messages: [{ role: 'user', content: 'Responde solo: ok' }],
        maxTokens: 16,
        temperature: 0,
        timeoutMs: TEST_TIMEOUT_MS,
      });
      deps.memory.audit({
        actor: session.user.username,
        action: 'providers.test',
        target: provider.id,
        detail: { id: provider.id, model, ok: true },
        ip: guards.clientIp(request),
      });
      return {
        ok: true,
        latencyMs: Date.now() - started,
        model: result.model || model,
      };
    } catch (error) {
      deps.memory.audit({
        actor: session.user.username,
        action: 'providers.test',
        target: provider.id,
        detail: { id: provider.id, model, ok: false },
        ip: guards.clientIp(request),
      });
      return {
        ok: false,
        latencyMs: Date.now() - started,
        model,
        error: genericTestError(error),
      };
    }
  });

  // -------------------------------------------------------- roles de modelo
  app.put('/api/model-roles', async (request, reply) => {
    const session = guards.requireMutation(request, reply, 'admin');
    if (!session) return;
    const body = z
      .object({
        roles: z.partialRecord(
          z.enum(MODEL_ROLES),
          z.object({ provider: z.string().max(40), model: z.string().max(200) }),
        ),
      })
      .safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: guards.validationMessage(body.error) });

    const settings = deps.settings.get();
    const patch: Partial<Record<ModelRole, RoleModel>> = {};
    for (const [role, raw] of Object.entries(body.data.roles) as Array<
      [ModelRole, { provider: string; model: string }]
    >) {
      const parsed = roleModelSchema.safeParse(raw);
      if (!parsed.success) {
        return reply.code(400).send({ error: `Rol ${role} invalido` });
      }
      const providerId = parsed.data.provider;
      if (providerId === '') {
        patch[role] = { provider: '', model: '' };
        continue;
      }
      const provider = providerFor(providerId);
      if (!provider) {
        return reply.code(400).send({ error: `Proveedor desconocido para el rol ${role}` });
      }
      if (!isConnected(settings, deps.secrets, provider)) {
        return reply.code(400).send({ error: `El proveedor ${providerId} no esta conectado` });
      }
      if (role === 'image' && !provider.kinds.includes('image')) {
        return reply
          .code(400)
          .send({ error: `El proveedor ${providerId} no genera imagenes` });
      }
      const model = parsed.data.model.trim();
      if (!model) return reply.code(400).send({ error: `Falta el modelo del rol ${role}` });
      patch[role] = { provider: providerId, model };
    }

    deps.settings.update(
      { connections: { roles: patch } },
      session.user.username,
      guards.clientIp(request),
    );
    deps.invalidateBrain?.();
    deps.memory.audit({
      actor: session.user.username,
      action: 'models.roles.update',
      target: 'runtime',
      detail: { roles: patch },
      ip: guards.clientIp(request),
    });
    return { roles: deps.settings.get().connections.roles };
  });

  // ---------------------------------------------------- GitHub Copilot (owner)
  app.post('/api/providers/copilot/device/start', async (request, reply) => {
    const session = guards.requireMutation(request, reply, 'owner');
    if (!session) return;
    const now = Date.now();
    cleanExpiredFlows(flows, now);

    const owner = session.user.username;
    const starts = pruneStarts(copilotStarts.get(owner) ?? [], now);
    const active = [...flows.values()].filter((flow) => flow.owner === owner).length;
    if (starts.length >= COPILOT_STARTS_PER_HOUR || active >= COPILOT_FLOWS_PER_OWNER) {
      return reply.code(429).send({ error: 'Demasiados intentos de conexion con GitHub' });
    }

    let device: Awaited<ReturnType<typeof startCopilotDeviceFlow>>;
    try {
      device = await startCopilotDeviceFlow(deps.copilotNet);
    } catch {
      return reply.code(502).send({ error: 'No se pudo iniciar el flujo de GitHub' });
    }
    starts.push(now);
    copilotStarts.set(owner, starts);
    const flowId = randomUUID();
    flows.set(flowId, {
      deviceCode: device.deviceCode,
      interval: Math.max(0, device.interval),
      expiresAt: now + device.expiresIn * 1_000,
      owner,
      nextPollAt: now + Math.max(0, device.interval) * 1_000,
    });
    return {
      flowId,
      userCode: device.userCode,
      verificationUri: device.verificationUri,
      expiresIn: device.expiresIn,
      interval: device.interval,
    };
  });

  app.post('/api/providers/copilot/device/poll', async (request, reply) => {
    const session = guards.requireMutation(request, reply, 'owner');
    if (!session) return;
    const body = z
      .object({ flowId: z.string().min(1).max(100) })
      .safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'flowId invalido' });

    const flow = flows.get(body.data.flowId);
    if (!flow || flow.owner !== session.user.username) {
      return reply.code(404).send({ error: 'Flujo no encontrado' });
    }
    const now = Date.now();
    if (now >= flow.expiresAt) {
      flows.delete(body.data.flowId);
      return { status: 'expired' as const };
    }
    if (now < flow.nextPollAt) return { status: 'pending' as const };

    flow.nextPollAt = now + flow.interval * 1_000;
    let result: Awaited<ReturnType<typeof pollCopilotDeviceFlow>>;
    try {
      result = await pollCopilotDeviceFlow(flow.deviceCode, deps.copilotNet);
    } catch {
      return reply.code(502).send({ error: 'No se pudo consultar GitHub' });
    }

    if (result.status === 'pending') return { status: 'pending' as const };
    if (result.status === 'slow_down') {
      flow.interval += 5;
      flow.nextPollAt = Date.now() + flow.interval * 1_000;
      return { status: 'slow_down' as const };
    }
    if (result.status === 'expired') {
      flows.delete(body.data.flowId);
      return { status: 'expired' as const };
    }
    if (result.status === 'denied') {
      flows.delete(body.data.flowId);
      return { status: 'denied' as const };
    }
    if (result.status !== 'ok') return { status: 'pending' as const };

    deps.secrets.set(providerSecretName('copilot'), result.token);
    let login: string | undefined;
    try {
      const user = await fetchCopilotUser(result.token, deps.copilotNet);
      login = user?.login;
    } catch {
      login = undefined;
    }
    if (login) deps.secrets.set(COPILOT_LOGIN_SECRET, login);
    const settings = deps.settings.get();
    if (!settings.connections.providers.copilot) {
      deps.settings.update(
        { connections: { providers: { copilot: { baseUrl: '' } } } },
        session.user.username,
        guards.clientIp(request),
      );
    }
    flows.delete(body.data.flowId);
    deps.invalidateBrain?.();
    deps.memory.audit({
      actor: session.user.username,
      action: 'providers.copilot.connect',
      target: 'copilot',
      detail: { login: login ?? null },
      ip: guards.clientIp(request),
    });
    return { status: 'ok' as const, ...(login ? { login } : {}) };
  });
}
