import { config } from '../src/config.js';
import { Db } from '../src/memory/db.js';
import { backupDatabase } from '../src/observability/backup.js';

async function main(): Promise<void> {
  const db = new Db(config.memoryPath, { backupDir: config.backupDir });
  try {
    const path = await backupDatabase(db, config.backupDir, config.backupKeep);
    console.log(JSON.stringify({ ok: true, path, keep: config.backupKeep }, null, 2));
  } finally {
    db.close();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
