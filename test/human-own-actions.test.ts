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
});
