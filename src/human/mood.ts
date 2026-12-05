/**
 * Energía y ánimo acotados a partir de la hora local.
 *
 * No pretende simular emociones reales: es una señal de contexto para que el
 * bot no escriba con el mismo ritmo a las 3 de la mañana que a mediodía.
 */
export function estimateEnergy(now: number, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      hour12: false,
    }).formatToParts(new Date(now));
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '12');
    if (!Number.isFinite(hour)) return 0.6;
    if (hour >= 2 && hour < 7) return 0.25;
    if (hour >= 7 && hour < 10) return 0.6;
    if (hour >= 10 && hour < 14) return 0.8;
    if (hour >= 14 && hour < 17) return 0.55;
    if (hour >= 17 && hour < 22) return 0.8;
    if (hour >= 22 || hour < 2) return 0.45;
    return 0.6;
  } catch {
    return 0.6;
  }
}

export function moodForEnergy(energy: number): 'activo' | 'normal' | 'cansado' {
  if (energy >= 0.7) return 'activo';
  if (energy >= 0.4) return 'normal';
  return 'cansado';
}
