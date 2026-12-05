import { statSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db } from '../src/memory/db.js';
import { EmbeddingService } from '../src/memory/embeddings.js';
import { MemoryStore } from '../src/memory/store.js';
import { extractFacts } from '../src/memory/facts.js';
import { FakeBrain } from '../test/helpers/fakeBrain.js';

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

async function main(): Promise<void> {
  const seconds = Number(arg('seconds', process.env.SOAK_SECONDS ?? '30'));
  const rate = Number(arg('rate', process.env.SOAK_RATE ?? '100'));
  const dir = mkdtempSync(join(tmpdir(), 'karakord-soak-'));
  const dbPath = join(dir, 'soak.db');
  const db = new Db(dbPath);
  const memory = new MemoryStore(db, new EmbeddingService({ model: 'local', dim: 128 }), { timezone: 'UTC' });
  const brain = new FakeBrain('Soak response.');
  memory.ensureChannel('c1', 'g1', 'general');
  memory.ensureUser('u1', 'soak');
  const rssStart = process.memoryUsage().rss;
  const latencies: number[] = [];
  let errors = 0;
  let messages = 0;
  const interval = 60_000 / Math.max(1, rate);
  const deadline = Date.now() + seconds * 1_000;
  let index = 0;

  while (Date.now() < deadline) {
    const started = Date.now();
    try {
      const content = index % 13 === 0 ? 'karakord, me gusta el anime y vivo en CDMX' : `soak ${index}`;
      const shouldReply = index % 13 === 0 || index % 17 === 0;
      memory.recordMessage({
        id: `soak-${index}`,
        channelId: 'c1',
        guildId: 'g1',
        userId: 'u1',
        authorName: 'soak',
        role: 'user',
        content,
      });
      if (index % 11 === 0) {
        await memory.saveFacts('u1', extractFacts(content), {
          scope: 'guild',
          channelId: 'c1',
          subjectName: 'soak',
        });
      }
      if (shouldReply) {
        await brain.chat({ sessionKey: 'karakord:soak', messages: [{ role: 'user', content }] });
      }
      if (index % 3 === 0) {
        await memory.recall({ query: content, topK: 3, scope: 'guild', channelId: 'c1' });
      }
      if (index % 500 === 0) memory.prune(180);
      messages += 1;
      latencies.push(Date.now() - started);
    } catch (error) {
      errors += 1;
      console.error(error);
    }
    index += 1;
    const wait = Math.max(0, interval - (Date.now() - started));
    await new Promise((resolve) => setTimeout(resolve, wait));
  }

  const rssEnd = process.memoryUsage().rss;
  const report = {
    ok: errors === 0,
    seconds,
    ratePerMinute: rate,
    messages,
    errors,
    p95Ms: percentile(latencies, 0.95),
    rssStartMb: Math.round(rssStart / 1024 / 1024),
    rssEndMb: Math.round(rssEnd / 1024 / 1024),
    rssGrowthMb: Math.round(((rssEnd - rssStart) / 1024 / 1024) * 10) / 10,
    dbKb: Math.round(statSync(dbPath).size / 1024),
    facts: memory.stats().facts,
    note: 'Para el soak de 24 h: npm run soak -- --seconds 86400',
  };
  console.log(JSON.stringify(report, null, 2));
  db.close();
  if (errors > 0) process.exitCode = 1;
}

void main();
