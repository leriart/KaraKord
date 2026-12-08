import { randomBytes, randomUUID } from 'node:crypto';

export function newId(prefix = ''): string {
  const id = randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function dayKey(date = new Date(), timeZone = 'UTC'): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function minutesInTimeZone(date = new Date(), timeZone = 'UTC'): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0');
  return hour * 60 + minute;
}

/** "23:00-08:00" -> minutos; devuelve null si esta vacio o mal formado. */
export function parseQuietHours(value: string): { start: number; end: number } | null {
  const match = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  if (start > 1_439 || end > 1_439) return null;
  return { start, end };
}

export function isQuietNow(
  quietHours: string,
  now = new Date(),
  timeZone = 'UTC',
): boolean {
  const range = parseQuietHours(quietHours);
  if (!range) return false;
  const current = minutesInTimeZone(now, safeTimezone(timeZone));
  if (range.start === range.end) return false;
  if (range.start < range.end) {
    return current >= range.start && current < range.end;
  }
  return current >= range.start || current < range.end;
}

/** Devuelve una zona IANA válida o el fallback; nunca lanza. */
export function safeTimezone(value: string | undefined, fallback = 'UTC'): string {
  const candidate = value?.trim() || fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: fallback }).format(new Date());
      return fallback;
    } catch {
      return 'UTC';
    }
  }
}
