import { describe, expect, it } from 'vitest';
import { Db } from '../src/memory/db.js';
import { consolidateMemory } from '../src/memory/dreaming.js';

const DAY = 86_400_000;

function insertFact(
  db: Db,
  id: string,
  input: { confidence: number; source: string; updatedAt: number },
) {
  db.prepare(
    `INSERT INTO facts(id, subject_id, predicate, object, text, confidence, source, scope, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'guild', ?, ?)`,
  ).run(
    id,
    'u1',
    'gusta',
    id,
    `A u1 le gusta ${id}`,
    input.confidence,
    input.source,
    input.updatedAt,
    input.updatedAt,
  );
}

describe('consolidación de memoria', () => {
  it('baja la confianza de lo viejo pero no toca lo que dijo el usuario', () => {
    const db = new Db(':memory:');
    const now = 1_800_000_000_000;
    insertFact(db, 'f-viejo', { confidence: 0.8, source: 'extraction', updatedAt: now - 40 * DAY });
    insertFact(db, 'f-usuario', { confidence: 0.8, source: 'user', updatedAt: now - 400 * DAY });
    insertFact(db, 'f-nuevo', { confidence: 0.8, source: 'extraction', updatedAt: now - DAY });

    const result = consolidateMemory(db, { now, decayAfterDays: 30, pruneAfterDays: 90 });
    const rows = db.prepare('SELECT id, confidence FROM facts ORDER BY id').all() as Array<{
      id: string;
      confidence: number;
    }>;
    const byId = new Map(rows.map((row) => [row.id, row.confidence]));
    expect(result.decayed).toBe(1);
    expect(byId.get('f-viejo')).toBeLessThan(0.8);
    expect(byId.get('f-usuario')).toBe(0.8);
    expect(byId.get('f-nuevo')).toBe(0.8);
  });

  it('archiva los hechos que se quedaron sin fuerza', () => {
    const db = new Db(':memory:');
    const now = 1_800_000_000_000;
    insertFact(db, 'f-debil', { confidence: 0.1, source: 'extraction', updatedAt: now - 200 * DAY });
    insertFact(db, 'f-fuerte', { confidence: 0.9, source: 'extraction', updatedAt: now - 200 * DAY });
    const result = consolidateMemory(db, { now });
    expect(result.pruned).toBe(1);
    const rows = db
      .prepare('SELECT id, archived_at FROM facts')
      .all() as Array<{ id: string; archived_at: number | null }>;
    const debil = rows.find((row) => row.id === 'f-debil');
    const fuerte = rows.find((row) => row.id === 'f-fuerte');
    // Se archiva, no se borra: queda recuperable.
    expect(debil?.archived_at).toBeTruthy();
    expect(fuerte?.archived_at).toBeNull();
  });
});
