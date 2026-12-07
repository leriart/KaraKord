import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { loadConfig } from '../src/config.js';
import { Db } from '../src/memory/db.js';
import { EmbeddingService } from '../src/memory/embeddings.js';
import { MemoryStore } from '../src/memory/store.js';

/**
 * Importa la memoria de un agente anterior a la base del bot.
 *
 * - Cada linea util se guarda como hecho con predicado 'memory'.
 * - Cada archivo se guarda como episodio para contexto historico.
 * - Es idempotente: el indice unico evita duplicados.
 *
 * Uso: npx tsx scripts/import-memories.ts [directorio]
 */

const MAX_FACTS = Number(process.env.IMPORT_MAX_FACTS ?? 4000);
const source = process.argv[2];
if (!source) {
  console.error('Uso: npx tsx scripts/import-memories.ts <directorio>');
  process.exit(1);
}
const config = loadConfig();
const db = new Db(config.memoryPath);
const memory = new MemoryStore(db, new EmbeddingService({ model: 'local-import', dim: 256 }), {
  timezone: config.karakord.timezone,
});

const SKIP = /^\s*(#|<!--|\|\s*---|~~~|\/\/)/;
const MIN_LENGTH = 24;

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.startsWith('.')) continue;
    const full = join(dir, entry);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) {
      if (['media', 'tmp', 'state', 'cache', 'node_modules'].includes(entry)) continue;
      walk(full, out);
    } else if (entry.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

function linesOf(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.replace(/^\s*[-*]\s+/, '').trim())
    .filter((line) => line.length >= MIN_LENGTH && !SKIP.test(line));
}

async function main(): Promise<void> {
  const files = [
    join(source, 'MEMORY.md'),
    ...walk(join(source, 'memory')),
    ...walk(join(source, 'wiki')),
  ].filter((file, index, all) => all.indexOf(file) === index);

  let facts = 0;
  let episodes = 0;
  let skipped = 0;

  for (const file of files) {
    const lines = linesOf(file);
    const rel = relative(source, file);
    const day = 'legacy:' + rel.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 120);

    for (const line of lines) {
      if (facts >= MAX_FACTS) {
        skipped += 1;
        continue;
      }
      await memory.saveFacts(
        config.identity.name,
        [{ predicate: 'memory', object: line.slice(0, 1000), confidence: 0.9, raw: line }],
        { scope: 'guild', source: 'legacy-migration', subjectName: config.identity.name },
      );
      facts += 1;
    }

    const content = readFileSync(file, 'utf8').trim();
    if (content.length > 0) {
      memory.saveEpisode({
        channelId: 'legacy:kara',
        guildId: undefined,
        day,
        summary: rel + '\n\n' + content.slice(0, 20_000),
        topics: ['kara', 'legacy', 'migracion'],
        messageCount: lines.length,
      });
      episodes += 1;
    }
    console.log('importado', rel, 'lineas', lines.length);
  }

  console.log(
    JSON.stringify({ source, files: files.length, facts, episodes, skipped, db: config.memoryPath }, null, 2),
  );
  db.close();
}

void main();
