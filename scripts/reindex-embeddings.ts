import { loadConfig } from '../src/config.js';
import { Db } from '../src/memory/db.js';
import { EmbeddingService } from '../src/memory/embeddings.js';
import { MemoryStore } from '../src/memory/store.js';

/**
 * Rellena los embeddings que falten (mensajes, hechos y episodios) sin tocar
 * los que ya existen. Útil tras migrar datos o cambiar de modelo.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const db = new Db(config.memoryPath);
  const embeddings = new EmbeddingService({
    url: config.embeddings.url,
    model: config.embeddings.model,
    token: config.embeddings.token,
    dim: config.embeddings.dim,
  });
  const memory = new MemoryStore(db, embeddings, {
    socialChannels: config.karakord.socialChannels,
    ignoredChannels: config.karakord.ignoredChannels,
    timezone: config.karakord.timezone,
  });

  const jobs: Array<{ owner: 'message' | 'fact' | 'episode'; sql: string }> = [
    {
      owner: 'message',
      sql: "SELECT id, content AS text FROM messages WHERE content <> '' AND id NOT IN (SELECT owner_id FROM embeddings WHERE owner_type='message')",
    },
    {
      owner: 'fact',
      sql: "SELECT id, text FROM facts WHERE expires_at IS NULL AND id NOT IN (SELECT owner_id FROM embeddings WHERE owner_type='fact')",
    },
    {
      owner: 'episode',
      sql: "SELECT id, summary AS text FROM episodes WHERE id NOT IN (SELECT owner_id FROM embeddings WHERE owner_type='episode')",
    },
  ];

  const summary: Record<string, number> = {};
  for (const job of jobs) {
    const rows = db.prepare(job.sql).all() as Array<{ id: string; text: string }>;
    let done = 0;
    for (const row of rows) {
      try {
        await memory.indexText(job.owner, row.id, row.text);
        done += 1;
      } catch (error) {
        console.error('fallo', job.owner, row.id, String(error).slice(0, 120));
      }
      if (done % 100 === 0) console.log(job.owner, done, '/', rows.length);
    }
    summary[job.owner] = done;
  }
  console.log(JSON.stringify({ model: config.embeddings.model, dim: config.embeddings.dim, ...summary }));
  db.close();
}

void main();

