/** Hora local de una zona, o null si la zona no es válida. */
export function localHour(timeZone: string, date: Date = new Date()): number | null {
  try {
    const hour = Number(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: '2-digit',
        hour12: false,
      })
        .formatToParts(date)
        .find((part) => part.type === 'hour')?.value ?? '12',
    );
    return Number.isFinite(hour) ? hour : null;
  } catch {
    return null;
  }
}

/** Horario de sueño: de 23:00 a 6:00 (hora local). */
export function isSleepHour(timeZone: string, date: Date = new Date()): boolean {
  const hour = localHour(timeZone, date);
  return hour !== null && (hour >= 23 || hour < 6);
}
