import { randomUUID } from 'node:crypto';
import { logger } from '../logger.js';
import { AbortError, KeyedQueue, Semaphore, retry, withTimeout } from '../util/async.js';
import { extractToolCalls, serializeMessages } from './openclaw.js';
import {
  BrainError,
  type Brain,
  type BrainReply,
  type ChatRequest,
  type ChatUsage,
} from './types.js';

/** Id de proveedor con el que el catálogo expone GitHub Copilot. */
export const COPILOT_PROVIDER_ID = 'copilot';

export interface CopilotNetOptions {
  fetchImpl?: typeof fetch;
  clientId?: string;
}

/**
 * OAuth App pública de VS Code. Es el `client_id` que usan LiteLLM y
 * `opencode-copilot-auth`: sus tokens sí pueden canjearse en
 * `/copilot_internal/v2/token`, a diferencia de la app propia de OpenCode.
 * No es un secreto: identifica al cliente, no al usuario.
 */
const DEFAULT_COPILOT_CLIENT_ID = 'Iv1.b507a08c87ecfe98';

const GITHUB_DEVICE_CODE_URL = 'https://github.com/login/device/code';
const GITHUB_ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_USER_URL = 'https://api.github.com/user';
const GITHUB_COPILOT_TOKEN_URL = 'https://api.github.com/copilot_internal/v2/token';
const COPILOT_API_BASE = 'https://api.githubcopilot.com';

const USER_AGENT = 'GitHubCopilotChat/0.32.4';
const EDITOR_VERSION = 'vscode/1.105.1';
const EDITOR_PLUGIN_VERSION = 'copilot-chat/0.32.4';
const INTEGRATION_ID = 'vscode-chat';

const NET_TIMEOUT_MS = 15_000;
const TOKEN_REFRESH_MARGIN_MS = 2 * 60_000;

interface CopilotToken {
  token: string;
  expiresAtMs: number;
  /** Host de la API para esta cuenta (individual, business o enterprise). */
  apiBase?: string;
}

/** Solo se acepta un host de Copilot por https; cualquier otra cosa se ignora. */
function copilotApiBase(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:') return undefined;
    if (host !== 'api.githubcopilot.com' && !host.endsWith('.githubcopilot.com')) return undefined;
    return `https://${host}`;
  } catch {
    return undefined;
  }
}

interface CopilotResponse {
  model?: unknown;
  choices?: Array<{
    message?: { content?: unknown; tool_calls?: unknown };
    delta?: { content?: unknown };
    finish_reason?: unknown;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
  };
}

function clientId(options: CopilotNetOptions): string {
  const configured = options.clientId?.trim();
  if (configured) return configured;
  const fromEnv = process.env.KARAKORD_COPILOT_CLIENT_ID?.trim();
  return fromEnv || DEFAULT_COPILOT_CLIENT_ID;
}

