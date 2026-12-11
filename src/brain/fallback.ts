import type { Brain, BrainReply, ChatRequest } from './types.js';

/**
 * Envoltorio de resiliencia entre dos cerebros.
 *
 * El rol usa su proveedor asignado (el primario). Si esa llamada falla antes
 * de producir contenido —clave inválida, sin saldo, caída del proveedor—, se
 * repite la misma petición contra el cerebro de respaldo (la conexión
 * heredada, DeepSeek). Así cambiar de proveedor en el dashboard nunca deja a
 * Neisa muda.
 *
 * Reglas:
 * - Nunca se hace fallback si el usuario canceló (`signal.aborted`).
 * - En streaming solo se cae al respaldo si no se emitió ni un token: repetir
 *   una respuesta a medias confundiría a quien está leyendo.
 * - Los errores del respaldo se propagan tal cual, para no ocultar la causa.
 */
export class FallbackBrain implements Brain {
  /** Tras un fallo, el primario se salta durante este tiempo. */
  private downUntil = 0;
  private readonly cooldownMs: number;

  constructor(
    private readonly primary: Brain,
    private readonly secondary: Brain,
    private readonly label = 'brain',
    options: { cooldownMs?: number } = {},
  ) {
    this.cooldownMs = options.cooldownMs ?? 5 * 60_000;
  }

  async chat(request: ChatRequest): Promise<BrainReply> {
    if (this.isDown()) return this.secondary.chat(request);
    try {
      return await this.primary.chat(request);
    } catch (error) {
      if (aborted(request)) throw error;
      this.markDown(error);
      return this.secondary.chat(request);
    }
  }

  async stream(request: ChatRequest, onToken: (token: string) => void): Promise<BrainReply> {
    if (this.isDown()) return this.secondary.stream(request, onToken);
    let emitted = false;
    try {
      return await this.primary.stream(request, (token) => {
        emitted = true;
        onToken(token);
      });
    } catch (error) {
      if (emitted || aborted(request)) throw error;
      this.markDown(error);
      return this.secondary.stream(request, onToken);
    }
  }

  /**
   * El primario esta en cuarentena: se responde directo con el respaldo hasta
   * que expire, para no pagar en cada mensaje un 402 o un 401 que no se va a
   * arreglar solo. Al caducar se vuelve a probar una vez.
   */
  private isDown(): boolean {
    return Date.now() < this.downUntil;
  }

  /**
   * Cuarentena según el motivo: una cuota agotada (429) o una clave inválida
   * (401/402/403) no se arreglan en cinco minutos, así que se aparta el
   * primario más tiempo para no pagar el error en cada mensaje.
   */
  private markDown(error?: unknown): void {
    const status = (error as { status?: number } | undefined)?.status;
    const ms =
      status === 401 || status === 402 || status === 403
        ? 60 * 60_000
        : status === 429
          ? 20 * 60_000
          : this.cooldownMs;
    this.downUntil = Date.now() + ms;
  }

  async health(): Promise<boolean> {
    return this.primary.health();
  }

  get fallbackLabel(): string {
    return this.label;
  }
}

function aborted(request: ChatRequest): boolean {
  return request.signal?.aborted === true;
}
