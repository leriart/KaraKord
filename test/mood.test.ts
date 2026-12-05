import { describe, expect, it } from 'vitest';
import { estimateEnergy, moodForEnergy } from '../src/human/mood.js';

describe('energía contextual', () => {
  it('baja de madrugada y sube de día', () => {
    const night = Date.UTC(2026, 0, 1, 8, 0, 0); // 02:00 en America/Mexico_City
    const noon = Date.UTC(2026, 0, 1, 18, 0, 0); // 12:00
    expect(estimateEnergy(night, 'America/Mexico_City')).toBeLessThan(0.5);
    expect(estimateEnergy(noon, 'America/Mexico_City')).toBeGreaterThan(0.6);
  });

  it('tolera zonas horarias inválidas', () => {
    expect(estimateEnergy(Date.now(), 'Zona/Invalida')).toBe(0.6);
  });

  it('traduce energía a ánimo', () => {
    expect(moodForEnergy(0.9)).toBe('activo');
    expect(moodForEnergy(0.5)).toBe('normal');
    expect(moodForEnergy(0.1)).toBe('cansado');
  });
});
