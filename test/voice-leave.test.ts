import { describe, expect, it } from 'vitest';
import { isLeaveRequest } from '../src/voice/manager.js';

describe('isLeaveRequest', () => {
  it('detecta pedidos explícitos de salir', () => {
    expect(isLeaveRequest('No, o sea que ya te puedes desconectar de la llamada.')).toBe(true);
    expect(isLeaveRequest('Kara, salte del VC')).toBe(true);
    expect(isLeaveRequest('Ya te puedes salir')).toBe(true);
  });

  it('no confunde otras peticiones', () => {
    expect(isLeaveRequest('¿Puedes salir a comprar pan?')).toBe(false);
    expect(isLeaveRequest('¿Qué opinas de la llamada?')).toBe(false);
  });
});
