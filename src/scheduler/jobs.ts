import { newId } from '../util/ids.js';
import type { Db } from '../memory/db.js';

export interface JobRecord {
  id: string;
  type: string;
  runAt: number;
  payload: Record<string, unknown>;
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
  attempts: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

interface JobRow {
  id: string;
  type: string;
  run_at: number;
  payload: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export class JobsRepo {
  constructor(private readonly db: Db) {}

  add(options: {
    type: string;
    runAt: number;
    payload?: Record<string, unknown>;
    key?: string;
    maxAttempts?: number;
  }): JobRecord {
    const now = Date.now();
    const payload = { ...(options.payload ?? {}), ...(options.key ? { key: options.key } : {}) };
    const existing = options.key
      ? (this.db
          .prepare(
            "SELECT * FROM jobs WHERE type = ? AND json_extract(payload, '$.key') = ? AND status IN ('pending','running') LIMIT 1",
          )
          .get(options.type, options.key) as JobRow | undefined)
      : undefined;
    if (existing) {
      this.db
        .prepare('UPDATE jobs SET run_at = ?, payload = ?, updated_at = ? WHERE id = ?')
        .run(options.runAt, JSON.stringify(payload), now, existing.id);
      return this.get(existing.id) as JobRecord;
    }

    const id = newId('job');
    this.db
      .prepare(
        `INSERT INTO jobs(id, type, run_at, payload, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(id, options.type, options.runAt, JSON.stringify(payload), now, now);
    // Si otro proceso inserto la misma clave, se devuelve esa fila.
    if (options.key) {
      const row = this.db
        .prepare(
          "SELECT * FROM jobs WHERE type = ? AND json_extract(payload, '$.key') = ? AND status IN ('pending','running') ORDER BY created_at DESC LIMIT 1",
        )
        .get(options.type, options.key) as JobRow | undefined;
      if (row) return mapJob(row);
    }
    return this.get(id) as JobRecord;
  }

  get(id: string): JobRecord | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined;
    return row ? mapJob(row) : null;
  }

  due(now = Date.now(), limit = 20): JobRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM jobs WHERE status = 'pending' AND run_at <= ? ORDER BY run_at LIMIT ?")
      .all(now, limit) as JobRow[];
    return rows.map(mapJob);
  }

  /**
   * Recupera TODOS los jobs que quedaron 'running'. Se llama una sola vez al
   * arrancar el scheduler: en este proceso todavía no hay handlers en vuelo,
   * así que cualquier fila 'running' es de una ejecución anterior que murió
   * antes de completarse. Sin esto, un cierre duro en los primeros minutos del
   * claim dejaba el job atascado para siempre.
   */
  requeueRunning(): number {
    const result = this.db
      .prepare("UPDATE jobs SET status = 'pending', updated_at = ? WHERE status = 'running'")
      .run(Date.now());
    return result.changes;
  }

  /**
   * Recupera jobs 'running' que llevan demasiado tiempo sin actualizarse, para
   * la recuperación periódica en caliente. El umbral evita tocar handlers que
   * siguen vivos dentro del timeout normal.
   */
  requeueStaleRunning(olderThanMs = 10 * 60_000): number {
    const now = Date.now();
    const cutoff = now - Math.max(60_000, olderThanMs);
    const result = this.db
      .prepare(
        "UPDATE jobs SET status = 'pending', updated_at = ? WHERE status = 'running' AND updated_at < ?",
      )
      .run(now, cutoff);
    return result.changes;
  }

  claim(id: string): JobRecord | null {
    const now = Date.now();
    const result = this.db
      .prepare("UPDATE jobs SET status = 'running', updated_at = ? WHERE id = ? AND status = 'pending'")
      .run(now, id);
    if (result.changes === 0) return null;
    return this.get(id);
  }

  complete(id: string): void {
    this.db
      .prepare(
        "UPDATE jobs SET status = 'done', last_error = NULL, updated_at = ? WHERE id = ? AND status = 'running'",
      )
      .run(Date.now(), id);
  }

  fail(id: string, error: string, options: { maxAttempts?: number; retryAt?: number } = {}): void {
    const job = this.get(id);
    if (!job || job.status !== 'running') return;
    const attempts = job.attempts + 1;
    const maxAttempts = options.maxAttempts ?? 3;
    const now = Date.now();
    if (attempts >= maxAttempts) {
      this.db
        .prepare("UPDATE jobs SET status = 'failed', attempts = ?, last_error = ?, updated_at = ? WHERE id = ?")
        .run(attempts, error.slice(0, 1_000), now, id);
      return;
    }
    const retryAt = options.retryAt ?? now + Math.min(60_000, 2 ** attempts * 5_000);
    this.db
      .prepare(
        "UPDATE jobs SET status = 'pending', attempts = ?, last_error = ?, run_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(attempts, error.slice(0, 1_000), retryAt, now, id);
  }

  cancel(id: string): boolean {
    return (
      this.db
        .prepare("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('pending','running')")
        .run(Date.now(), id).changes > 0
    );
  }

  list(options: { status?: string; limit?: number } = {}): JobRecord[] {
    const rows = options.status
      ? (this.db
          .prepare('SELECT * FROM jobs WHERE status = ? ORDER BY run_at LIMIT ?')
          .all(options.status, options.limit ?? 100) as JobRow[])
      : (this.db
          .prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?')
          .all(options.limit ?? 100) as JobRow[]);
    return rows.map(mapJob);
  }
}

function mapJob(row: JobRow): JobRecord {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.payload) as unknown;
    if (typeof parsed === 'object' && parsed !== null) payload = parsed as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return {
    id: row.id,
    type: row.type,
    runAt: row.run_at,
    payload,
    status: row.status as JobRecord['status'],
    attempts: row.attempts,
    lastError: row.last_error ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
