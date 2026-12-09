import type { Brain, BrainReply, ChatRequest } from './types.js';

/** ¿La petición lleva alguna imagen adjunta? */
export function hasImageParts(request: ChatRequest): boolean {
  return request.messages.some((message) =>
    message.parts?.some((part) => part.type === 'image'),
  );
}

/**
 * Envía al modelo de visión los turnos que llevan imágenes y deja el resto en
 * el modelo base. Así cada consumidor sigue usando un solo `Brain` y la tarea
 * «ver imágenes» puede tener su propio modelo.
 *
 * `useVision` se consulta en cada petición para que un cambio en el dashboard
 * se aplique sin reiniciar.
 */
export class VisionSwitchBrain implements Brain {
  constructor(
    private readonly base: Brain,
    private readonly vision: Brain,
    private readonly useVision: () => boolean,
  ) {}

  private pick(request: ChatRequest): Brain {
    return hasImageParts(request) && this.useVision() ? this.vision : this.base;
  }

  chat(request: ChatRequest): Promise<BrainReply> {
    return this.pick(request).chat(request);
  }

  stream(request: ChatRequest, onToken: (token: string) => void): Promise<BrainReply> {
    return this.pick(request).stream(request, onToken);
  }

  health(): Promise<boolean> {
    return this.base.health();
  }
}
