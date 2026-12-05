import { loadConfig } from '../src/config.js';
import { Db } from '../src/memory/db.js';
import { EmbeddingService } from '../src/memory/embeddings.js';
import { MemoryStore } from '../src/memory/store.js';

/** Recalcula los embeddings de todos los hechos con el modelo configurado. */
async function main(): Promise<void> {
  const config = loadConfig();
  const db = new Db(config.memoryPath);
  const embeddings = new EmbeddingService({
    url: config.embeddings.url,
    model: config.embeddings.model,
    token: config.embeddings.token,
    dim: config.embeddings.dim,
  });
  const memory = new MemoryStore(db, embeddings, { timezone: config.karakord.timezone });
  const rows = db.prepare('SELECT id, text FROM facts').all() as Array<{ id: string; text: string }>;
  let done = 0;
  for (const row of rows) {
    await memory.indexText('fact', row.id, row.text);
    done += 1;
    if (done % 250 === 0) console.log('reindexados', done, '/', rows.length);
  }
  console.log(JSON.stringify({ facts: rows.length, model: config.embeddings.model, dim: config.embeddings.dim, done }));
  db.close();
}

void main();
