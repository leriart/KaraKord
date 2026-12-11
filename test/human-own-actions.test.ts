import { describe, expect, it } from 'vitest';
import { describeOwnActions } from '../src/human/ownActions.js';

const NOW = 1_800_000_000_000;

describe('acciones propias recientes', () => {
  it('no entrega nada a quien no es admin', () => {
    const text = describeOwnActions({
      now: NOW,
      requesterIsAdmin: false,
      dms: [{ recipient: 'ana', content: 'hola', createdAt: NOW - 60_000 }],
      actions: [],
    });
    expect(text).toBe('');
  });

  it('lista los MD enviados con destinatario y antigüedad', () => {
    const text = describeOwnActions({
      now: NOW,
      requesterIsAdmin: true,
      dms: [{ recipient: 'ana', content: 'Hola, soy yo', createdAt: NOW - 3 * 60_000 }],
      actions: [],
    });
    expect(text).toContain('MD a ana hace 3 min');
    expect(text).toContain('Hola, soy yo');
    expect(text).toContain('no digas que no puedes hacerlo');
  });

  it('incluye acciones del agente salvo el MD ya listado y las fallidas', () => {
    const text = describeOwnActions({
      now: NOW,
      requesterIsAdmin: true,
      dms: [],
      actions: [
        { kind: 'agent.send_dm', status: 'sent', createdAt: NOW - 1000 },
        { kind: 'agent.send_message', status: 'sent', reason: 'aviso', createdAt: NOW - 2 * 3_600_000 },
        { kind: 'agent.send_message', status: 'failed', createdAt: NOW - 1000 },
      ],
    });
    expect(text).toContain('send_message hace 2 h: aviso');
    expect(text).not.toContain('send_dm');
    expect(text.match(/send_message/g)).toHaveLength(1);
  });

  it('queda vacío si no hay nada que contar', () => {
    expect(
      describeOwnActions({ now: NOW, requesterIsAdmin: true, dms: [], actions: [] }),
    ).toBe('');
  });

  it('lista dibujos entregados en las últimas 24 h y omite los antiguos', () => {
    const text = describeOwnActions({
      now: NOW,
      requesterIsAdmin: true,
      dms: [],
      actions: [],
      drawings: [
        {
          prompt: 'un gato astronauta',
          deliveries: [
            { target: 'canal-arte', at: NOW - 30 * 60_000 },
            { target: 'viejo', at: NOW - 5 * 24 * 3_600_000 },
          ],
        },
      ],
    });
    expect(text).toContain('entregado a canal-arte hace 30 min');
    expect(text).not.toContain('viejo');
  });
});

describe('cupo de MD por persona', () => {
  it('una charla larga con alguien no tapa el MD enviado a otra persona', () => {
    const dms = [
      { recipient: 'mili', content: 'Hola Mili, soy Neisa', createdAt: NOW - 90 * 60_000 },
      ...Array.from({ length: 10 }, (_, index) => ({
        recipient: 'diego',
        content: `charla ${index}`,
        createdAt: NOW - (60 - index) * 60_000,
      })),
    ];
    const text = describeOwnActions({ now: NOW, requesterIsAdmin: true, dms, actions: [] });
    expect(text).toContain('MD a mili');
    expect(text).toContain('Hola Mili, soy Neisa');
    expect((text.match(/MD a diego/g) ?? []).length).toBeLessThanOrEqual(2);
  });
});
