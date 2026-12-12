import { ActivityType, type Client } from 'discord.js';
import type { Logger } from '../logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { SettingsService } from '../settings/service.js';
import { isSleepHour, localHour } from '../util/schedule.js';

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
    /** Ánimo actual, para que el estatus cambie con lo que siente. */
    private readonly moodProvider?: () => {
      valence: number;
      energy: number;
      irritation: number;
    } | null,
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

  /** true si la hora local está fuera del horario despierto (6:00-23:00). */
  private isAsleep(settings: ReturnType<SettingsService['get']>): boolean {
    return isSleepHour(settings.participation?.quietHours?.timezone || 'UTC');
  }

  /** Frase de estatus acorde con la hora, la energía y el ánimo. */
  private dynamicStatus(settings: ReturnType<SettingsService['get']>): string {
    if (!settings.presence.status) return '';
    const timeZone = settings.participation?.quietHours?.timezone || 'UTC';
    const hour = localHour(timeZone) ?? 12;
    const mood = this.moodProvider?.() ?? null;
    const energy = mood
      ? Math.max(0.1, Math.min(1, mood.energy))
      : hour >= 7 && hour < 22
        ? 0.65
        : 0.3;
    const options: string[] = [];
    if (energy < 0.35) {
      options.push('medio dormida', 'con la cabeza en calma', 'bajando el ritmo');
    } else if (energy > 0.75) {
      options.push('con energía', 'de buen humor', 'con ganas de hablar');
    } else {
      options.push(
        'en modo tranquilo',
        'pensando en algo',
        'con la cabeza en calma',
        'dándole vueltas a una idea',
      );
    }
    if (mood && mood.valence > 0.7) options.push('contenta', 'de buen humor');
    if (mood && mood.irritation > 0.5) options.push('sin mucha paciencia');
    if (hour >= 22 || hour < 7) options.push('con sueño');
    return options[this.index % options.length] ?? options[0] ?? '';
  }

  private apply(): void {
    if (!this.client.user) return;
    const settings = this.settings.get();
    // Horario de sueño: de 23:00 a 6:00 aparece ausente, con la luna. Sigue
    // respondiendo si hace falta, pero su presencia lo dice.
    if (this.isAsleep(settings)) {
      try {
        this.client.user.setPresence({
          status: 'idle',
          activities: [
            {
              name: 'Custom Status',
              type: ActivityType.Custom,
              state: 'durmiendo…',
              emoji: { name: '🌙' },
            },
          ] as never,
        });
        this.logger.debug('Presencia: horario de sueño');
      } catch (error) {
        this.logger.warn({ err: error }, 'No se pudo actualizar la presencia');
      }
      return;
    }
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
    // Estatus dinámico: cambia con la energía y el ánimo del momento, no
    // siempre la misma frase fija.
    const dynamic = this.dynamicStatus(settings);
    const customBase = dynamic || custom;
    // Una frase sin verbo («leyendo el ambiente») es un estado personalizado,
    // no una actividad: Discord lo mostraría como «Jugando a leyendo el
    // ambiente». Si ya hay frase propia, esta se descarta para no pisarla.
    const plainText = activity[0] === null && raw ? raw : '';
    const customText = customBase || plainText;
    const customActivity = customText
      ? [
          {
            name: 'Custom Status',
            type: ActivityType.Custom,
            state: customText,
            ...(settings.presence.customEmoji.trim() && customText === customBase
              ? { emoji: settings.presence.customEmoji.trim() }
              : {}),
          },
        ]
      : [];
    const typed = activity.filter((entry): entry is { name: string; type: ActivityType } => entry !== null);
    try {
      // En horario despierto aparece conectada; solo «no molestar» se respeta.
      // Antes, si su estado guardado era «ausente», se quedaba con la luna todo
      // el día aunque estuviera despierta.
      const effectiveStatus = settings.presence.status === 'dnd' ? 'dnd' : 'online';
      this.client.user.setPresence({
        status: effectiveStatus,
        activities: [...customActivity, ...typed] as never,
      });
      this.metrics?.counter('karakord_presence_rotations_total');
      this.logger.debug({ activity: raw, status: effectiveStatus }, 'Presencia actualizada');
    } catch (error) {
      this.logger.warn({ err: error }, 'No se pudo actualizar la presencia');
    }
  }
}

/**
 * Verbos que fijan el tipo de actividad. Sin verbo, el texto no es una
 * actividad «jugando a»: se manda como estado personalizado, que es lo que
 * Neisa quiere decir cuando escribe «leyendo el ambiente».
 */
export function parseActivity(raw: string): { name: string; type: ActivityType } | null {
  const text = raw.trim();
  if (!text) return null;
  const match = /^(escuchando|jugando a|jugando|viendo|compitiendo en|streaming)\s+(.+)$/i.exec(text);
  if (!match) return null;
  const verb = (match[1] ?? '').toLowerCase();
  const name = (match[2] ?? '').trim();
  if (!name) return null;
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