function githubHeaders(): Record<string, string> {
  return {
    accept: 'application/json',
    'user-agent': USER_AGENT,
    'editor-version': EDITOR_VERSION,
    'editor-plugin-version': EDITOR_PLUGIN_VERSION,
    'copilot-integration-id': INTEGRATION_ID,
  };
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  label: string,
): Promise<Response> {
  try {
    return await withTimeout(
      fetchImpl(url, { ...init, signal: AbortSignal.timeout(NET_TIMEOUT_MS) }),
      NET_TIMEOUT_MS + 1_000,
      label,
    );
  } catch {
    throw new Error(`No se pudo contactar con ${label}`);
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberField(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Paso 1 del login: código de dispositivo de GitHub. Devuelve el código que el
 * usuario pega en la web y los parámetros de sondeo.
 */
export async function startCopilotDeviceFlow(
  options: CopilotNetOptions = {},
): Promise<{
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchWithTimeout(
    fetchImpl,
    GITHUB_DEVICE_CODE_URL,
    {
      method: 'POST',
      headers: { ...githubHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: clientId(options), scope: 'read:user' }),
    },
    'GitHub',
  );
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(`GitHub devolvio HTTP ${response.status} al iniciar el dispositivo`);
  }
  const data = await readJson(response);
  if (!isRecord(data)) throw new Error('GitHub devolvio una respuesta invalida');
  const deviceCode = stringField(data.device_code);
  const userCode = stringField(data.user_code);
  const verificationUri = stringField(data.verification_uri);
  if (!deviceCode || !userCode || !verificationUri) {
    throw new Error('GitHub devolvio una respuesta incompleta');
  }
  return {
    deviceCode,
    userCode,
    verificationUri,
    expiresIn: numberField(data.expires_in, 900),
    interval: numberField(data.interval, 5),
  };
}

/**
 * Paso 2: sondeo del código de dispositivo. No lanza en los estados normales
 * (`pending`, `slow_down`, `expired`, `denied`); solo en fallos de red/HTTP.
 */
export async function pollCopilotDeviceFlow(
  deviceCode: string,
  options: CopilotNetOptions = {},
): Promise<
  { status: 'pending' | 'slow_down' | 'expired' | 'denied' } | { status: 'ok'; token: string }
> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchWithTimeout(
    fetchImpl,
    GITHUB_ACCESS_TOKEN_URL,
    {
      method: 'POST',
      headers: { ...githubHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId(options),
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
    },
    'GitHub',
  );
  const data = await readJson(response);
  if (!isRecord(data)) {
    if (!response.ok) {
      throw new Error(`GitHub devolvio HTTP ${response.status} al consultar el dispositivo`);
    }
    throw new Error('GitHub devolvio una respuesta invalida');
  }
  const token = stringField(data.access_token);
  if (token) return { status: 'ok', token };

  switch (stringField(data.error)) {
    case 'authorization_pending':
      return { status: 'pending' };
    case 'slow_down':
      return { status: 'slow_down' };
    case 'expired_token':
      return { status: 'expired' };
    case 'access_denied':
      return { status: 'denied' };
  }
  if (!response.ok) {
    throw new Error(`GitHub devolvio HTTP ${response.status} al consultar el dispositivo`);
  }
  throw new Error('GitHub devolvio un estado de dispositivo desconocido');
}

/** Datos públicos de la cuenta que autorizó el dispositivo. */
export async function fetchCopilotUser(
  githubToken: string,
  options: CopilotNetOptions = {},
): Promise<{ login: string } | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchWithTimeout(
    fetchImpl,
    GITHUB_USER_URL,
    {
      method: 'GET',
      headers: { ...githubHeaders(), authorization: `token ${githubToken}` },
    },
    'GitHub',
  );
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    return null;
  }
  const data = await readJson(response);
  if (!isRecord(data)) return null;
  const login = stringField(data.login);
  return login ? { login } : null;
}

/** Canjea el token OAuth largo por un token corto de la API de Copilot. */
async function exchangeCopilotToken(
  githubToken: string,
  options: CopilotNetOptions = {},
): Promise<CopilotToken> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchWithTimeout(
    fetchImpl,
    GITHUB_COPILOT_TOKEN_URL,
    {
      method: 'GET',
      headers: { ...githubHeaders(), authorization: `token ${githubToken}` },
    },
    'GitHub',
  );
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(`GitHub devolvio HTTP ${response.status} al pedir el token de Copilot`);
  }
  const data = await readJson(response);
  if (!isRecord(data)) throw new Error('GitHub devolvio un token de Copilot invalido');
  const token = stringField(data.token);
  if (!token) throw new Error('GitHub devolvio un token de Copilot invalido');
  const rawExpires =
    typeof data.expires_at === 'number'
      ? data.expires_at
      : typeof data.expires_at === 'string'
        ? Number(data.expires_at)
        : Number.NaN;
  const apiBase = copilotApiBase(isRecord(data.endpoints) ? data.endpoints.api : undefined);
  return {
    token,
    expiresAtMs: Number.isFinite(rawExpires)
      ? rawExpires * 1_000
      : Date.now() + 25 * 60_000,
    ...(apiBase ? { apiBase } : {}),
  };
}

/**
 * Lista los modelos de chat que la cuenta puede usar. Se descartan embeddings y
 * modelos con política `disabled`; `model_picker_enabled` no es fiable (GitHub
 * lo devuelve en false para modelos perfectamente usables).
 */
