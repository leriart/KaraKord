export type ChatRole = 'system' | 'user' | 'assistant';

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string };

export interface ChatMessage {
  role: ChatRole;
  content: string;
  /**
   * Contenido multimodal opcional (imagenes). `content` sigue siendo el texto
   * principal y obligatorio; los proveedores que no soportan imagenes pueden
   * ignorar `parts`.
   */
  parts?: ChatContentPart[];
}

export interface ChatUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatRequest {
  /** Clave de sesion estable: un canal de Discord = una sesion de OpenClaw. */
  sessionKey: string;
  messages: ChatMessage[];
  /** Metadatos opcionales para trazabilidad. */
  meta?: Record<string, string>;
  maxTokens?: number;
  temperature?: number;
  /** Tiempo máximo específico para esta petición (nunca supera el global). */
  timeoutMs?: number;
  /** Reintentos específicos para esta petición. */
  maxRetries?: number;
  /** Cancela la petición si el usuario vuelve a escribir. */
  signal?: AbortSignal;
}

export interface BrainReply {
  text: string;
  usage: ChatUsage;
  latencyMs: number;
  model: string;
  streamed: boolean;
}

export interface Brain {
  chat(request: ChatRequest): Promise<BrainReply>;
  stream(request: ChatRequest, onToken: (token: string) => void): Promise<BrainReply>;
  health(): Promise<boolean>;
}

export class BrainError extends Error {
  readonly status?: number;
  readonly retryable: boolean;
  readonly partial?: string;

  constructor(message: string, status?: number, options: { retryable?: boolean; partial?: string } = {}) {
    super(message);
    this.name = 'BrainError';
    this.status = status;
    this.retryable = options.retryable ?? false;
    this.partial = options.partial;
  }
}
