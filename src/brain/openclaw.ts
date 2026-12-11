import { logger } from '../logger.js';
import { AbortError, KeyedQueue, Semaphore, retry, withTimeout } from '../util/async.js';
import { truncate } from '../util/text.js';
import {
  BrainError,
  type Brain,
  type BrainReply,
  type ChatContentPart,
  type ChatMessage,
  type ChatRequest,
  type ChatToolCall,
  type ChatUsage,
} from './types.js';

export interface OpenClawBrainOptions {
  baseUrl: string;
  token?: string;
  agentId: string;
  model?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  temperature?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  stop?: string[];
  seed?: number;
  maxTokens?: number;
  /**
   * Esfuerzo de razonamiento para modelos que lo admiten (Kimi k3.x, MiniMax).
   * Se envía como `reasoning_effort`; si no se indica, no se manda el campo.
   */
  reasoningEffort?: 'none' | 'low' | 'high' | 'max';
  maxConcurrent?: number;
  fetchImpl?: typeof fetch;
  streamEnabled?: boolean;
  /** Cabeceras propias del gateway OpenClaw. Se apagan para APIs genericas. */
  openclawHeaders?: boolean;
  sessionHeader?: string | false;
  extraHeaders?: Record<string, string>;
  requireToken?: boolean;
  endpointPath?: string;
  healthPath?: string;
  providerName?: string;
}

interface OpenAiContentPart {
  type?: string;
  text?: string;
}

/** Limites defensivos para contenido multimodal. */
export const MAX_IMAGE_PARTS_PER_MESSAGE = 4;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const SUPPORTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export type OpenAiMessageContent = string | Array<Record<string, unknown>>;

export interface SerializedChatMessage {
  role: string;
  content: OpenAiMessageContent | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

/**
 * Convierte mensajes internos al formato de /v1/chat/completions.
 * Sin `parts` y sin tool calls devuelve exactamente el mismo `content` string
 * de siempre.
 */
export function serializeMessages(messages: ChatMessage[]): SerializedChatMessage[] {
  return messages.map((message) => {
    if (message.role === 'tool') {
      return {
        role: 'tool',
        content: message.content,
        ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
        ...(message.name ? { name: message.name } : {}),
      };
    }
    const content = serializeMessageContent(message);
    if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: message.content.trim() ? content : null,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function' as const,
          function: { name: call.name, arguments: call.arguments },
        })),
      };
    }
    return { role: message.role, content };
  });
}

