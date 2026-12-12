import { describe, expect, it } from 'vitest';
import { isSleepHour, localHour, startOfLocalDay } from '../src/util/schedule.js';

describe('horario de Neisa', () => {
  it('duerme de 23:00 a 6:00', () => {
    expect(isSleepHour('UTC', new Date('2026-12-12T05:00:00Z'))).toBe(true);
    expect(isSleepHour('UTC', new Date('2026-12-12T23:30:00Z'))).toBe(true);
    expect(isSleepHour('UTC', new Date('2026-12-12T06:00:00Z'))).toBe(false);
    expect(isSleepHour('UTC', new Date('2026-12-12T12:00:00Z'))).toBe(false);
  });

  it('calcula la medianoche local para contar límites', () => {
    const date = new Date('2026-12-12T15:30:00Z');
    expect(startOfLocalDay('UTC', date)).toBe(new Date('2026-12-12T00:00:00Z').getTime());
  });

  it('respeta la zona horaria', () => {
    const date = new Date('2026-12-12T05:00:00Z');
    expect(localHour('UTC', date)).toBe(5);
    expect(localHour('America/Mexico_City', date)).toBe(23);
    expect(isSleepHour('America/Mexico_City', date)).toBe(true);
  });
});
