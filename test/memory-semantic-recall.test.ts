import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { EmbeddingService } from '../src/memory/embeddings.js';
import { extractFacts } from '../src/memory/facts.js';

let env: TestEnv;
afterEach(() => {
  vi.restoreAllMocks();
  env?.cleanup();
});

describe('recall semántico opcional', () => {
  it('con semantic=false usa texto/FTS y no llama a embeddings', async () => {
    env = createTestEnv();
    env.memory.ensureUser('u1', 'Alex');
    env.memory.ensureChannel('c1', 'g1', 'general');
    await env.memory.saveFacts('u1', extractFacts('me gusta el anime'), {
      scope: 'guild',
      channelId: 'c1',
    });

    const embed = vi.spyOn(EmbeddingService.prototype, 'embed');
    const result = await env.memory.recall({
      query: 'me gusta el anime',
      topK: 5,
      scope: 'guild',
      channelId: 'c1',
      semantic: false,
    });

    expect(result.hits.some((hit) => hit.text.includes('anime'))).toBe(true);
    expect(embed).not.toHaveBeenCalled();
  });

  it('por defecto mantiene la búsqueda semántica', async () => {
    env = createTestEnv();
    env.memory.ensureUser('u1', 'Alex');
    env.memory.ensureChannel('c1', 'g1', 'general');
    await env.memory.saveFacts('u1', extractFacts('me gusta el anime'), {
      scope: 'guild',
      channelId: 'c1',
    });

    const embed = vi.spyOn(EmbeddingService.prototype, 'embed');
    const result = await env.memory.recall({
      query: 'me gusta el anime',
      topK: 5,
      scope: 'guild',
      channelId: 'c1',
    });

    expect(result.hits.some((hit) => hit.text.includes('anime'))).toBe(true);
    expect(embed).toHaveBeenCalled();
  });
});
