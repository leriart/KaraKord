import { describe, expect, it } from 'vitest';
import { planVoiceDelivery } from '../src/voice/delivery.js';

describe('plan de voz por turno', () => {
  it('elige un plan inicial neutro y estable', () => {
    expect(planVoiceDelivery({ transcript: 'Hola, ¿cómo estás?' })).toEqual({
      style: 'neutral',
      speed: 0.5,
    });
  });

  it('cambia de tono pero mantiene la velocidad constante', () => {
    const plan = planVoiceDelivery({ transcript: '¡Qué bueno! Jaja' });
    expect(plan.style).toBe('excited');
    expect(plan.speed).toBe(0.5);
  });

  it('conserva el tono anterior en turnos sin señal fuerte', () => {
    const previous = { style: 'excited' as const, speed: 0.5 };
    const plan = planVoiceDelivery({ transcript: 'Contame más' }, previous);
    expect(plan.style).toBe('excited');
    expect(plan.speed).toBe(0.5);
  });

  it('cambia a serio ante una queja sin tocar la velocidad', () => {
    const previous = { style: 'excited' as const, speed: 0.5 };
    const plan = planVoiceDelivery({ transcript: 'Estoy mal, tuve un día de mierda' }, previous);
    expect(plan.style).toBe('serious');
    expect(plan.speed).toBe(0.5);
  });
});