export async function listCopilotModels(
  githubToken: string,
  options: CopilotNetOptions = {},
): Promise<Array<{ id: string; name: string; vision: boolean }>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const { token } = await exchangeCopilotToken(githubToken, options);
  const response = await fetchWithTimeout(
    fetchImpl,
    `${COPILOT_API_BASE}/models`,
    {
      method: 'GET',
      headers: { ...githubHeaders(), authorization: `Bearer ${token}` },
    },
    'Copilot',
  );
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(`Copilot devolvio HTTP ${response.status} al listar modelos`);
  }
  const data = await readJson(response);
  const entries = isRecord(data) && Array.isArray(data.data) ? data.data : [];
  const models: Array<{ id: string; name: string; vision: boolean }> = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const id = stringField(entry.id);
    if (!id) continue;
    const capabilities = isRecord(entry.capabilities) ? entry.capabilities : undefined;
    const type = stringField(capabilities?.type);
    if (type && type !== 'chat') continue;
    const policy = isRecord(entry.policy) ? entry.policy : undefined;
    if (stringField(policy?.state) === 'disabled') continue;
    const supports = isRecord(capabilities?.supports) ? capabilities.supports : undefined;
    models.push({
      id,
      name: stringField(entry.name) || id,
      vision: supports?.vision === true,
    });
  }
  return models;
}

export class CopilotBrain implements Brain {
  private readonly githubToken: string;
  private readonly modelName: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly maxTokens?: number;
  private readonly temperature?: number;
  private readonly streamEnabled: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly queue = new KeyedQueue();
  private readonly semaphore: Semaphore;
  private cachedToken: CopilotToken | null = null;
  private refreshing: Promise<CopilotToken> | null = null;

  constructor(options: {
    githubToken: string;
    model: string;
    baseUrl?: string;
    timeoutMs?: number;
    maxRetries?: number;
    maxTokens?: number;
    temperature?: number;
    streamEnabled?: boolean;
    maxConcurrent?: number;
    fetchImpl?: typeof fetch;
  }) {
    this.githubToken = options.githubToken;
    this.modelName = options.model;
    this.baseUrl = (options.baseUrl || COPILOT_API_BASE).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.maxTokens = options.maxTokens;
    this.temperature = options.temperature;
    this.streamEnabled = options.streamEnabled ?? true;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.semaphore = new Semaphore(options.maxConcurrent ?? 4);
  }

  async chat(request: ChatRequest): Promise<BrainReply> {
    return this.queue.run(request.sessionKey, () =>
      this.semaphore.run(() => this.execute(request, false, undefined)),
    );
  }

  async stream(request: ChatRequest, onToken: (token: string) => void): Promise<BrainReply> {
    // Con herramientas nativas se parsea una respuesta completa: los tool_calls
    // llegan troceados por SSE y es más fiable leerlos de una pieza.
    if (request.tools && request.tools.length > 0) {
      return this.queue.run(request.sessionKey, () =>
        this.semaphore.run(async () => {
          const reply = await this.execute(request, false, undefined);
          if (reply.text) onToken(reply.text);
          return reply;
        }),
      );
    }
    return this.queue.run(request.sessionKey, () =>
      this.semaphore.run(() =>
        this.streamEnabled
          ? this.execute(request, true, onToken)
          : this.execute(request, false, undefined),
      ),
    );
  }

  async health(): Promise<boolean> {
    if (!this.githubToken) return false;
    try {
      await this.copilotToken();
      return true;
    } catch {
      return false;
    }
  }

