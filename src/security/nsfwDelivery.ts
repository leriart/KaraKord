/**
 * Permiso de entrega para dibujos adultos.
 *
 * Un dibujo marcado como NSFW solo puede publicarse en un canal que cumpla
 * las dos condiciones:
 *
 * 1. Estar en la lista `access.nsfwChannels` del panel (lo autoriza el owner).
 * 2. Estar marcado como 18+ en Discord (pone la barrera de edad real).
 *
 * En MD no aplica: el destinatario es una persona concreta y autorizada.
 * La comprobación es de entrega, no de generación: no cambia lo que se dibuja.
 */
export interface NsfwDeliveryContext {
  /** El destino es un mensaje directo. */
  isDm: boolean;
  /** Canal de destino cuando no es MD. */
  channelId?: string | undefined;
  /** `channel.nsfw` de Discord, si se pudo leer. */
  channelIsNsfw?: boolean | undefined;
  /** Lista blanca de canales del panel. */
  nsfwChannels: readonly string[];
}

/** Devuelve el motivo del rechazo, o `null` si la entrega está permitida. */
export function nsfwDeliveryIssue(context: NsfwDeliveryContext): string | null {
  if (context.isDm) return null;
  const channelId = context.channelId?.trim();
  if (!channelId) return 'no sé en qué canal publicarlo';
  if (!context.nsfwChannels.includes(channelId)) {
    return 'ese canal no está autorizado para contenido adulto';
  }
  if (context.channelIsNsfw === false) {
    return 'el canal no está marcado como 18+ en Discord';
  }
  return null;
}
