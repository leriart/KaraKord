import type { AppConfig } from '../config.js';
import { logger } from '../logger.js';
import type { SecretStore } from '../security/secrets.js';
import type { SettingsService } from '../settings/service.js';
import { sha256 } from '../util/text.js';
import { AnthropicBrain } from './anthropic.js';
import { CopilotBrain } from './copilot.js';
import { FallbackBrain } from './fallback.js';
import { OpenClawBrain } from './openclaw.js';
import { resolveConnection, type BrainRole, type ResolvedConnection } from './roles.js';
import type { Brain, BrainReply, ChatRequest } from './types.js';

export type { BrainRole };

/**
 * Enrutador de IA: construye el cliente a partir de la configuracion viva del
 * dashboard. Cambiar rol, proveedor, modelo, base URL o clave no requiere
 * reiniciar.
 *
 * Cada rol (`reply`, `judge`, `agent`, `vision`, `voice`, `summary`,
 * `extraction`) puede asignarse a un proveedor del catalogo. Si no lo esta,
 * hereda la conexion antigua (`connections.ai`, o `judgeAi` para el juez).
 */
export class BrainRouter implements Brain {
  private current: { fingerprint: string; brain: Brain } | null = null;
  /** Proveedor de la última resolución, para aplicar sus reglas a cada petición. */
  private activeProviderId = '';

  constructor(
    private readonly settings: SettingsService,
    private readonly secrets: SecretStore,
    private readonly config: AppConfig,
    private readonly role: BrainRole = 'reply',
  ) {}

  private resolve(): Brain {
    const settings = this.settings.get();
    const primary = resolveConnection(settings, this.role);
    // Cadena: proveedor del rol -> respaldos configurados -> conexion heredada.
    const chain: Array<{ connection: ResolvedConnection; apiKey?: string }> = [
      { connection: primary, apiKey: this.apiKeyFor(primary) },
    ];
    for (const entry of this.config.fallbackChain ?? []) {
      const connection = this.connectionFor(settings, entry.provider, entry.model);
      if (connection) chain.push({ connection, apiKey: this.apiKeyFor(connection) });
    }
    if (primary.source === 'role') {
      const legacy = this.fallbackConnection(settings);
      chain.push({ connection: legacy, apiKey: this.apiKeyFor(legacy) });
    }
    const unique = chain.filter(
      (item, index) =>
        !chain.slice(0, index).some((other) => sameTarget(other.connection, item.connection)),
    );
    const fingerprint = unique
      .map((item) => this.fingerprint(item.connection, item.apiKey))
      .join('|');
    if (this.current?.fingerprint === fingerprint) return this.current.brain;

    const last = unique[unique.length - 1];
    let brain = this.build(last.connection, last.apiKey);
    for (let index = unique.length - 2; index >= 0; index -= 1) {
      const item = unique[index] as { connection: ResolvedConnection; apiKey?: string };
      brain = new FallbackBrain(this.build(item.connection, item.apiKey), brain, this.role);
    }
    logger.debug(
      {
        role: this.role,
        provider: primary.providerId || primary.api,
        model: primary.model,
        source: primary.source,
        chain: unique.map(
          (item) => `${item.connection.providerId || item.connection.api}:${item.connection.model}`,
        ),
      },
      'Cerebro resuelto',
    );
    this.current = { fingerprint, brain };
    this.activeProviderId = primary.providerId;
    return brain;
  }

  /**
   * Reglas que dependen del proveedor y del turno, no solo del cliente:
   * Kimi Code rechaza cualquier `temperature` distinta de 1, y el respondedor
   * manda la suya en cada petición, así que hay que corregirla aquí.
   */
  private withProviderRules(request: ChatRequest): ChatRequest {
    if (this.activeProviderId !== 'kimi-code') return request;
    if (request.temperature === 1) return request;
    return { ...request, temperature: 1 };
  }

  /** Resuelve una conexion concreta (proveedor + modelo) para la cadena. */
  private connectionFor(
    settings: ReturnType<SettingsService['get']>,
    providerId: string,
    model: string,
  ): ResolvedConnection | null {
    const synthetic = {
      ...settings,
      connections: {
        ...settings.connections,
        roles: {
          ...settings.connections.roles,
          [this.role]: { provider: providerId, model },
        },
      },
    };
    const connection = resolveConnection(
      synthetic as ReturnType<SettingsService['get']>,
      this.role,
    );
    return connection.source === 'role' ? connection : null;
  }