  private async execute(
    request: ChatRequest,
    stream: boolean,
    onToken: ((token: string) => void) | undefined,
  ): Promise<BrainReply> {
    if (!this.githubToken) {
      throw new BrainError(
        'Falta el token de GitHub Copilot. Conéctalo en el dashboard.',
        undefined,
        { retryable: false },
      );
    }
    const started = Date.now();
    const timeoutMs = Math.min(request.timeoutMs ?? this.timeoutMs, this.timeoutMs);
    const initiator = request.messages.some(
      (message) => message.role === 'assistant' || message.role === 'tool',
    )
      ? 'agent'
      : 'user';
    const vision = request.messages.some((message) =>
      (message.parts ?? []).some((part) => part.type === 'image'),
    );

    try {
      return await retry(
        async () => {
          const token = await this.copilotToken();
          const signal = request.signal
            ? AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)])
            : AbortSignal.timeout(timeoutMs);
          const response = await withTimeout(
            this.fetchImpl(this.endpoint(), {
              method: 'POST',
              headers: this.headers(token, initiator, vision),
              body: JSON.stringify(this.body(request, stream)),
              signal,
            }),
            timeoutMs + 1_000,
            'Copilot',
          );
          if (!response.ok) throw this.httpError(response.status);
          const reply = stream
            ? await this.parseStream(response, started, onToken, request.signal)
            : await this.parseJson(response, started);
          logger.debug(
            {
              ms: reply.latencyMs,
              sessionKey: request.sessionKey,
              streamed: reply.streamed,
              promptTokens: reply.usage.promptTokens,
              completionTokens: reply.usage.completionTokens,
            },
            'Respuesta de Copilot',
          );
          return reply;
        },
        {
          attempts: (request.maxRetries ?? this.maxRetries) + 1,
          baseMs: 500,
          maxMs: 4_000,
          shouldRetry: (error) => error instanceof BrainError && error.retryable,
          onRetry: (error, attempt) =>
            logger.info({ attempt, error: String(error) }, 'Reintentando Copilot'),
        },
      );
    } catch (error) {
      const normalized = this.normalizeError(error);
      // Igual que otros proveedores: si rechaza function calling, se degrada
      // a una petición sin herramientas para no romper el turno.
      if (
        (normalized.status === 400 || normalized.status === 422) &&
        request.tools &&
        request.tools.length > 0
      ) {
        return this.execute(
          { ...request, tools: undefined, toolChoice: undefined },
          stream,
          onToken,
        );
      }
      throw normalized;
    }
  }

  private async copilotToken(): Promise<string> {
    if (
      this.cachedToken &&
      this.cachedToken.expiresAtMs - TOKEN_REFRESH_MARGIN_MS > Date.now()
    ) {
      return this.cachedToken.token;
    }
    this.refreshing ??= exchangeCopilotToken(this.githubToken, {
      fetchImpl: this.fetchImpl,
    }).finally(() => {
      this.refreshing = null;
    });
    const fresh = await this.refreshing;
    this.cachedToken = fresh;
    return fresh.token;
  }

  private headers(
    token: string,
    initiator: 'user' | 'agent',
    vision: boolean,
  ): Record<string, string> {
    return {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'copilot-integration-id': INTEGRATION_ID,
      'editor-version': EDITOR_VERSION,
      'editor-plugin-version': EDITOR_PLUGIN_VERSION,
      'user-agent': USER_AGENT,
      'openai-intent': 'conversation-edits',
      'x-initiator': initiator,
      ...(vision ? { 'copilot-vision-request': 'true' } : {}),
    };
  }

  private body(request: ChatRequest, stream: boolean): Record<string, unknown> {
    const maxTokens = request.maxTokens ?? this.maxTokens;
    const temperature = request.temperature ?? this.temperature;
    return {
      model: this.modelName,
      messages: serializeMessages(request.messages),
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(request.tools && request.tools.length > 0
        ? { tools: request.tools, tool_choice: request.toolChoice ?? 'auto' }
        : {}),
    };
  }

  private async parseJson(response: Response, started: number): Promise<BrainReply> {
    const data = (await readJson(response)) as CopilotResponse | null;
    const message = data?.choices?.[0]?.message;
    const text = extractContent(message?.content);
    const toolCalls = extractToolCalls(message?.tool_calls);
    if (!text && toolCalls.length === 0) {
      throw new BrainError('Copilot devolvio una respuesta vacia', 200, { retryable: false });
    }
    return {
      text,
      toolCalls,
      usage: usageOf(data?.usage),
      latencyMs: Date.now() - started,
      model: typeof data?.model === 'string' ? data.model : this.modelName,
      streamed: false,
    };
  }

  private async parseStream(
    response: Response,
    started: number,
    onToken: ((token: string) => void) | undefined,
    signal?: AbortSignal,
  ): Promise<BrainReply> {
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream') || !response.body) {
      const data = (await readJson(response)) as CopilotResponse | null;
      const text = extractContent(data?.choices?.[0]?.message?.content);
      if (!text) throw new BrainError('Copilot devolvio una respuesta vacia');
      onToken?.(text);
      return {
        text,
        usage: usageOf(data?.usage),
        latencyMs: Date.now() - started,
        model: typeof data?.model === 'string' ? data.model : this.modelName,
        streamed: false,
      };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let usage = emptyUsage();
    let model = this.modelName;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '');
          buffer = buffer.slice(newline + 1);
          const parsed = parseSseLine(line);
          if (parsed && parsed !== 'done') {
            if (typeof parsed.model === 'string') model = parsed.model;
            if (parsed.usage) usage = parsed.usage;
            const delta = extractContent(parsed.delta);
            if (delta) {
              text += delta;
              onToken?.(delta);
            }
          }
          newline = buffer.indexOf('\n');
        }
      }
      if (buffer.trim()) {
        const parsed = parseSseLine(buffer.trim());
        if (parsed && parsed !== 'done') {
          if (typeof parsed.model === 'string') model = parsed.model;
          if (parsed.usage) usage = parsed.usage;
          const delta = extractContent(parsed.delta);
          if (delta) {
            text += delta;
            onToken?.(delta);
          }
        }
      }
    } catch {
      if (signal?.aborted) throw new AbortError('copilot');
      if (text.trim()) {
        return {
          text: text.trim(),
          usage,
          latencyMs: Date.now() - started,
          model,
          streamed: true,
        };
      }
      throw new BrainError('Stream de Copilot interrumpido sin contenido', undefined, {
        retryable: false,
      });
    }
    if (!text.trim()) throw new BrainError('Copilot devolvio un stream vacio');
    return {
      text: text.trim(),
      usage,
      latencyMs: Date.now() - started,
      model,
      streamed: true,
    };
  }

  private httpError(status: number): BrainError {
    return new BrainError(`Copilot HTTP ${status}`, status, {
      retryable: status === 429 || status >= 500,
    });
  }

  private normalizeError(error: unknown): BrainError {
    if (error instanceof BrainError) return error;
    if (error instanceof Error) {
      return new BrainError(error.message, undefined, { retryable: false });
    }
    return new BrainError('Fallo desconocido de Copilot', undefined, { retryable: false });
  }

  private endpoint(): string {
    return `${this.baseUrl}/chat/completions`;
  }
}

