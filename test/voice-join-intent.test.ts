import { describe, expect, it } from 'vitest';
import { isVoiceJoinRequest } from '../src/handlers/messageCreate.js';

describe('intención de entrar al VC', () => {
  it('detecta pedidos directos en texto', () => {
    expect(isVoiceJoinRequest('Mi niña, puedes entrar al vc?')).toBe(true);
    expect(isVoiceJoinRequest('Asistente, caele al vc')).toBe(true);
    expect(isVoiceJoinRequest('entra al canal de voz, porfa')).toBe(true);
    expect(isVoiceJoinRequest('únite a la llamada')).toBe(true);
  });

  it('no confunde charla normal ni negaciones', () => {
    expect(isVoiceJoinRequest('no quiero que entres al vc')).toBe(false);
    expect(isVoiceJoinRequest('¿cómo estás hoy?')).toBe(false);
    expect(isVoiceJoinRequest('pon música en el canal de voz')).toBe(false);
  });
});
