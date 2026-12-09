import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatRecallContext } from '../src/memory/store.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
beforeEach(() => {
  env = createTestEnv();
});
afterEach(() => env.cleanup());

describe('recall: el mensaje actual no es un recuerdo', () => {
  it('excluye el mensaje que se está contestando y su ráfaga', async () => {
    env.memory.ensureUser('u1', 'Alex', 'Alex');
    env.memory.ensureChannel('c1', 'g1', 'general');
    for (const [id, content] of [
      ['m1', 'oye, quieres jugar ajedrez conmigo'],
      ['m2', 'quieres jugar ajedrez o no'],
    ] as const) {
      env.memory.recordMessage({
        id,
        channelId: 'c1',
        guildId: 'g1',
        userId: 'u1',
        authorName: 'Alex',
        role: 'user',
        content,
      });
    }
    const query = { query: 'quieres jugar ajedrez', scope: 'guild' as const, channelId: 'c1', guildId: 'g1', userId: 'u1' };

    const all = await env.memory.recall(query);
    expect(all.hits.filter((hit) => hit.kind === 'message').map((hit) => hit.id).sort()).toEqual(['m1', 'm2']);

    const withoutCurrent = await env.memory.recall({ ...query, excludeMessageIds: ['m2'] });
    expect(withoutCurrent.hits.filter((hit) => hit.kind === 'message').map((hit) => hit.id)).toEqual(['m1']);

    const withoutBurst = await env.memory.recall({ ...query, excludeMessageIds: ['m1', 'm2'] });
    expect(withoutBurst.hits.filter((hit) => hit.kind === 'message')).toHaveLength(0);
  });

  it('pone fecha a los mensajes recuperados', () => {
    const text = formatRecallContext([
      {
        kind: 'message',
        id: 'm1',
        text: 'Alex: hola',
        score: 0.5,
        confidence: 0.5,
        scope: 'guild',
        createdAt: Date.UTC(2026, 0, 2, 3, 4),
      },
    ]);
    expect(text).toContain('del 2026-01-02 03:04 UTC');
  });
});
