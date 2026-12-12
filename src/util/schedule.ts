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

/** Medianoche local en milisegundos, para contar límites diarios. */
export function startOfLocalDay(timeZone: string, date: Date = new Date()): number {
  const hour = localHour(timeZone, date) ?? 0;
  const minute = Number(
    new Intl.DateTimeFormat('en-US', { timeZone, minute: '2-digit' })
      .formatToParts(date)
      .find((part) => part.type === 'minute')?.value ?? '0',
  );
  const elapsedMs = (hour * 60 + minute) * 60_000;
  return date.getTime() - elapsedMs - date.getSeconds() * 1_000 - date.getMilliseconds();
}

/** Horario de sueño: de 23:00 a 6:00 (hora local). */
export function isSleepHour(timeZone: string, date: Date = new Date()): boolean {
  const hour = localHour(timeZone, date);
  return hour !== null && (hour >= 23 || hour < 6);
}
