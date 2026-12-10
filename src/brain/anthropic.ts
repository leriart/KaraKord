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

export interface AnthropicBrainOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  maxConcurrent?: number;
  fetchImpl?: typeof fetch;
  streamEnabled?: boolean;
  maxTokens?: number;
  temperature?: number;
}

interface AnthropicContent {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
}

interface AnthropicResponse {
  content?: AnthropicContent[];
  usage?: { input_tokens?: number; output_tokens?: number };
  model?: string;
}

/** Cliente nativo de Anthropic Messages API (streaming y no streaming). */
export class AnthropicBrain implements Brain {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly modelName: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly streamEnabled: boolean;
  private readonly maxTokens: number;
  private readonly temperature: number;
  private readonly queue = new KeyedQueue();
  private readonly semaphore: Semaphore;

  constructor(options: AnthropicBrainOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.modelName = options.model;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseMs = options.retryBaseMs ?? 400;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.streamEnabled = options.streamEnabled ?? true;
    this.maxTokens = options.maxTokens ?? 1_024;
    this.temperature = options.temperature ?? 0.7;
    this.semaphore = new Semaphore(options.maxConcurrent ?? 4);
  }

  async chat(request: ChatRequest): Promise<BrainReply> {
    return this.queue.run(request.sessionKey, () =>
      this.semaphore.run(() => this.execute(request, false)),
    );
  }

  async stream(request: ChatRequest, onToken: (token: string) => void): Promise<BrainReply> {
    // Los bloques tool_use se parsean completos: con herramientas no se usa SSE.
    if (request.tools && request.tools.length > 0) {
      return this.queue.run(request.sessionKey, () =>
        this.semaphore.run(async () => {
          const reply = await this.execute(request, false);
          if (reply.text) onToken(reply.text);
          return reply;
        }),
      );
    }
    return this.queue.run(request.sessionKey, () =>
      this.semaphore.run(() => this.execute(request, this.streamEnabled, onToken)),
    );
  }

  async health(): Promise<boolean> {
    if (!this.apiKey) return false;
    try {
      const response = await this.fetchImpl(this.baseUrl + this.versionPath('/models'), {
        method: 'GET',
        headers: this.headers(),
        signal: AbortSignal.timeout(3_000),
      });
      if (response.status === 401 || response.status === 403) return false;
      return response.status < 500;
    } catch {
      return false;
    }
  }