interface ParsedStreamEvent {
  model?: string;
  delta: unknown;
  usage?: ChatUsage;
}

function parseSseLine(line: string): ParsedStreamEvent | 'done' | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(':') || trimmed.startsWith('event:')) return null;
  if (!trimmed.startsWith('data:')) return null;
  const raw = trimmed.slice(5).trim();
  if (raw === '[DONE]') return 'done';
  try {
    const parsed = JSON.parse(raw) as CopilotResponse;
    return {
      model: typeof parsed.model === 'string' ? parsed.model : undefined,
      delta: parsed.choices?.[0]?.delta?.content,
      usage: parsed.usage ? usageOf(parsed.usage) : undefined,
    };
  } catch {
    return null;
  }
}

function extractContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (isRecord(part)) {
          const candidate = part.text ?? part.content;
          return typeof candidate === 'string' ? candidate : '';
        }
        return '';
      })
      .join('');
  }
  if (isRecord(content) && typeof content.text === 'string') return content.text;
  return '';
}

function usageOf(usage: CopilotResponse['usage']): ChatUsage {
  const promptTokens = usage?.prompt_tokens ?? usage?.input_tokens ?? 0;
  const completionTokens = usage?.completion_tokens ?? usage?.output_tokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage?.total_tokens ?? promptTokens + completionTokens,
  };
}

function emptyUsage(): ChatUsage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Credenciales de Copilot para peticiones que no son de chat (por ejemplo la
 * generación de imágenes): canjea el token OAuth por el token corto, lo cachea
 * y devuelve las cabeceras que la API espera. Nunca expone el token OAuth.
 */
export class CopilotAuth {
  private cached: CopilotToken | null = null;
  private refreshing: Promise<CopilotToken> | null = null;

  constructor(
    private readonly githubToken: string,
    private readonly options: CopilotNetOptions = {},
  ) {}

  /** Cabeceras y host de la API de esta cuenta para una petición de imagen. */
  async request(): Promise<{ headers: Record<string, string>; baseUrl: string }> {
    const headers = await this.headers();
    return {
      headers: {
        ...headers,
        'openai-intent': 'conversation-agent',
        'x-interaction-id': randomUUID(),
      },
      baseUrl: this.cached?.apiBase ?? COPILOT_API_BASE,
    };
  }

  async headers(): Promise<Record<string, string>> {
    if (!this.githubToken) throw new Error('Falta conectar GitHub Copilot');
    if (!this.cached || this.cached.expiresAtMs - TOKEN_REFRESH_MARGIN_MS <= Date.now()) {
      this.refreshing ??= exchangeCopilotToken(this.githubToken, {
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
      }).finally(() => {
        this.refreshing = null;
      });
      this.cached = await this.refreshing;
    }
    return {
      authorization: `Bearer ${this.cached.token}`,
      'copilot-integration-id': INTEGRATION_ID,
      'editor-version': EDITOR_VERSION,
      'editor-plugin-version': EDITOR_PLUGIN_VERSION,
      'user-agent': USER_AGENT,
      'x-initiator': 'agent',
    };
  }
}
