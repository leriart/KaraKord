import type { Db } from './db.js';

/**
 * Consolidación de memoria (la fase "profunda" del dreaming).
 *
 * Sin modelos y sin inventar: los hechos que no se han tocado en mucho tiempo
 * pierden confianza poco a poco y los que quedan por debajo del suelo se
 * archivan. Lo que el usuario dijo de forma explícita ('user'/'explicit') no se
 * toca nunca.
 */

export interface ConsolidationResult {
  decayed: number;
  pruned: number;
}

const DECAY_AFTER_DAYS = 30;
const DECAY_FACTOR = 0.94;
const MIN_CONFIDENCE = 0.1;
const PRUNE_AFTER_DAYS = 90;
const PRUNE_FLOOR = 0.12;
const PROTECTED_SOURCES = ['user', 'explicit'];

export function consolidateMemory(
  db: Db,
  options: { now?: number; decayAfterDays?: number; pruneAfterDays?: number } = {},
): ConsolidationResult {
  const now = options.now ?? Date.now();
  const decayAfter = now - (options.decayAfterDays ?? DECAY_AFTER_DAYS) * 86_400_000;
  const pruneAfter = now - (options.pruneAfterDays ?? PRUNE_AFTER_DAYS) * 86_400_000;
  const placeholders = PROTECTED_SOURCES.map(() => '?').join(', ');

  const decayed = db
    .prepare(
      `UPDATE facts
          SET confidence = MAX(?, confidence * ?), updated_at = ?
        WHERE updated_at < ?
          AND confidence > ?
          AND source NOT IN (${placeholders})`,
    )
    .run(
      MIN_CONFIDENCE,
      DECAY_FACTOR,
      now,
      decayAfter,
      MIN_CONFIDENCE,
      ...PROTECTED_SOURCES,
    ).changes;

  const weak = db
    .prepare(
      `SELECT id FROM facts
        WHERE confidence <= ?
          AND updated_at < ?
          AND source NOT IN (${placeholders})`,
    )
    .all(PRUNE_FLOOR, pruneAfter, ...PROTECTED_SOURCES) as Array<{ id: string }>;

  // No se borran: se archivan. Se pueden recuperar con search_archived.
  const archive = db.prepare(
    'UPDATE facts SET archived_at = ?, confidence = ? WHERE id = ? AND archived_at IS NULL',
  );
  for (const row of weak) {
    archive.run(now, MIN_CONFIDENCE, row.id);
  }

  return { decayed: Number(decayed), pruned: weak.length };
}