  private async execute(
    request: ChatRequest,
    stream: boolean,
    onToken?: (token: string) => void,
  ): Promise<BrainReply> {
    if (!this.apiKey) {
      throw new BrainError('Falta la API key de Anthropic. Configúrala en el dashboard.', undefined, {
        retryable: false,
      });
    }
    const started = Date.now();
    const timeoutMs = Math.min(request.timeoutMs ?? this.timeoutMs, this.timeoutMs);
    const api = splitMessages(request);
    const body = {
      model: this.modelName,
      max_tokens: request.maxTokens ?? this.maxTokens,
      temperature: request.temperature ?? this.temperature,
      ...(api.system ? { system: api.system } : {}),
      messages: api.messages,
      ...(request.tools && request.tools.length > 0
        ? {
            tools: request.tools.map((tool) => ({
              name: tool.function.name,
              description: tool.function.description,
              input_schema: tool.function.parameters,
            })),
          }
        : {}),
      stream,
    };

    return retry(
      async () => {
        // La señal del llamador cancela el turno cuando el autor vuelve a
        // escribir; no debe quedar tapada por el timeout propio.
        const signal = request.signal
          ? AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs);
        const response = await withTimeout(
          this.fetchImpl(this.baseUrl + this.versionPath('/messages'), {
            method: 'POST',
            headers: this.headers(),
            body: JSON.stringify(body),
            signal,
          }),
          timeoutMs + 1_000,
          'anthropic',
          request.signal ? { signal: request.signal } : {},
        );
        if (request.signal?.aborted) throw new AbortError('anthropic');
        if (!response.ok) {
          const detail = truncate(await response.text().catch(() => ''), 500);
          const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
          throw new BrainError(`Anthropic ${response.status}: ${detail}`, response.status, { retryable });
        }
        if (stream) return this.parseStream(response, started, onToken, request.signal);
        const data = (await response.json()) as AnthropicResponse;
        const text = extractText(data.content);
        const toolCalls = extractToolCalls(data.content);
        if (!text && toolCalls.length === 0) {
          throw new BrainError('Anthropic devolvio una respuesta vacia');
        }
        return {
          text,
          toolCalls,
          usage: usageOf(data.usage),
          latencyMs: Date.now() - started,
          model: data.model ?? this.modelName,
          streamed: false,
        };
      },
      {
        attempts: (request.maxRetries ?? this.maxRetries) + 1,
        baseMs: this.retryBaseMs,
        shouldRetry: (error) => error instanceof BrainError && error.retryable,
        onRetry: (error, attempt, delayMs) =>
          logger.info({ attempt, delayMs, error: String(error) }, 'Reintentando Anthropic'),
      },
    ).catch((error: unknown) => {
      if (error instanceof BrainError) {
        if (
          (error.status === 400 || error.status === 422) &&
          request.tools &&
          request.tools.length > 0
        ) {
          logger.warn(
            { status: error.status, error: error.message },
            'Anthropic rechazó herramientas nativas; se reintenta sin ellas',
          );
          return this.execute(
            { ...request, tools: undefined, toolChoice: undefined },
            stream,
            onToken,
          );
        }
        throw error;
      }
      if (error instanceof Error) {
        const retryable = error.name === 'TimeoutError' || error.name === 'TypeError';
        throw new BrainError(error.message, undefined, { retryable });
      }
      throw new BrainError(String(error));
    });
  }

  private async parseStream(
    response: Response,
    started: number,
    onToken?: (token: string) => void,
    signal?: AbortSignal,
  ): Promise<BrainReply> {
    if (!response.body) throw new BrainError('Anthropic no devolvio body de streaming');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let model = this.modelName;
    let usage: ChatUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf('\n');
        while (newline >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '');
          buffer = buffer.slice(newline + 1);
          if (line.startsWith('data:')) {
            const raw = line.slice(5).trim();
            if (raw && raw !== '[DONE]') {
              const event = safeJson(raw);
              if (event) {
                if (typeof event.model === 'string') model = event.model;
                if (event.type === 'message_start' && isRecord(event.message)) {
                  const message = event.message as AnthropicResponse;
                  if (message.usage) usage = usageOf(message.usage);
                }
                if (event.type === 'content_block_delta' && isRecord(event.delta)) {
                  const delta = event.delta.text;
                  if (typeof delta === 'string') {
                    text += delta;
                    onToken?.(delta);
                  }
                }
                if (event.type === 'message_delta' && isRecord(event.usage)) {
                  const output = event.usage.output_tokens;
                  if (typeof output === 'number') usage = { ...usage, completionTokens: output, totalTokens: usage.promptTokens + output };
                }
              }
            }
          }
          newline = buffer.indexOf('\n');
        }
      }
    } catch (error) {
      // Un abort del llamador no es una respuesta parcial: el turno se canceló
      // y el texto a medias no debe enviarse.
      if (signal?.aborted) throw new AbortError('anthropic');
      if (text.trim()) {
        logger.warn({ err: error }, 'Stream de Anthropic interrumpido con texto parcial');
        return { text: text.trim(), usage, latencyMs: Date.now() - started, model, streamed: true };
      }
      throw new BrainError('Stream de Anthropic interrumpido', undefined, { retryable: true });
    }
    if (!text.trim()) throw new BrainError('Anthropic devolvio un stream vacio');
    return { text: text.trim(), usage, latencyMs: Date.now() - started, model, streamed: true };
  }

  private headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      ...(this.apiKey ? { 'x-api-key': this.apiKey } : {}),
    };
  }

  private versionPath(path: string): string {
    return this.baseUrl.endsWith('/v1') ? path : `/v1${path}`;
  }
}

