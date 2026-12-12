import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

describe('hechos archivados', () => {
  function insertArchived(id: string, text: string) {
    env.db
      .prepare(
        `INSERT INTO facts(id, subject_id, predicate, object, text, confidence, source, scope, created_at, updated_at, archived_at)
         VALUES (?, 'u1', 'gusta', ?, ?, 0.05, 'extraction', 'guild', 1, 1, 2)`,
      )
      .run(id, id, text);
  }

  it('se archivan, se encuentran y se recuperan', () => {
    env = createTestEnv();
    insertArchived('f-cafe', 'A u1 le gusta el cafe');
    insertArchived('f-gato', 'A u1 le gusta su gato');

    const found = env.memory.searchArchived('cafe');
    expect(found.map((fact) => fact.id)).toContain('f-cafe');
    expect(found.map((fact) => fact.id)).not.toContain('f-gato');

    expect(env.memory.restoreArchived('f-cafe')).toBe(true);
    const active = env.memory.listFacts({ userId: 'u1' });
    expect(active.map((fact) => fact.id)).toContain('f-cafe');
    expect(active.map((fact) => fact.id)).not.toContain('f-gato');

    // Ya restaurado, no se vuelve a restaurar.
    expect(env.memory.restoreArchived('f-cafe')).toBe(false);
  });

  it('lo archivado no aparece en la memoria activa', () => {
    env = createTestEnv();
    insertArchived('f-cafe', 'A u1 le gusta el cafe');
    expect(env.memory.listFacts({ userId: 'u1' }).map((fact) => fact.id)).not.toContain('f-cafe');
    expect(
      env.memory.listFacts({ userId: 'u1', includeArchived: true }).map((fact) => fact.id),
    ).toContain('f-cafe');
  });
});
