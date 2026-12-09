import type { AppConfig } from '../config.js';
import type { SecretStore } from '../security/secrets.js';
import type { SettingsService } from '../settings/service.js';
import { sha256 } from '../util/text.js';
import { AnthropicBrain } from './anthropic.js';
import { CopilotBrain } from './copilot.js';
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

  constructor(
    private readonly settings: SettingsService,
    private readonly secrets: SecretStore,
    private readonly config: AppConfig,
    private readonly role: BrainRole = 'reply',
  ) {}

  private resolve(): Brain {
    const connection = resolveConnection(this.settings.get(), this.role);
    const apiKey = this.apiKeyFor(connection);
    const fingerprint = this.fingerprint(connection, apiKey);
    if (this.current?.fingerprint === fingerprint) return this.current.brain;

    const brain = this.build(connection, apiKey);
    this.current = { fingerprint, brain };
    return brain;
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
    const params = connection.params;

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
    return new OpenClawBrain({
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
      openclawHeaders: false,
      sessionHeader: false,
      requireToken: false,
      healthPath: base.endsWith('/v1') ? '/models' : '/v1/models',
      providerName: 'openai-compatible',
    });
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
    return this.resolve().chat(request);
  }

  async stream(request: ChatRequest, onToken: (token: string) => void): Promise<BrainReply> {
    return this.resolve().stream(request, onToken);
  }

  async health(): Promise<boolean> {
    return this.resolve().health();
  }

  invalidate(): void {
    this.current = null;
  }
}
