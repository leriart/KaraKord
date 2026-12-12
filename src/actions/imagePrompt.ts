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
  /**
   * La primera referencia es la persona que hay que conservar (foto enviada o
   * dibujo que se rehace), no solo una referencia de estilo.
   */
  subjectReference?: boolean;
  /** Las referencias son solo estilo: no se copia el personaje que salga en ellas. */
  styleOnly?: boolean;
}

const SYSTEM = `Eres director de arte de una ilustradora. Escribes el prompt técnico
que se enviará a un generador de imágenes.

Reglas:
- Mira las imágenes de referencia y describe su estilo: técnica, tipo de trazo, paleta,
  iluminación, nivel de detalle y proporciones del personaje.
- Redacta una sola frase en INGLÉS, entre 60 y 130 palabras, en orden: sujeto y acción,
  encuadre, entorno, vestuario, luz, estilo pictórico.
- Describe la escena nueva que se pide; no copies la composición de las referencias.
- Conserva literalmente los rasgos que pide la persona: color y forma del pelo, lentes,
  ropa, accesorios y edad. No los cambies, no los omitas y no los sustituyas por los
  de la referencia. Si pide pelo rosa y lentes, el prompt dice pelo rosa y lentes.
- Si la petición es adulta, no añadas desnudos, pezones ni genitales que la indicación no pida;
  si la ropa, la pose o el encuadre los tapan, no los describas ni los insinúes.
- Conserva la disposición: quién está a la izquierda, quién de espaldas, quién aparece
  solo en el espejo o en el reflejo. No muevas a nadie ni fusiones dos personajes en uno.
- Conserva el número de personajes y todos los elementos que menciona la persona (ropa,
  objetos, fondo). No los cambies por otros ni los omitas.
- Conserva el vestuario tal como se describe o se ve en la referencia, salvo que la
  petición pida expresamente un cambio: si lo pide, respétalo al detalle.
- No conviertas la ropa en lencería, ropa interior ni bañador si no se pide, aunque el
  personaje sea adulto.
- Nunca incluyas texto, firmas, logotipos, marcas de agua ni nombres de artistas vivos.
- Nada de explicaciones, etiquetas ni comillas: devuelve solo el prompt.`;

const SUBJECT_SYSTEM = `Eres director de arte de una ilustradora. La primera imagen es la
persona que hay que conservar; las demás (si las hay) son solo referencia de estilo.

Reglas:
- Describe a la persona de la primera imagen: color y forma del pelo, ojos, rasgos,
  complexión, accesorios y la ropa si la indicación no pide cambiarla.
- Aplica solo el cambio que pide la persona. Conserva su pose y su encuadre salvo que
  la petición pida otra cosa.
- Toma de las demás imágenes solo la técnica, la paleta y la iluminación.
- Redacta una sola frase en INGLÉS, entre 60 y 130 palabras: sujeto y cambio, encuadre,
  ropa, entorno, luz y estilo pictórico.
- No cambies su identidad por otro personaje ni inventes rasgos que no se vean.
- Si la petición es adulta, no añadas desnudos, pezones ni genitales que la indicación no pida;
  si la ropa, la pose o el encuadre los tapan, no los describas ni los insinúes.
- Conserva la disposición: quién está a la izquierda, quién de espaldas, quién aparece
  solo en el espejo o en el reflejo. No muevas a nadie ni fusiones dos personajes en uno.
- Conserva el número de personajes y todos los elementos que menciona la persona (ropa,
  objetos, fondo). No los cambies por otros ni los omitas.
- Conserva el vestuario tal como se describe o se ve en la referencia. No lo cambies
  por lencería, ropa interior ni bañador, aunque el personaje sea adulto.
- Nunca incluyas texto, firmas, logotipos, marcas de agua ni nombres de artistas vivos.
- Nada de explicaciones, etiquetas ni comillas: devuelve solo el prompt.`;


const STYLE_ONLY_SYSTEM = `Eres director de arte de una ilustradora. Las imágenes son SOLO
referencia de estilo, no de personaje.

Reglas:
- Toma de ellas únicamente la técnica, el tipo de trazo, la paleta, la iluminación y el
  nivel de detalle. No describas ni copies a las personas que aparecen en ellas.
- Redacta una sola frase en INGLÉS, entre 60 y 130 palabras, en orden: sujeto y acción,
  encuadre, entorno, vestuario, luz, estilo pictórico.
- Respeta literalmente lo que pide la persona: color de pelo, lentes, ropa, cuerpo y edad.
- Si la petición describe un personaje, ese personaje manda sobre cualquier rasgo de la
  referencia.
- Conserva la disposición: quién está a la izquierda, quién de espaldas, quién aparece
  solo en el espejo o en el reflejo. No muevas a nadie ni fusiones dos personajes en uno.
- Conserva el número de personajes y todos los elementos que menciona la persona (ropa,
  objetos, fondo). No los cambies por otros ni los omitas.
- Conserva el vestuario tal como se describe o se ve en la referencia. No lo cambies
  por lencería, ropa interior ni bañador, aunque el personaje sea adulto.
- Nunca incluyas texto, firmas, logotipos, marcas de agua ni nombres de artistas vivos.
- Nada de explicaciones ni comillas: devuelve solo el prompt.`;

