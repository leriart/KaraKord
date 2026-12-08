import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe('consolidación de hechos', () => {
  it('expira duplicados conservando el más reciente', async () => {
    env = createTestEnv();
    const now = Date.now();
    await env.memory.saveFacts(
      'u1',
      [{ predicate: 'likes', object: 'café', confidence: 0.9, raw: '' }],
      { scope: 'guild', channelId: 'c1', now: now - 90_000, subjectName: 'Alex' },
    );
    await env.memory.saveFacts(
      'u1',
      [{ predicate: 'likes', object: 'café', confidence: 0.9, raw: '' }],
      { scope: 'guild', channelId: 'c2', now, subjectName: 'Alex' },
    );

    const result = env.memory.consolidateFacts(now);
    expect(result.duplicates).toBe(1);

    const facts = env.memory.listFacts({ userId: 'u1', includeExpired: false });
    expect(facts.filter((fact) => fact.object === 'café')).toHaveLength(1);
  });

  it('expira hechos viejos de baja confianza', async () => {
    env = createTestEnv();
    const now = Date.now();
    const old = now - 90 * 24 * 60 * 60_000;
    await env.memory.saveFacts(
      'u2',
      [{ predicate: 'note', object: 'algo dudoso', confidence: 0.2, raw: '' }],
      { scope: 'user', now: old, subjectName: 'Sam' },
    );

    const result = env.memory.consolidateFacts(now);
    expect(result.stale).toBeGreaterThanOrEqual(1);
    expect(env.memory.listFacts({ userId: 'u2', includeExpired: false })).toHaveLength(0);
  });
});

