import type { AppConfig } from '../config.js';
import type { SecretStore } from '../security/secrets.js';
import type { SettingsService } from '../settings/service.js';
import { sha256 } from '../util/text.js';
import { AnthropicBrain } from './anthropic.js';
import { OpenClawBrain } from './openclaw.js';
import type { Brain, BrainReply, ChatRequest } from './types.js';

/**
 * Enrutador de IA: construye el cliente a partir de la configuracion viva del
 * dashboard. Cambiar provider/modelo/base URL/API key no requiere reiniciar.
 *
 * Cada instancia tiene un rol fijo: `reply` redacta las respuestas y `judge`
 * decide si participar. Ambos pueden compartir conexion o usar `judgeAi`.
 */
export type BrainRole = 'reply' | 'judge';

export class BrainRouter implements Brain {
  private current: { fingerprint: string; brain: Brain } | null = null;

  constructor(
    private readonly settings: SettingsService,
    private readonly secrets: SecretStore,
    private readonly config: AppConfig,
    private readonly role: BrainRole = 'reply',
  ) {}

  private resolve(): Brain {
    const connections = this.settings.get().connections;
    const useJudge = this.role === 'judge' && connections.useSeparateJudge;
    const ai = useJudge ? connections.judgeAi : connections.ai;
    const secretKey = this.safeSecret(useJudge ? 'judgeAi.apiKey' : 'ai.apiKey');
    const apiKey =
      secretKey ??
      (ai.provider === 'openclaw' ? this.config.karakord.gatewayToken : this.config.ai.apiKey);
    const fingerprint = sha256(
      JSON.stringify({
        role: this.role,
        useJudge,
        provider: ai.provider,
        baseUrl: ai.baseUrl,
        model: ai.model,
        agentId: ai.agentId,
        timeoutMs: ai.timeoutMs,
        maxRetries: ai.maxRetries,
        streaming: ai.streaming,
        temperature: ai.temperature,
        topP: ai.topP,
        frequencyPenalty: ai.frequencyPenalty,
        presencePenalty: ai.presencePenalty,
        stop: ai.stop,
        seed: ai.seed,
        maxTokens: ai.maxTokens,
        key: apiKey ? sha256(apiKey) : '',
      }),
    );
    if (this.current?.fingerprint === fingerprint) return this.current.brain;

    let brain: Brain;
    if (ai.provider === 'anthropic') {
      brain = new AnthropicBrain({
        baseUrl: ai.baseUrl || 'https://api.anthropic.com',
        apiKey,
        model: ai.model,
        timeoutMs: ai.timeoutMs,
        maxRetries: ai.maxRetries,
        streamEnabled: ai.streaming,
        maxTokens: ai.maxTokens,
        temperature: ai.temperature,
        maxConcurrent: this.config.karakord.maxConcurrentBrain,
      });
    } else if (ai.provider === 'openclaw') {
      brain = new OpenClawBrain({
        baseUrl: ai.baseUrl || this.config.karakord.gatewayUrl,
        token: apiKey,
        agentId: ai.agentId,
        model: ai.model || `openclaw/${ai.agentId}`,
        timeoutMs: ai.timeoutMs,
        maxRetries: ai.maxRetries,
        retryBaseMs: this.config.karakord.gatewayRetryBaseMs,
        maxConcurrent: this.config.karakord.maxConcurrentBrain,
        streamEnabled: ai.streaming,
        temperature: ai.temperature,
        topP: ai.topP,
        frequencyPenalty: ai.frequencyPenalty,
        presencePenalty: ai.presencePenalty,
        stop: ai.stop,
        seed: ai.seed,
        maxTokens: ai.maxTokens,
        healthPath: '/health',
        providerName: 'openclaw',
      });
    } else {
      const base = (ai.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
      brain = new OpenClawBrain({
        baseUrl: base,
        token: apiKey,
        agentId: ai.agentId,
        model: ai.model,
        timeoutMs: ai.timeoutMs,
        maxRetries: ai.maxRetries,
        retryBaseMs: this.config.karakord.gatewayRetryBaseMs,
        maxConcurrent: this.config.karakord.maxConcurrentBrain,
        streamEnabled: ai.streaming,
        temperature: ai.temperature,
        topP: ai.topP,
        frequencyPenalty: ai.frequencyPenalty,
        presencePenalty: ai.presencePenalty,
        stop: ai.stop,
        seed: ai.seed,
        maxTokens: ai.maxTokens,
        openclawHeaders: false,
        sessionHeader: false,
        requireToken: false,
        healthPath: base.endsWith('/v1') ? '/models' : '/v1/models',
        providerName: 'openai-compatible',
      });
    }
    this.current = { fingerprint, brain };
    return brain;
  }

  private safeSecret(name: string): string | undefined {
    try {
      return this.secrets.get(name);
    } catch {
      return undefined;
    }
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
