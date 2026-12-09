import type { Brain, ChatMessage } from '../brain/types.js';
import type { Logger } from '../logger.js';

/** Imagen de referencia ya cargada en memoria. */
export interface PromptReference {
  mime: string;
  base64: string;
}

export interface ComposeImagePromptInput {
  brain: Brain;
  logger: Logger;
  /** Lo que pidió la persona, en sus palabras. */
  request: string;
  references: PromptReference[];
  /** Sesgo de estilo configurable (paleta, técnica). */
  styleHint?: string;
}

const SYSTEM = `Eres director de arte de una ilustradora. Escribes el prompt técnico
que se enviará a un generador de imágenes.

Reglas:
- Mira las imágenes de referencia y describe su estilo: técnica, tipo de trazo, paleta,
  iluminación, nivel de detalle y proporciones del personaje.
- Redacta una sola frase en INGLÉS, entre 60 y 130 palabras, en orden: sujeto y acción,
  encuadre, entorno, vestuario, luz, estilo pictórico.
- Describe la escena nueva que se pide; no copies la composición de las referencias.
- Nunca incluyas texto, firmas, logotipos, marcas de agua ni nombres de artistas vivos.
- Nada de explicaciones, etiquetas ni comillas: devuelve solo el prompt.`;

/**
 * Genera el prompt de imagen con un modelo de visión (DeepSeek acepta imágenes).
 * Si falla, el llamador conserva el prompt original: nunca rompe el dibujo.
 */
export async function composeImagePrompt(input: ComposeImagePromptInput): Promise<string | null> {
  const { brain, logger, request, references, styleHint } = input;
  if (references.length === 0) return null;

  try {
    const parts = [
      { type: 'text' as const, text: `Petición: ${request}` },
      ...references.slice(0, 3).map((reference) => ({
        type: 'image' as const,
        mimeType: reference.mime,
        data: reference.base64,
      })),
    ];
    if (styleHint) {
      parts.push({ type: 'text' as const, text: `Estilo base a respetar: ${styleHint}` });
    }

    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: request, parts },
    ];

    const reply = await brain.chat({
      sessionKey: 'karakord:image-prompt',
      messages,
      // deepseek-flash gasta buena parte del presupuesto en razonar: con poco
      // margen devuelve content vacío y todo el texto en reasoning_content.
      maxTokens: 1_500,
      temperature: 0.4,
      maxRetries: 1,
      timeoutMs: 30_000,
    });
    const text = reply.text
      .replace(/^["'`\s]+|["'`\s]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length < 20) return null;
    logger.debug({ chars: text.length }, 'Prompt de imagen compuesto con visión');
    return text.slice(0, 1_200);
  } catch (error) {
    logger.warn({ err: error }, 'No se pudo componer el prompt con visión; se usa el original');
    return null;
  }
}