export type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

export type AnthropicMessageContent = string | AnthropicBlock[];

const ANTHROPIC_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const ANTHROPIC_MAX_IMAGES = 4;

/**
 * Convierte `parts` a bloques nativos de Anthropic. Sin imagenes validas el
 * contenido sigue siendo el mismo string de siempre.
 */
export function toAnthropicContent(message: ChatMessage): AnthropicMessageContent {
  const images = (message.parts ?? []).filter(
    (part): part is Extract<ChatContentPart, { type: 'image' }> =>
      part.type === 'image' && ANTHROPIC_IMAGE_MIME.has(part.mimeType),
  );
  if (images.length === 0) return message.content;
  const blocks: AnthropicBlock[] = [];
  if (message.content.trim()) blocks.push({ type: 'text', text: message.content });
  for (const image of images.slice(0, ANTHROPIC_MAX_IMAGES)) {
    blocks.push({
      type: 'image',
      source: { type: 'base64', media_type: image.mimeType, data: image.data },
    });
  }
  return blocks.length > 0 ? blocks : message.content;
}

function toBlocks(content: AnthropicMessageContent): AnthropicBlock[] {
  return typeof content === 'string'
    ? content.trim()
      ? [{ type: 'text', text: content }]
      : []
    : content;
}

/**
 * Convierte los mensajes internos al contrato de Messages. Los resultados de
 * herramientas van como bloques `tool_result` dentro de un turno de usuario y
 * los turnos consecutivos del mismo rol se fusionan, como exige Anthropic.
 */
export function splitMessages(request: ChatRequest): {
  system: string;
  messages: Array<{ role: 'user' | 'assistant'; content: AnthropicMessageContent }>;
} {
  const system: string[] = [];
  const messages: Array<{ role: 'user' | 'assistant'; content: AnthropicMessageContent }> = [];
  const push = (role: 'user' | 'assistant', content: AnthropicMessageContent): void => {
    if (typeof content === 'string' && !content.trim()) return;
    if (Array.isArray(content) && content.length === 0) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) {
      last.content = [...toBlocks(last.content), ...toBlocks(content)];
      return;
    }
    messages.push({ role, content });
  };

  for (const message of request.messages) {
    if (message.role === 'system') {
      system.push(message.content);
      continue;
    }
    if (message.role === 'tool') {
      push('user', [
        {
          type: 'tool_result',
          tool_use_id: message.toolCallId ?? '',
          content: message.content,
        },
      ]);
      continue;
    }
    if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
      const blocks: AnthropicBlock[] = [];
      if (message.content.trim()) blocks.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls) {
        blocks.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: parseToolInput(call.arguments),
        });
      }
      push('assistant', blocks);
      continue;
    }
    push(message.role, toAnthropicContent(message));
  }
  return { system: system.join('\n\n'), messages };
}

function parseToolInput(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function extractText(content: AnthropicContent[] | undefined): string {
  return (content ?? [])
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text ?? '')
    .join('')
    .trim();
}

function extractToolCalls(content: AnthropicContent[] | undefined): ChatToolCall[] {
  return (content ?? [])
    .filter(
      (part) =>
        part.type === 'tool_use' &&
        typeof part.id === 'string' &&
        typeof part.name === 'string',
    )
    .map((part) => ({
      id: part.id as string,
      name: part.name as string,
      arguments: JSON.stringify(part.input ?? {}),
    }));
}

function usageOf(usage: { input_tokens?: number; output_tokens?: number } | undefined): ChatUsage {
  const promptTokens = usage?.input_tokens ?? 0;
  const completionTokens = usage?.output_tokens ?? 0;
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
}

function safeJson(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export type { ChatMessage };
