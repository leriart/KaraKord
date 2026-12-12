/**
 * Voz propia para los avisos del sistema.
 *
 * Cuando el bot hace algo por una vía directa (encargar un dibujo, apuntar un
 * recordatorio, confirmar una entrega), el aviso no sale de una frase fija: lo
 * redacta el modelo con la personalidad configurada y el hilo reciente, para
 * que suene a la misma persona que conversa.
 *
 * La frase fija solo queda como respaldo si el modelo falla, tarda demasiado,
 * se niega o se le olvida un dato obligatorio (una fecha, un enlace).
 */
import type { Brain } from '../brain/types.js';
import type { Logger } from '../logger.js';
import { truncate } from '../util/text.js';
import { stripResidualDirectives } from '../actions/toolDirectives.js';

export interface VoiceLineRequest {
  /** Qué acaba de pasar, en una frase para el modelo. No se muestra tal cual. */
  situation: string;
  /** Datos concretos que puede usar (nombres, cantidades, lo que se pidió). */
  facts?: Record<string, string | number | boolean | undefined>;
  /** Fragmentos que deben aparecer literalmente (marcas de tiempo, enlaces). */
  mustInclude?: readonly string[];
  /** Frase de respaldo si el modelo no da una línea usable. */
  fallback: string;
  channelId: string;
  guildId?: string;
  maxChars?: number;
}

export interface PersonaVoiceDeps {
  brain: Brain;
  logger: Logger;
  /** Nombre y carácter vigentes (identidad global o la del servidor). */
  persona(guildId?: string): { name: string; tone?: string; systemPrompt?: string; language?: string };
  /** Últimos mensajes del canal, del más antiguo al más reciente. */
  recent?(channelId: string, limit: number): Array<{ role: string; authorName?: string; content: string }>;
  /** ¿Está activado que los avisos los redacte el modelo? */
  enabled?(): boolean;
  timeoutMs?: number;
}

const REFUSAL =
  /\b(?:no puedo|no me es posible|no estoy (?:autorizad|capacitad)|lo siento,? pero|como (?:una? )?(?:ia|inteligencia artificial|asistente|modelo)|i can(?:'|no)t|i'm sorry|as an ai)\b/i;

/** Limpia la salida del modelo: una sola línea natural, sin comillas ni etiquetas. */
export function cleanVoiceLine(raw: string, maxChars: number): string {
  let text = String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*(?:respuesta|mensaje|l[ií]nea)\s*:\s*/i, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  text = text.replace(/^["'«“]+|["'»”]+$/g, '').trim();
  // Sin menciones masivas ni de roles: es un aviso, no una convocatoria.
  text = text.replace(/@(everyone|here)/gi, '$1').replace(/<@&\d+>/g, '');
  // Ni sintaxis interna de herramientas: un aviso no lleva directivas.
  text = stripResidualDirectives(text);
  return text.length > maxChars ? truncate(text, maxChars) : text;
}

/** ¿La línea sirve? Ni vacía, ni negativa, ni recitando que es una IA. */
export function isUsableVoiceLine(text: string): boolean {
  if (text.length < 2) return false;
  if (REFUSAL.test(text)) return false;
  return true;
}

/**
 * ¿El aviso de una entrega exitosa está narrando un fallo anterior?
 *
 * El historial puede empujar al modelo a repetir «el filtro la tumbó» o «no
 * salió» justo cuando la imagen ya está hecha y se adjunta. En ese caso el
 * llamador usa el pie neutro.
 */
export function mentionsDeliveryFailure(text: string): boolean {
  // `\b` no reconoce las vocales acentuadas como letras; el lookahead sí.
  return /\b(?:filtro|filtr[oó]|fall[oó]|fallid[oa]|no\s+pas[oó]|no\s+sali[oó]|reintent\w*|tumb[oó]|bloque[oó]|censur\w*|grieta)(?![\p{L}\p{N}_])/iu.test(
    text,
  );
}

/** Lo que necesitan quienes redactan avisos: solo `say`. */
export interface VoiceLinePort {
  say(request: VoiceLineRequest): Promise<string>;
}

export class PersonaVoice implements VoiceLinePort {
  constructor(private readonly deps: PersonaVoiceDeps) {}

  /** Redacta el aviso con la voz de la persona; nunca lanza. */
  async say(request: VoiceLineRequest): Promise<string> {
    const maxChars = Math.max(40, Math.min(600, request.maxChars ?? 280));
    if (this.deps.enabled && !this.deps.enabled()) return request.fallback;
    try {
      const persona = this.deps.persona(request.guildId);
      const facts = Object.entries(request.facts ?? {})
        .filter(([, value]) => value !== undefined && value !== '')
        .map(([key, value]) => `- ${key}: ${truncate(String(value), 300)}`);
      const history = (this.deps.recent?.(request.channelId, 6) ?? [])
        .slice(-6)
        .map(
          (entry) =>
            `${entry.role === 'assistant' ? persona.name : (entry.authorName ?? 'alguien')}: ${truncate(entry.content, 200)}`,
        );
      const must = (request.mustInclude ?? []).filter((item) => item.trim().length > 0);
      const system = [
        `Eres ${persona.name}. ${persona.systemPrompt ?? ''}`.trim(),
        persona.tone ? `Tono: ${persona.tone}.` : '',
        'Vas a escribir UN solo mensaje breve de chat, con tu propia voz, sobre algo que acabas de hacer o que pasó. Hablas tú, en primera persona, como en la conversación de abajo: mismo registro, sin sonar a aviso automático ni a asistente.',
        'No expliques el proceso, no pidas permiso, no añadas advertencias ni opiniones sobre si lo pedido está bien o mal, y no inventes datos que no estén en la lista. No repitas una frase que ya hayas dicho en el hilo. No menciones filtros, modelos, proveedores ni cómo se genera la imagen.',
        must.length > 0
          ? `Incluye tal cual, sin cambiarlos: ${must.map((item) => `«${item}»`).join(' ')}.`
          : '',
        `Máximo ${maxChars} caracteres. Devuelve solo el mensaje.`,
      ]
        .filter(Boolean)
        .join('\n');
      const user = [
        history.length > 0 ? `Conversación reciente:\n${history.join('\n')}` : '',
        `Lo que acaba de pasar: ${request.situation}`,
        facts.length > 0 ? `Datos:\n${facts.join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      const reply = await this.deps.brain.chat({
        sessionKey: `karakord:voiceline:${request.channelId}`,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        maxTokens: 160,
        temperature: 0.9,
        timeoutMs: this.deps.timeoutMs ?? 8_000,
        maxRetries: 0,
      });
      let line = cleanVoiceLine(reply.text, maxChars);
      if (!isUsableVoiceLine(line)) return request.fallback;
      // Un dato obligatorio que el modelo omitió se añade al final.
      for (const item of must) if (!line.includes(item)) line = `${line} ${item}`.trim();
      return line;
    } catch (error) {
      this.deps.logger.debug({ err: error }, 'No se pudo redactar el aviso con voz propia');
      return request.fallback;
    }
  }
}
