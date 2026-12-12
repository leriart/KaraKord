import { describe, expect, it } from 'vitest';
import { nsfwDeliveryIssue } from '../src/security/nsfwDelivery.js';

const CH = '1483489952086888451';

describe('entrega de dibujos adultos', () => {
  it('permite por MD: va a una persona concreta', () => {
    expect(nsfwDeliveryIssue({ isDm: true, nsfwChannels: [] })).toBeNull();
  });

  it('rechaza un canal que no está en la lista', () => {
    const issue = nsfwDeliveryIssue({
      isDm: false,
      channelId: CH,
      channelIsNsfw: true,
      nsfwChannels: [],
    });
    expect(issue).toMatch(/no está autorizado/);
  });

  it('rechaza un canal autorizado pero sin marcar 18+ en Discord', () => {
    const issue = nsfwDeliveryIssue({
      isDm: false,
      channelId: CH,
      channelIsNsfw: false,
      nsfwChannels: [CH],
    });
    expect(issue).toMatch(/18\+/);
  });

  it('permite el canal autorizado y marcado 18+', () => {
    expect(
      nsfwDeliveryIssue({
        isDm: false,
        channelId: CH,
        channelIsNsfw: true,
        nsfwChannels: [CH],
      }),
    ).toBeNull();
  });

  it('sin datos del flag de Discord no bloquea (la lista ya autorizó)', () => {
    expect(
      nsfwDeliveryIssue({ isDm: false, channelId: CH, nsfwChannels: [CH] }),
    ).toBeNull();
  });
});
