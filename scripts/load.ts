import { statSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db } from '../src/memory/db.js';
import { EmbeddingService } from '../src/memory/embeddings.js';
import { MemoryStore } from '../src/memory/store.js';
import { extractFacts } from '../src/memory/facts.js';
import { FakeBrain } from '../test/helpers/fakeBrain.js';

interface Options {
  seconds: number;
  messagesPerMinute: number;
}

function readOptions(): Options {
  const args = process.argv.slice(2);
  const get = (name: string): string | undefined => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
  };
  return {
    seconds: Number(get('seconds') ?? process.env.LOAD_SECONDS ?? 20),
    messagesPerMinute: Number(get('rate') ?? process.env.LOAD_RATE ?? 100),
  };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

async function main(): Promise<void> {
  const options = readOptions();
  const dir = mkdtempSync(join(tmpdir(), 'karakord-load-'));
  const dbPath = join(dir, 'load.db');
  const db = new Db(dbPath);
  const memory = new MemoryStore(db, new EmbeddingService({ model: 'local', dim: 256 }), { timezone: 'UTC' });
  const brain = new FakeBrain('Respuesta de carga.');
  memory.ensureChannel('c1', 'g1', 'general');
  memory.ensureUser('u1', 'cargador');
  const latencies: number[] = [];
  let errors = 0;
  let decisions = 0;
  const interval = 60_000 / Math.max(1, options.messagesPerMinute);
  const deadline = Date.now() + options.seconds * 1_000;
  let index = 0;

  while (Date.now() < deadline) {
    const started = Date.now();
    try {
      const content = index % 7 === 0 ? 'karakord, que opinas del minecraft?' : `mensaje de carga ${index}`;
      const shouldReply = index % 7 === 0 || index % 11 === 0;
      decisions += 1;
      const id = `load-${index}`;
      memory.recordMessage({
        id,
        channelId: 'c1',
        guildId: 'g1',
        userId: 'u1',
        authorName: 'cargador',
        role: 'user',
        content,
      });
      if (index % 9 === 0) {
        await memory.saveFacts('u1', extractFacts(content), {
          scope: 'guild',
          channelId: 'c1',
          subjectName: 'cargador',
        });
      }
      if (shouldReply) {
        await brain.chat({
          sessionKey: 'karakord:load',
          messages: [{ role: 'user', content }],
        });
      }
      if (index % 5 === 0) {
        await memory.recall({ query: content, topK: 5, scope: 'guild', channelId: 'c1' });
      }
      latencies.push(Date.now() - started);
    } catch (error) {
      errors += 1;
      console.error(error);
    }
    index += 1;
    const wait = Math.max(0, interval - (Date.now() - started));
    await new Promise((resolve) => setTimeout(resolve, wait));
  }

  const report = {
    ok: errors === 0,
    seconds: options.seconds,
    ratePerMinute: options.messagesPerMinute,
    messages: decisions,
    errors,
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    p99Ms: percentile(latencies, 0.99),
    rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    dbKb: Math.round(statSync(dbPath).size / 1024),
  };
  console.log(JSON.stringify(report, null, 2));
  db.close();
  if (errors > 0) process.exitCode = 1;
}

void main();
