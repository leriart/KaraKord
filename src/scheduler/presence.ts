import { ActivityType, type Client } from 'discord.js';
import type { Logger } from '../logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { SettingsService } from '../settings/service.js';

/** Tope de seguridad para no quedarse «ocupada» si algo se cuelga. */
const BUSY_MAX_MS = 20 * 60_000;

/** Presencia rotativa. Lee la configuracion en cada rotacion para que el dashboard mande. */
export class PresenceService {
  private timer?: NodeJS.Timeout;
  private index = 0;
  private busyLabel?: string;
  private watchdog?: NodeJS.Timeout;

  constructor(
    private readonly client: Client,
    private readonly settings: SettingsService,
    private readonly logger: Logger,
    private readonly metrics?: Metrics,
  ) {}

  /**
   * Marca al bot como ocupado (por ejemplo mientras dibuja). Mientras el
   * estado siga activo no rota y conserva la etiqueta.
   */
  setBusy(busy: boolean, label = 'trabajando en algo'): void {
    const next = busy ? label : undefined;
    if (next === this.busyLabel) return;
    this.busyLabel = next;
    if (this.watchdog) {
      clearTimeout(this.watchdog);
      this.watchdog = undefined;
    }
    if (next) {
      // Red de seguridad: si un trabajo se cuelga, la presencia no se queda
      // pegada para siempre; se libera sola pasado el margen.
      this.watchdog = setTimeout(() => {
        this.busyLabel = undefined;
        this.watchdog = undefined;
        this.apply();
        this.logger.warn('Presencia ocupada liberada por tiempo');
      }, BUSY_MAX_MS);
      this.watchdog.unref?.();
    }
    this.apply();
  }

  start(): void {
    if (this.timer) return;
    this.rotate();
    this.arm();
  }

  /**
   * Re-arma tras cada rotación leyendo el intervalo actual: si el operador lo
   * cambia en el dashboard, se aplica en la siguiente vuelta sin reiniciar.
   */
  private arm(): void {
    const intervalMs = Math.max(30_000, this.settings.get().presence.intervalMs);
    this.timer = setTimeout(() => {
      this.rotate();
      this.arm();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Reaplica la presencia ya (p. ej. tras elegir un estatus nuevo). */
  refresh(): void {
    this.apply();
  }

  rotate(): void {
    // Mientras hay una tarea en curso, la presencia no rota.
    if (this.busyLabel) return;
    this.index += 1;
    this.apply();
  }

  private apply(): void {
    if (!this.client.user) return;
    const settings = this.settings.get();
    if (this.busyLabel) {
      try {
        this.client.user.setPresence({
          status: 'online',
          activities: [{ name: this.busyLabel, type: ActivityType.Watching }] as never,
        });
        this.logger.debug({ activity: this.busyLabel }, 'Presencia ocupada');
      } catch (error) {
        this.logger.warn({ err: error }, 'No se pudo actualizar la presencia');
      }
      return;
    }
    const activities = settings.presence.activities;
    const raw = activities.length > 0 ? (activities[this.index % activities.length] ?? activities[0] ?? '') : '';
    const activity = raw ? [parseActivity(raw)] : [];
    const custom = settings.presence.customStatus.trim();
    const customActivity = custom
      ? [
          {
            name: 'Custom Status',
            type: ActivityType.Custom,
            state: custom,
            ...(settings.presence.customEmoji.trim()
              ? { emoji: settings.presence.customEmoji.trim() }
              : {}),
          },
        ]
      : [];
    try {
      this.client.user.setPresence({
        status: settings.presence.status,
        activities: [...customActivity, ...activity] as never,
      });
      this.metrics?.counter('karakord_presence_rotations_total');
      this.logger.debug({ activity: raw, status: settings.presence.status }, 'Presencia actualizada');
    } catch (error) {
      this.logger.warn({ err: error }, 'No se pudo actualizar la presencia');
    }
  }
}

export function parseActivity(raw: string): { name: string; type: ActivityType } {
  const text = raw.trim();
  const match = /^(escuchando|jugando|viendo|compitiendo en|streaming)\s+(.+)$/i.exec(text);
  if (!match) return { name: text || 'en el server', type: ActivityType.Playing };
  const verb = (match[1] ?? '').toLowerCase();
  const name = match[2] ?? '';
  switch (verb) {
    case 'escuchando':
      return { name, type: ActivityType.Listening };
    case 'viendo':
      return { name, type: ActivityType.Watching };
    case 'compitiendo en':
      return { name, type: ActivityType.Competing };
    case 'streaming':
      return { name, type: ActivityType.Streaming };
    default:
      return { name, type: ActivityType.Playing };
  }
}