/**
 * Genera el prompt de imagen con un modelo de visión (DeepSeek acepta imágenes).
 * Si falla, el llamador conserva el prompt original: nunca rompe el dibujo.
 */
export async function composeImagePrompt(input: ComposeImagePromptInput): Promise<string | null> {
  const { brain, logger, request, references, styleHint, subjectReference, styleOnly } = input;
  if (references.length === 0) return null;

  try {
    const parts = [
      {
        type: 'text' as const,
        text: subjectReference
          ? `Petición: ${request}\nLa primera imagen es la persona que hay que conservar.`
          : `Petición: ${request}`,
      },
      ...references.slice(0, 3).map((reference) => ({
        type: 'image' as const,
        mimeType: reference.mime,
        data: reference.base64,
      })),
    ];
    if (styleHint) {
      // El estilo va primero y como orden, no como sugerencia: si va al final
      // el modelo lo ignora y devuelve un acabado genérico.
      parts.unshift({
        type: 'text' as const,
        text:
          'ESTILO OBLIGATORIO (manda sobre cualquier otro acabado): ' +
          styleHint +
          ' El prompt final debe describir exactamente este estilo.',
      });
    }

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: subjectReference
          ? SUBJECT_SYSTEM
          : styleOnly
            ? STYLE_ONLY_SYSTEM
            : SYSTEM,
      },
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

const APPEARANCE_SYSTEM = `Eres director de arte. Miras imágenes de referencia de un personaje y
describes SOLO su apariencia física para que otra IA lo dibuje con consistencia.

Incluye: edad aparente (adulto joven/adulto), complexión, altura relativa, color y forma del pelo,
color y forma de los ojos, rasgos faciales distintivos, marcas o cicatrices, y la ropa si es
característica del personaje.

Reglas:
- No describas la pose, el encuadre ni el fondo de la referencia.
- No inventes: si algo no se ve, omítelo.
- Una sola frase en inglés, máximo 90 palabras.
- Nunca menciones artistas, marcas ni texto de la imagen.`;

const APPEARANCE_AND_SCENE_SYSTEM = `Eres director de arte. Miras una imagen de referencia y
describes lo necesario para que otra IA reconstruya la misma escena sin verla.

Incluye: apariencia del personaje (adulto, complexión, pelo, ojos, rasgos), pose y postura,
encuadre (plano y ángulo) y los elementos del fondo que importan.

Reglas:
- No inventes lo que no se ve.
- No menciones artistas, marcas, texto ni la calidad de la imagen.
- No describas actos sexuales explícitos; céntrate en la apariencia y la composición.
- Una sola frase en inglés, máximo 120 palabras.`;

/** Extrae la apariencia de un personaje a partir de imágenes de referencia. */
export async function describeReferenceAppearance(input: {
  brain: Brain;
  logger: Logger;
  references: PromptReference[];
  /** Si es true, no describe la ropa (para contenido sin ropa). */
  omitClothing?: boolean;
  /** Incluye pose, encuadre y composición de la referencia. */
  includeScene?: boolean;
}): Promise<string | null> {
  const { brain, logger, references, omitClothing, includeScene } = input;
  if (references.length === 0) return null;
  try {
    const instruccion = includeScene
      ? `Describe la apariencia del personaje y la composición de la imagen.${omitClothing ? ' No menciones su ropa.' : ''}`
      : omitClothing
        ? 'Describe la apariencia de este personaje SIN mencionar su ropa.'
        : 'Describe la apariencia de este personaje.';
    const system = includeScene ? APPEARANCE_AND_SCENE_SYSTEM : APPEARANCE_SYSTEM;
    const parts = [
      { type: 'text' as const, text: instruccion },
      ...references.slice(0, 4).map((reference) => ({
        type: 'image' as const,
        mimeType: reference.mime,
        data: reference.base64,
      })),
    ];
    const reply = await brain.chat({
      sessionKey: 'karakord:image-appearance',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: instruccion, parts },
      ],
      maxTokens: 1_500,
      temperature: 0.3,
      maxRetries: 1,
      timeoutMs: 30_000,
    });
    const text = reply.text.replace(/\s+/g, ' ').trim();
    if (text.length < 15) return null;
    return text.slice(0, includeScene ? 900 : 700);
  } catch (error) {
    logger.warn({ err: error }, 'No se pudo extraer la apariencia de las referencias');
    return null;
  }
}
