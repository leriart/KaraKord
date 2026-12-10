import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from '../memory/db.js';

export async function backupDatabase(
  db: Db,
  dir: string,
  keep = 7,
  now = new Date(),
): Promise<string> {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const target = join(dir, `karakord-${stamp}.db`);
  await db.backup(target);
  await pruneBackups(dir, keep);
  return target;
}

export async function pruneBackups(dir: string, keep: number): Promise<number> {
  try {
    const files = (await readdir(dir))
      .filter((file) => file.startsWith('karakord-') && file.endsWith('.db'))
      .sort()
      .reverse();
    // Nunca borres la copia recién creada: con keep=0 la retención se queda
    // en 1. Los nombres son ISO, así que el orden lexicográfico es temporal.
    const limit = Math.max(1, Math.floor(keep));
    let removed = 0;
    for (const file of files.slice(limit)) {
      await rm(join(dir, file), { force: true });
      removed += 1;
    }
    return removed;
  } catch {
    return 0;
  }
}
