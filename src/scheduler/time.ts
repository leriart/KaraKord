/**
 * Parseo de fechas humanas en espanol. Devuelve epoch ms.
 *
 * Soporta: "en 10 minutos", "en 2 horas", "mañana a las 9", "pasado mañana a
 * las 9", "hoy a las 18:30", "a las 9", "el lunes a las 8", "12/12 09:00",
 * ISO y "YYYY-MM-DD HH:MM".
 */

export interface ParsedWhen {
  at: number;
  description: string;
}

export class TimeParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TimeParseError';
  }
}

const WEEKDAYS: Record<string, number> = {
  domingo: 0,
  lunes: 1,
  martes: 2,
  miercoles: 3,
  miércoles: 3,
  jueves: 4,
  viernes: 5,
  sabado: 6,
  sábado: 6,
};

const UNIT_MS: Record<string, number> = {
  segundo: 1_000,
  segundos: 1_000,
  minuto: 60_000,
  minutos: 60_000,
  hora: 3_600_000,
  horas: 3_600_000,
  dia: 86_400_000,
  día: 86_400_000,
  dias: 86_400_000,
  días: 86_400_000,
  semana: 604_800_000,
  semanas: 604_800_000,
};

export function parseWhen(
  input: string,
  now: Date = new Date(),
  timezone = 'UTC',
): ParsedWhen {
  const text = input.trim().toLowerCase();
  if (!text) throw new TimeParseError('Falta la fecha');

  const iso = /^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(?::\d{2})?(?:z|[+-]\d{2}:\d{2})?$/.exec(text);
  if (iso) {
    // ISO sin zona: se interpreta en la zona del bot, no en la del proceso.
    const local = /^(\d{4})-(\d{2})-(\d{2})t(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
    const at = local
      ? zonedTimeToUtc(
          Number(local[1]),
          Number(local[2]),
          Number(local[3]),
          Number(local[4]),
          Number(local[5]),
          timezone,
        )
      : Date.parse(input.trim());
    if (Number.isNaN(at)) throw new TimeParseError('ISO invalida');
    assertFuture(at, now);
    return { at, description: new Date(at).toISOString() };
  }

  const relative = /^en\s+(?:(\d+)\s+)?(segundos?|minutos?|horas?|dias?|días?|semanas?)$/.exec(text);
  if (relative) {
    const amount = relative[1] ? Number(relative[1]) : 1;
    const unit = relative[2] ?? 'minutos';
    const at = now.getTime() + amount * (UNIT_MS[unit] ?? 60_000);
    return { at, description: `en ${amount} ${unit}` };
  }

  if (/^en\s+media\s+hora$/.test(text)) {
    return { at: now.getTime() + 30 * 60_000, description: 'en media hora' };
  }

  if (/^(?:al rato|al ratito|ahorita|lueguito)$/.test(text)) {
    return { at: now.getTime() + 90 * 60_000, description: 'en un rato' };
  }
  if (/^luego$/.test(text)) {
    return { at: now.getTime() + 2 * 3_600_000, description: 'más tarde' };
  }
  if (/^(?:más tarde|mas tarde|después|despues)$/.test(text)) {
    return { at: now.getTime() + 3 * 3_600_000, description: 'más tarde' };
  }

  const dateTime = /^(\d{4})-(\d{2})-(\d{2})(?:\s+|t)(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
  if (dateTime) {
    const at = zonedTimeToUtc(
      Number(dateTime[1]),
      Number(dateTime[2]),
      Number(dateTime[3]),
      Number(dateTime[4]),
      Number(dateTime[5]),
      timezone,
    );
    assertFuture(at, now);
    return { at, description: new Date(at).toISOString() };
  }

  const shortDate = /^(\d{1,2})\/(\d{1,2})(?:\s+(?:a\s+las\s+)?(\d{1,2})(?::(\d{2}))?)?$/.exec(text);
  if (shortDate) {
    const current = zonedParts(now, timezone);
    let year = current.year;
    const day = Number(shortDate[1]);
    const month = Number(shortDate[2]);
    const hour = Number(shortDate[3] ?? 9);
    const minute = Number(shortDate[4] ?? 0);
    if (
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > daysInMonth(year, month) ||
      hour > 23 ||
      minute > 59
    ) {
      throw new TimeParseError('Fecha u hora inválida');
    }
    let at = zonedTimeToUtc(year, month, day, hour, minute, timezone);
    if (at <= now.getTime()) {
      year += 1;
      at = zonedTimeToUtc(year, month, day, hour, minute, timezone);
    }
    return { at, description: new Date(at).toISOString() };
  }

  const partOfDay = '(mañana|manana|tarde|noche)';
  const hoyPart = new RegExp(`^hoy\\s+(?:por|en)\\s+la\\s+${partOfDay}$`).exec(text);
  if (hoyPart) {
    const hour = partHour(hoyPart[1]);
    const parts = zonedParts(now, timezone);
    const at = zonedTimeToUtc(parts.year, parts.month, parts.day, hour, 0, timezone);
    assertFuture(at, now, 'Esa hora ya pasó hoy; usa "mañana por la ..."');
    return { at, description: `hoy por la ${hoyPart[1]}` };
  }

  const mananaPart = new RegExp(
    `^(?:mañana|manana)\\s+(?:por|en)\\s+la\\s+${partOfDay}$`,
  ).exec(text);
  if (mananaPart) {
    const hour = partHour(mananaPart[1]);
    const date = localDateAfter(now, 1, timezone);
    const at = zonedTimeToUtc(date.year, date.month, date.day, hour, 0, timezone);
    return { at, description: `mañana por la ${mananaPart[1]}` };
  }

  const estaPart = new RegExp(`^esta\\s+${partOfDay}$`).exec(text);
  if (estaPart) {
    const hour = partHour(estaPart[1]);
    const parts = zonedParts(now, timezone);
    const at = zonedTimeToUtc(parts.year, parts.month, parts.day, hour, 0, timezone);
    assertFuture(at, now, 'Esa hora ya pasó; usa "mañana por la ..."');
    return { at, description: `esta ${estaPart[1]}` };
  }

  const today = /^hoy(?:\s+a\s+las\s+)?(?:\s*(\d{1,2})(?::(\d{2}))?)?$/.exec(text);
  if (today) {
    const time = parseTime(today[1], today[2]);
    if (!time) throw new TimeParseError('Indica una hora, por ejemplo "hoy a las 18:30"');
    const parts = zonedParts(now, timezone);
    const at = zonedTimeToUtc(parts.year, parts.month, parts.day, time.hour, time.minute, timezone);
    assertFuture(at, now, 'Esa hora ya paso hoy; usa "mañana a las ..."');
    return { at, description: `hoy a las ${formatTime(time.hour, time.minute)}` };
  }

  const dayAfterTomorrow = /^(?:pasado\s+mañana|pasado\s+manana)(?:\s+a\s+las\s+)?(?:\s*(\d{1,2})(?::(\d{2}))?)?$/.exec(text);
  if (dayAfterTomorrow) {
    const time = parseTime(dayAfterTomorrow[1], dayAfterTomorrow[2]) ?? { hour: 9, minute: 0 };
    const date = localDateAfter(now, 2, timezone);
    const at = zonedTimeToUtc(date.year, date.month, date.day, time.hour, time.minute, timezone);
    return { at, description: `pasado mañana a las ${formatTime(time.hour, time.minute)}` };
  }

  const tomorrow = /^(?:mañana|manana)(?:\s+a\s+las\s+)?(?:\s*(\d{1,2})(?::(\d{2}))?)?$/.exec(text);
  if (tomorrow) {
    const time = parseTime(tomorrow[1], tomorrow[2]) ?? { hour: 9, minute: 0 };
    const date = localDateAfter(now, 1, timezone);
    const at = zonedTimeToUtc(date.year, date.month, date.day, time.hour, time.minute, timezone);
    return { at, description: `mañana a las ${formatTime(time.hour, time.minute)}` };
  }

  const weekday = /^el\s+(domingo|lunes|martes|miercoles|miércoles|jueves|viernes|sabado|sábado)(?:\s+a\s+las\s+)?(?:\s*(\d{1,2})(?::(\d{2}))?)?$/.exec(text);
  if (weekday) {
    const target = WEEKDAYS[weekday[1] ?? ''];
    const time = parseTime(weekday[2], weekday[3]) ?? { hour: 9, minute: 0 };
    if (target === undefined) throw new TimeParseError('Dia de la semana invalido');
    const current = weekdayInZone(now, timezone);
    let delta = (target - current + 7) % 7;
    if (delta === 0) delta = 7;
    const date = localDateAfter(now, delta, timezone);
    let at = zonedTimeToUtc(date.year, date.month, date.day, time.hour, time.minute, timezone);
    if (at <= now.getTime()) {
      const next = localDateAfter(now, delta + 7, timezone);
      at = zonedTimeToUtc(next.year, next.month, next.day, time.hour, time.minute, timezone);
    }
    return { at, description: `${weekday[1]} a las ${formatTime(time.hour, time.minute)}` };
  }

  const atTime = /^(?:a\s+las\s+)?(\d{1,2})(?::(\d{2}))?$/.exec(text);
  if (atTime) {
    const time = parseTime(atTime[1], atTime[2]);
    if (!time) throw new TimeParseError('Hora invalida');
    const parts = zonedParts(now, timezone);
    let at = zonedTimeToUtc(parts.year, parts.month, parts.day, time.hour, time.minute, timezone);
    if (at <= now.getTime()) {
      const next = localDateAfter(now, 1, timezone);
      at = zonedTimeToUtc(next.year, next.month, next.day, time.hour, time.minute, timezone);
    }
    return { at, description: `a las ${formatTime(time.hour, time.minute)}` };
  }

  // Último recurso: formatos que Date.parse entiende (ISO con segundos,
  // "2026-12-09 10:00:00", etc.). Solo se acepta si cae en el futuro.
  const fallback = Date.parse(text);
  if (!Number.isNaN(fallback) && fallback > now.getTime()) {
    return { at: fallback, description: new Date(fallback).toISOString() };
  }

  throw new TimeParseError(
    'No entendi la fecha. Usa "en 10 minutos", "hoy a las 18:30", "mañana a las 9", "el lunes a las 8" o "2026-12-04 09:00".',
  );
}

function partHour(part: string | undefined): number {
  if (part === 'mañana' || part === 'manana') return 10;
  if (part === 'tarde') return 15;
  return 21;
}

function parseTime(hourText?: string, minuteText?: string): { hour: number; minute: number } | null {
  if (!hourText) return null;
  const hour = Number(hourText);
  const minute = Number(minuteText ?? 0);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Fecha de calendario local `days` días después de `now` en la zona.
 * Se calcula sobre las partes locales (no sumando 24 h) para no saltarse ni
 * repetir días cuando cambia el horario de verano.
 */
function localDateAfter(
  now: Date,
  days: number,
  timeZone: string,
): { year: number; month: number; day: number } {
  const parts = zonedParts(now, timeZone);
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function formatTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function assertFuture(at: number, now: Date, message = 'La fecha ya paso'): void {
  if (at <= now.getTime()) throw new TimeParseError(message);
  if (at > now.getTime() + 366 * 86_400_000) {
    throw new TimeParseError('La fecha esta demasiado lejos (maximo 1 año)');
  }
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') === 24 ? 0 : get('hour'),
    minute: get('minute'),
  };
}

/** Clave `YYYY-MM-DD` del día local en la zona indicada. */
export function zonedDayKey(date: Date, timeZone: string): string {
  const { year, month, day } = zonedParts(date, timeZone);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function weekdayInZone(date: Date, timeZone: string): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(date);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
}

/** Convierte una hora de pared en una zona a epoch UTC. */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  for (let i = 0; i < 3; i += 1) {
    const parts = zonedParts(new Date(guess), timeZone);
    const actual = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    const difference = target - actual;
    if (difference === 0) break;
    guess += difference;
  }
  return guess;
}

void WEEKDAYS;
