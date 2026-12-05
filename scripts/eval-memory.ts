import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db } from '../src/memory/db.js';
import { EmbeddingService } from '../src/memory/embeddings.js';
import { MemoryStore } from '../src/memory/store.js';
import { evalFacts, evalPeople, evalQuestions } from '../test/fixtures/memory-eval.js';

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'karakord-eval-'));
  const db = new Db(join(dir, 'eval.db'));
  const memory = new MemoryStore(db, new EmbeddingService({ model: 'local-eval', dim: 256 }), {
    timezone: 'UTC',
  });
  memory.ensureChannel('c1', 'g1', 'general');
  for (const person of evalPeople) memory.ensureUser(person.id, person.name);
  for (const fact of evalFacts) {
    await memory.saveFacts(
      fact.person.id,
      [{ predicate: fact.predicate, object: fact.object, confidence: fact.confidence, raw: '' }],
      { scope: 'guild', channelId: 'c1', subjectName: fact.person.name },
    );
  }

  let hits = 0;
  const started = Date.now();
  for (const entry of evalQuestions) {
    const result = await memory.recall({
      query: entry.question,
      topK: 5,
      minConfidence: 0.3,
      scope: 'guild',
      channelId: 'c1',
      userId: entry.person.id,
    });
    if (result.hits.some((hit) => hit.text.includes(entry.expected))) hits += 1;
    else {
      console.log('FALLO', entry.question, '->', result.hits.map((hit) => hit.text));
    }
  }
  const accuracy = (hits / evalQuestions.length) * 100;
  console.log(
    JSON.stringify(
      {
        questions: evalQuestions.length,
        hits,
        accuracy: `${accuracy.toFixed(0)}%`,
        ms: Date.now() - started,
        db: join(dir, 'eval.db'),
      },
      null,
      2,
    ),
  );
  db.close();
  if (accuracy < 80) process.exitCode = 1;
}

void main();
