import type { AgentEvent } from './service.js';
import type { ChatTool } from '../brain/types.js';

/** Resultado serializable de una herramienta. */
export type ToolOutcome =
  | { kind: 'read'; value: Record<string, unknown> }
  | {
      kind: 'write';
      sent: boolean;
      ok: boolean;
      result?: unknown;
      error?: string;
    }
  | { kind: 'none' };

/**
 * Puente entre la redacción de respuestas y las herramientas del agente.
 * Permite que el modelo actúe antes de contestar en vez de esperar a un turno
 * posterior.
 */
export interface AgentToolPort {
  replyTools(): ChatTool[];
  /** Herramientas disponibles durante una llamada de voz. */
  voiceTools?(): ChatTool[];
  executeTool(
    name: string,
    args: Record<string, unknown>,
    event: AgentEvent,
  ): Promise<ToolOutcome>;
}