  /**
   * Conexion heredada (la de `AI_*` o `judgeAi`) para usar como respaldo: se
   * resuelve el mismo rol con la asignacion vacia.
   */
  private fallbackConnection(
    settings: ReturnType<SettingsService['get']>,
  ): ResolvedConnection {
    const cleared = {
      ...settings,
      connections: {
        ...settings.connections,
        roles: { ...settings.connections.roles, [this.role]: { provider: '', model: '' } },
      },
    };
    // El modelo de respaldo puede no estar asignado a un rol propio.
    return resolveConnection(cleared as ReturnType<SettingsService['get']>, this.role);
  }

  private apiKeyFor(connection: ResolvedConnection): string | undefined {
    const secret = this.safeSecret(connection.secretName);
    if (secret) return secret;
    // Solo la conexion heredada mantiene el fallback historico a .env. Un rol
    // con proveedor propio no debe reutilizar la clave de otro proveedor.
    if (connection.source === 'legacy') {
      return connection.api === 'openclaw'
        ? this.config.karakord.gatewayToken
        : this.config.ai.apiKey;
    }
    return undefined;
  }

  private fingerprint(connection: ResolvedConnection, apiKey: string | undefined): string {
    return sha256(
      JSON.stringify({
        role: this.role,
        source: connection.source,
        providerId: connection.providerId,
        api: connection.api,
        baseUrl: connection.baseUrl,
        model: connection.model,
        params: connection.params,
        key: apiKey ? sha256(apiKey) : '',
      }),
    );
  }