export function serializeMessageContent(message: ChatMessage): OpenAiMessageContent {
  const parts = message.parts ?? [];
  if (parts.length === 0) return message.content;
  const extraText = parts
    .filter((part): part is Extract<ChatContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
  const images = parts
    .filter((part): part is Extract<ChatContentPart, { type: 'image' }> => part.type === 'image')
    .filter((part) => SUPPORTED_IMAGE_MIME.has(part.mimeType) && imageBytes(part.data) <= MAX_IMAGE_BYTES)
    .slice(0, MAX_IMAGE_PARTS_PER_MESSAGE);
  if (images.length === 0) {
    return extraText ? joinText(message.content, extraText) : message.content;
  }
  const text = extraText ? joinText(message.content, extraText) : message.content;
  const content: Array<Record<string, unknown>> = [{ type: 'text', text }];
  for (const image of images) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${image.mimeType};base64,${image.data}` },
    });
  }
  return content;
}

function joinText(content: string, extra: string): string {
  return content ? `${content}\n${extra}` : extra;
}

/** Tamano aproximado en bytes de un base64 (sin decodificar). */
export function imageBytes(base64: string): number {
  const clean = base64.replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}

interface OpenAiChoice {
  message?: {
    content?: unknown;
    tool_calls?: unknown;
  };
  delta?: {
    content?: unknown;
    tool_calls?: unknown;
  };
  finish_reason?: string | null;
}

interface OpenAiResponse {
  choices?: OpenAiChoice[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
  };
  model?: string;
}

/**
 * Cliente OpenAI-compatible para gateways de agentes y APIs de chat.
 *
 * POST /v1/chat/completions, con SSE opcional, reintentos con backoff y una
 * cola por sessionKey para no solapar turnos de la misma conversacion.
 */
export class OpenClawBrain implements Brain {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly agentId: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly streamEnabled: boolean;
  private readonly modelName: string;
  private readonly openclawHeaders: boolean;
  private readonly sessionHeader: string | false;
  private readonly extraHeaders: Record<string, string>;
  private readonly requireToken: boolean;
  private readonly endpointPath?: string;
  private readonly healthPath: string;
  private readonly providerName: string;
  private readonly temperature?: number;
  private readonly reasoningEffort?: 'none' | 'low' | 'high' | 'max';
  private readonly topP?: number;
  private readonly frequencyPenalty?: number;
  private readonly presencePenalty?: number;
  private readonly stop?: string[];
  private readonly seed?: number;
  private readonly maxTokens?: number;
  private readonly queue = new KeyedQueue();
  private readonly semaphore: Semaphore;

  constructor(options: OpenClawBrainOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.agentId = options.agentId;
    this.modelName = options.model ?? `openclaw/${options.agentId}`;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseMs = options.retryBaseMs ?? 400;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.streamEnabled = options.streamEnabled ?? true;
    this.openclawHeaders = options.openclawHeaders ?? true;
    this.sessionHeader = options.sessionHeader ?? 'x-openclaw-session-key';
    this.extraHeaders = options.extraHeaders ?? {};
    this.requireToken = options.requireToken ?? true;
    this.endpointPath = options.endpointPath;
    this.healthPath = options.healthPath ?? '/health';
    this.providerName = options.providerName ?? 'openclaw';
    this.temperature = options.temperature;
    this.reasoningEffort = options.reasoningEffort;
    this.topP = options.topP;
    this.frequencyPenalty = options.frequencyPenalty;
    this.presencePenalty = options.presencePenalty;
    this.stop = options.stop;
    this.seed = options.seed;
    this.maxTokens = options.maxTokens;
    this.semaphore = new Semaphore(options.maxConcurrent ?? 4);
  }

  async chat(request: ChatRequest): Promise<BrainReply> {
    return this.queue.run(request.sessionKey, () =>
      this.semaphore.run(() => this.execute(request, false, undefined)),
    );
  }

  async stream(request: ChatRequest, onToken: (token: string) => void): Promise<BrainReply> {
    // Con herramientas nativas se usa la respuesta completa: los tool_calls
    // llegan por deltas y es más fiable parsearlos de una sola pieza.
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
    // Los proveedores OpenAI-compatibles no exponen /health; el chequeo real
    // se hace con las peticiones de chat. Evita falsos "gateway caído".
    if (this.providerName !== 'openclaw') return true;
    try {
      const response = await this.fetchImpl(this.baseUrl + this.healthPath, {
        method: 'GET',
        headers: this.headers('health'),
        signal: AbortSignal.timeout(3_000),
      });
      if (this.requireToken && (response.status === 401 || response.status === 403)) return false;
      return response.status < 500;
    } catch {
      return false;
    }
  }

  private async execute(
    request: ChatRequest,
    stream: boolean,
    onToken: ((token: string) => void) | undefined,
  ): Promise<BrainReply> {
    this.assertToken();
    const started = Date.now();
    let attempt = 0;

    return retry(
      async () => {
        attempt += 1;
        try {
          const result = stream
            ? await this.requestStreaming(request, started, onToken)
            : await this.requestJson(request, started);
          logger.debug(
            {
              ms: result.latencyMs,
              sessionKey: request.sessionKey,
              streamed: result.streamed,
              promptTokens: result.usage.promptTokens,
              completionTokens: result.usage.completionTokens,
            },
            'Respuesta del modelo',
          );
          return result;
        } catch (error) {
          // Un abort del llamador cancela el turno: no es un fallo del
          // proveedor ni se reintenta.
          if (request.signal?.aborted) throw new AbortError('gateway');
          const normalized = this.normalizeError(error);
          logger.warn(
            {
              attempt,
              status: normalized.status,
              retryable: normalized.retryable,
              sessionKey: request.sessionKey,
              error: normalized.message,
            },
            'Fallo del gateway',
          );
          throw normalized;
        }
      },
      {
        attempts: (request.maxRetries ?? this.maxRetries) + 1,
        baseMs: this.retryBaseMs,
        maxMs: Math.max(this.retryBaseMs, 4_000),
        shouldRetry: (error) => error instanceof BrainError && error.retryable,
        onRetry: (error, nextAttempt, delayMs) => {
          logger.info(
            { attempt: nextAttempt, delayMs: Math.round(delayMs), error: String(error) },
            'Reintentando gateway',
          );
        },
      },
    ).catch((error: unknown) => {
      const normalized = this.normalizeError(error);
      // Algunos endpoints compatibles no implementan function calling. Se
      // degrada a una petición sin herramientas para no romper la respuesta.
      if (
        (normalized.status === 400 || normalized.status === 422) &&
        request.tools &&
        request.tools.length > 0
      ) {
        logger.warn(
          { status: normalized.status, error: normalized.message },
          'El proveedor rechazó herramientas nativas; se reintenta sin ellas',
        );
        return this.execute(
          { ...request, tools: undefined, toolChoice: undefined },
          stream,
          onToken,
        );
      }
      throw normalized;
    });
  }

  private async requestJson(request: ChatRequest, started: number): Promise<BrainReply> {
    const response = await this.fetchWithTimeout(request, false);
    if (!response.ok) throw await this.httpError(response);
    const data = (await response.json()) as OpenAiResponse;
    const message = data.choices?.[0]?.message;
    const text = extractContent(message?.content);
    const toolCalls = extractToolCalls(message?.tool_calls);
    if (!text && toolCalls.length === 0) {
      // El modelo razonó y agotó el presupuesto antes de escribir nada. En vez
      // de devolver silencio, se repite una vez con el doble de margen.
      const finish = data.choices?.[0]?.finish_reason;
      const budget = request.maxTokens ?? this.maxTokens;
      if (finish === 'length' && budget && budget < 4_000) {
        return this.requestJson(
          { ...request, maxTokens: Math.min(Math.round(budget * 2), 4_000) },
          started,
        );
      }
      throw new BrainError('El gateway devolvio una respuesta sin contenido', 200, { retryable: false });
    }
    return {
      text,
      toolCalls,
      usage: extractUsage(data.usage),
      latencyMs: Date.now() - started,
      model: data.model ?? this.model,
      streamed: false,
    };
  }

  private async requestStreaming(
    request: ChatRequest,
    started: number,
    onToken: ((token: string) => void) | undefined,
  ): Promise<BrainReply> {
    const response = await this.fetchWithTimeout(request, true);
    if (!response.ok) throw await this.httpError(response);
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream') || !response.body) {
      // Algunos gateways ignoran stream=true. Se acepta JSON completo.
      const data = (await response.json()) as OpenAiResponse;
      const text = extractContent(data.choices?.[0]?.message?.content);
      if (!text) throw new BrainError('El gateway devolvio una respuesta sin contenido');
      onToken?.(text);
      return {
        text,
        usage: extractUsage(data.usage),
        latencyMs: Date.now() - started,
        model: data.model ?? this.model,
        streamed: false,
      };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let usage: ChatUsage = emptyUsage();
    let model = this.model;
    let sawDone = false;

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
          if (parsed === 'done') {
            sawDone = true;
          } else if (parsed) {
            model = parsed.model ?? model;
            if (parsed.usage) usage = parsed.usage;
            const delta = extractContent(parsed.delta);
            if (delta) {
              text += delta;
              onToken?.(delta);
            }
            if (parsed.finish) sawDone = true;
          }
          newline = buffer.indexOf('\n');
        }
      }
      if (buffer.trim()) {
        const parsed = parseSseLine(buffer.trim());
        if (parsed && parsed !== 'done') {
          const delta = extractContent(parsed.delta);
          if (delta) {
            text += delta;
            onToken?.(delta);
          }
        }
      }
    } catch (error) {
      if (request.signal?.aborted) throw new AbortError('gateway');
      if (text.trim().length > 0) {
        logger.warn({ err: error, sessionKey: request.sessionKey }, 'Stream interrumpido con contenido parcial');
        return {
          text: text.trim(),
          usage,
          latencyMs: Date.now() - started,
          model,
          streamed: true,
        };
      }
      throw new BrainError('Stream interrumpido sin contenido', undefined, {
        retryable: true,
      });
    }

    if (!text.trim()) {
      logger.warn({ sessionKey: request.sessionKey, sawDone }, 'Stream vacio; se intenta sin streaming');
      return this.requestJson(request, started);
    }
    return {
      text: text.trim(),
      usage,
      latencyMs: Date.now() - started,
      model,
      streamed: true,
    };
  }

  private async fetchWithTimeout(request: ChatRequest, stream: boolean): Promise<Response> {
    const timeoutMs = Math.min(request.timeoutMs ?? this.timeoutMs, this.timeoutMs);
    return withTimeout(
      this.fetchImpl(this.endpoint(), {
        method: 'POST',
        headers: this.headers('discord', request.sessionKey),
        body: JSON.stringify({
          model: this.modelName,
          messages: serializeMessages(request.messages),
          stream,
          ...(stream ? { stream_options: { include_usage: true } } : {}),
          ...((request.maxTokens ?? this.maxTokens)
            ? { max_tokens: request.maxTokens ?? this.maxTokens }
            : {}),
          ...((request.temperature ?? this.temperature) !== undefined
            ? { temperature: request.temperature ?? this.temperature }
            : {}),
          ...(this.reasoningEffort ? { reasoning_effort: this.reasoningEffort } : {}),
          ...(this.topP !== undefined ? { top_p: this.topP } : {}),
          ...(this.frequencyPenalty !== undefined
            ? { frequency_penalty: this.frequencyPenalty }
            : {}),
          ...(this.presencePenalty !== undefined
            ? { presence_penalty: this.presencePenalty }
            : {}),
          ...(this.stop && this.stop.length > 0 ? { stop: this.stop } : {}),
          ...(this.seed !== undefined ? { seed: this.seed } : {}),
          ...(request.tools && request.tools.length > 0
            ? {
                tools: request.tools,
                tool_choice: request.toolChoice ?? 'auto',
              }
            : {}),
        }),
        signal: request.signal
          ? AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
      }),
      timeoutMs + 1_000,
      'gateway',
    );
  }

  private async httpError(response: Response): Promise<BrainError> {
    const detail = truncate(await response.text().catch(() => ''), 500);
    // Una cuota de cuenta agotada no se arregla reintentando: el proveedor no
    // cobra ni responde hasta que se reinicia la ventana (Kimi Code: 5 horas).
    // Reintentar aquí solo añade 20 s de espera antes del respaldo.
    const quotaExhausted =
      response.status === 429 &&
      /exceeded_current_quota|usage limit|quota/i.test(detail);
    const retryable =
      !quotaExhausted &&
      (response.status === 408 ||
        response.status === 425 ||
        response.status === 429 ||
        response.status >= 500);
    if (!quotaExhausted) {
      const retryAfter = Number(response.headers.get('retry-after') ?? '0');
      if (retryAfter > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter * 1_000, 5_000)));
      }
    }
    return new BrainError(`Gateway ${response.status}: ${detail}`, response.status, { retryable });
  }

  private normalizeError(error: unknown): BrainError {
    if (error instanceof BrainError) return error;
    if (error instanceof Error) {
      const retryable =
        error.name === 'TimeoutError' ||
        error.name === 'TypeError' ||
        /fetch failed|ECONNREFUSED|ENOTFOUND|socket/i.test(error.message);
      return new BrainError(error.message, undefined, { retryable });
    }
    return new BrainError(String(error), undefined, { retryable: false });
  }

  private headers(channel: string, sessionKey?: string): Record<string, string> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      ...(this.openclawHeaders
        ? {
            'x-openclaw-agent-id': this.agentId,
            'x-openclaw-message-channel': channel,
          }
        : {}),
      ...(sessionKey && this.sessionHeader ? { [this.sessionHeader]: sessionKey } : {}),
      ...this.extraHeaders,
    };
    return headers;
  }

  private assertToken(): void {
    if (this.requireToken && !this.token) {
      throw new BrainError(
        'Falta la API key del proveedor de IA. Configúrala en el dashboard o en .env.',
        undefined,
        { retryable: false },
      );
    }
  }

  private endpoint(): string {
    if (this.endpointPath) return this.baseUrl + this.endpointPath;
    return this.baseUrl.endsWith('/v1')
      ? `${this.baseUrl}/chat/completions`
      : `${this.baseUrl}/v1/chat/completions`;
  }

  private get model(): string {
    return this.modelName;
  }
}

interface ParsedStreamEvent {
  model?: string;
  delta: unknown;
  usage?: ChatUsage;
  finish?: boolean;
}

function parseSseLine(line: string): ParsedStreamEvent | 'done' | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(':') || trimmed.startsWith('event:')) return null;
  if (!trimmed.startsWith('data:')) return null;
  const data = trimmed.slice(5).trim();
  if (data === '[DONE]') return 'done';
  try {
    const parsed = JSON.parse(data) as OpenAiResponse;
    return {
      model: parsed.model,
      delta: parsed.choices?.[0]?.delta?.content,
      usage: parsed.usage ? extractUsage(parsed.usage) : undefined,
      finish: Boolean(parsed.choices?.[0]?.finish_reason),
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

function extractUsage(usage: OpenAiResponse['usage']): ChatUsage {
  const promptTokens = usage?.prompt_tokens ?? usage?.input_tokens ?? 0;
  const completionTokens = usage?.completion_tokens ?? usage?.output_tokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage?.total_tokens ?? promptTokens + completionTokens,
  };
}

/** Normaliza los tool_calls de OpenAI (incluidas variantes con function anidada). */
export function extractToolCalls(raw: unknown): ChatToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ChatToolCall[] = [];
  raw.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const fn = isRecord(entry.function) ? entry.function : null;
    const name = typeof fn?.name === 'string' ? fn.name : typeof entry.name === 'string' ? entry.name : '';
    if (!name) return;
    const rawArgs = fn?.arguments ?? entry.arguments;
    let args = '{}';
    if (typeof rawArgs === 'string' && rawArgs.trim()) args = rawArgs;
    else if (rawArgs !== undefined) {
      try {
        args = JSON.stringify(rawArgs);
      } catch {
        args = '{}';
      }
    }
    calls.push({
      id:
        typeof entry.id === 'string' && entry.id
          ? entry.id
          : `call_${index + 1}_${name.slice(0, 20)}`,
      name,
      arguments: args,
    });
  });
  return calls;
}

function emptyUsage(): ChatUsage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
