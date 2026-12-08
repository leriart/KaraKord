export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string };

/** Llamada a herramienta devuelta por el modelo. */
export interface ChatToolCall {
  id: string;
  name: string;
  /** Argumentos en JSON tal como los devuelve el proveedor. */
  arguments: string;
}

export interface ChatToolFunction {
  name: string;
  description: string;
  /** JSON Schema de los argumentos. */
  parameters: Record<string, unknown>;
}

/** Herramienta nativa en formato OpenAI-compatible. */
export interface ChatTool {
  type: 'function';
  function: ChatToolFunction;
}

export type ChatToolChoice = 'auto' | 'none' | 'required';

export interface ChatMessage {
  role: ChatRole;
  content: string;
  /**
   * Contenido multimodal opcional (imagenes). `content` sigue siendo el texto
   * principal y obligatorio; los proveedores que no soportan imagenes pueden
   * ignorar `parts`.
   */
  parts?: ChatContentPart[];
  /** Llamadas que hizo el asistente en este turno. */
  toolCalls?: ChatToolCall[];
  /** Id de la llamada que responde este mensaje cuando role === 'tool'. */
  toolCallId?: string;
  /** Nombre de la herramienta cuando role === 'tool'. */
  name?: string;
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
  /** Herramientas nativas disponibles para este turno. */
  tools?: ChatTool[];
  toolChoice?: ChatToolChoice;
}

export interface BrainReply {
  text: string;
  usage: ChatUsage;
  latencyMs: number;
  model: string;
  streamed: boolean;
  /** Llamadas a herramientas pedidas por el modelo. */
  toolCalls?: ChatToolCall[];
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