  private build(connection: ResolvedConnection, apiKey: string | undefined): Brain {
    const params = this.providerParams(connection);

    if (connection.api === 'anthropic') {
      return new AnthropicBrain({
        baseUrl: connection.baseUrl || 'https://api.anthropic.com',
        apiKey,
        model: connection.model,
        timeoutMs: params.timeoutMs,
        maxRetries: params.maxRetries,
        streamEnabled: params.streaming,
        maxTokens: params.maxTokens,
        temperature: params.temperature,
        maxConcurrent: this.config.karakord.maxConcurrentBrain,
      });
    }

    if (connection.api === 'openclaw') {
      return new OpenClawBrain({
        baseUrl: connection.baseUrl || this.config.karakord.gatewayUrl,
        token: apiKey,
        agentId: params.agentId,
        model: connection.model || `openclaw/${params.agentId}`,
        timeoutMs: params.timeoutMs,
        maxRetries: params.maxRetries,
        retryBaseMs: this.config.karakord.gatewayRetryBaseMs,
        maxConcurrent: this.config.karakord.maxConcurrentBrain,
        streamEnabled: params.streaming,
        temperature: params.temperature,
        topP: params.topP,
        frequencyPenalty: params.frequencyPenalty,
        presencePenalty: params.presencePenalty,
        stop: params.stop,
        seed: params.seed,
        maxTokens: params.maxTokens,
        healthPath: '/health',
        providerName: 'openclaw',
      });
    }

    if (connection.api === 'copilot') {
      return new CopilotBrain({
        githubToken: apiKey ?? '',
        model: connection.model,
        baseUrl: connection.baseUrl || undefined,
        timeoutMs: params.timeoutMs,
        maxRetries: params.maxRetries,
        maxTokens: params.maxTokens,
        temperature: params.temperature,
        streamEnabled: params.streaming,
        maxConcurrent: this.config.karakord.maxConcurrentBrain,
      });
    }

    const base = (connection.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const brain = new OpenClawBrain({
      baseUrl: base,
      token: apiKey,
      agentId: params.agentId,
      model: connection.model,
      timeoutMs: params.timeoutMs,
      maxRetries: params.maxRetries,
      retryBaseMs: this.config.karakord.gatewayRetryBaseMs,
      maxConcurrent: this.config.karakord.maxConcurrentBrain,
      streamEnabled: params.streaming,
      temperature: params.temperature,
      topP: params.topP,
      frequencyPenalty: params.frequencyPenalty,
      presencePenalty: params.presencePenalty,
      stop: params.stop,
      seed: params.seed,
      maxTokens: params.maxTokens,
      ...(this.reasoningEffortFor(connection)
        ? { reasoningEffort: this.reasoningEffortFor(connection) }
        : {}),
      openclawHeaders: false,
      sessionHeader: false,
      requireToken: false,
      healthPath: base.endsWith('/v1') ? '/models' : '/v1/models',
      providerName: 'openai-compatible',
    });
    // Kimi Code rechaza cualquier temperature distinta de 1, también cuando
    // actúa como respaldo de otro proveedor.
    return connection.providerId === 'kimi-code' ? new FixedTemperatureBrain(brain, 1) : brain;
  }

  /**
   * Algunos proveedores rechazan los parámetros generales del dashboard:
   * Kimi Code exige temperature=1 y top_p=0.95 exactos. Se ajusta por
   * proveedor sin tocar la configuración compartida del resto de roles.
   */
  private providerParams(connection: ResolvedConnection): ResolvedConnection['params'] {
    if (connection.providerId !== 'kimi-code') return connection.params;
    return {
      ...connection.params,
      temperature: 1,
      topP: 0.95,
      frequencyPenalty: 0,
      presencePenalty: 0,
    };
  }

  /**
   * Esfuerzo de razonamiento por proveedor y rol.
   *
   * Kimi Code razona siempre; en chat basta «low». DeepSeek V4.1 Flash acepta
   * reasoning_effort: en voz se desactiva («none») porque la latencia manda y
   * el turno es corto; en texto se queda en «low». Se puede forzar con
   * KARAKORD_AI_REASONING_EFFORT.
   */
  private reasoningEffortFor(
    connection: ResolvedConnection,
  ): 'none' | 'low' | 'high' | 'max' | undefined {
    if (connection.providerId === 'kimi-code') return 'low';
    if (connection.providerId === 'deepseek') {
      return this.config.ai.reasoningEffort ?? (this.role === 'voice' ? 'none' : 'low');
    }
    return undefined;
  }

  private safeSecret(name: string): string | undefined {
    try {
      return this.secrets.get(name);
    } catch {
      return undefined;
    }
  }

  /** Diagnostico sin secretos: que conexion resolveria el rol ahora mismo. */
  describe(): { role: BrainRole; source: 'role' | 'legacy'; providerId: string; model: string } {
    const connection = resolveConnection(this.settings.get(), this.role);
    return {
      role: this.role,
      source: connection.source,
      providerId: connection.providerId,
      model: connection.model,
    };
  }

  async chat(request: ChatRequest): Promise<BrainReply> {
    const brain = this.resolve();
    return brain.chat(this.withProviderRules(request));
  }

  async stream(request: ChatRequest, onToken: (token: string) => void): Promise<BrainReply> {
    const brain = this.resolve();
    return brain.stream(this.withProviderRules(request), onToken);
  }

  async health(): Promise<boolean> {
    return this.resolve().health();
  }

  invalidate(): void {
    this.current = null;
  }
}

/** true si dos conexiones apuntan al mismo endpoint y modelo (no habría respaldo real). */
function sameTarget(a: ResolvedConnection, b: ResolvedConnection): boolean {
  return (
    a.api === b.api &&
    a.baseUrl.replace(/\/+$/, '') === b.baseUrl.replace(/\/+$/, '') &&
    a.model === b.model
  );
}

/** Fija la temperatura de cada petición (proveedores que exigen un valor exacto). */
class FixedTemperatureBrain implements Brain {
  constructor(
    private readonly inner: Brain,
    private readonly temperature: number,
  ) {}

  chat(request: ChatRequest): Promise<BrainReply> {
    return this.inner.chat({ ...request, temperature: this.temperature });
  }

  stream(request: ChatRequest, onToken: (token: string) => void): Promise<BrainReply> {
    return this.inner.stream({ ...request, temperature: this.temperature }, onToken);
  }

  health(): Promise<boolean> {
    return this.inner.health();
  }
}
