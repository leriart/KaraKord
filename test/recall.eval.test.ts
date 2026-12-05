import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { evalFacts, evalPeople, evalQuestions } from './fixtures/memory-eval.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

describe('evaluacion de recall top-5', () => {
  it('acierta al menos el 80% de 50 preguntas etiquetadas', async () => {
    env = createTestEnv();
    env.memory.ensureChannel('c1', 'g1', 'general');
    for (const person of evalPeople) {
      env.memory.ensureUser(person.id, person.name);
    }
    for (const fact of evalFacts) {
      await env.memory.saveFacts(
        fact.person.id,
        [
          {
            predicate: fact.predicate,
            object: fact.object,
            confidence: fact.confidence,
            raw: `${fact.predicate} ${fact.object}`,
          },
        ],
        {
          scope: 'guild',
          channelId: 'c1',
          subjectName: fact.person.name,
        },
      );
    }

    let hits = 0;
    const failures: Array<{ question: string; expected: string; got: string[] }> = [];
    for (const entry of evalQuestions) {
      const result = await env.memory.recall({
        query: entry.question,
        topK: 5,
        minConfidence: 0.3,
        scope: 'guild',
        channelId: 'c1',
        userId: entry.person.id,
      });
      const texts = result.hits.map((hit) => hit.text);
      if (texts.some((text) => text.includes(entry.expected))) hits += 1;
      else failures.push({ question: entry.question, expected: entry.expected, got: texts });
    }

    const accuracy = hits / evalQuestions.length;
    console.log(`recall top-5: ${hits}/${evalQuestions.length} (${(accuracy * 100).toFixed(0)}%)`);
    if (failures.length > 0) console.log('fallos', failures.slice(0, 5));
    expect(accuracy).toBeGreaterThanOrEqual(0.8);
  });
});
