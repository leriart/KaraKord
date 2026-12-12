import type { Db } from './db.js';
import {
  blobToVector,
  cosine,
  vectorToBlob,
  type EmbeddingService,
} from './embeddings.js';
import { newId } from '../util/ids.js';

/**
 * Base de conocimiento del servidor: documentos y normas troceados y
 * vectorizados para que el bot pueda consultarlos.
 *
 * Los trozos viven en `knowledge`; su vector en `embeddings` con
 * owner_type 'knowledge'. La búsqueda es coseno sobre los trozos del servidor.
 */

export interface KnowledgeInput {
  guildId: string;
  title: string;
  text: string;
  source?: string;
}

export interface KnowledgeHit {
  documentId: string;
  title: string;
  source?: string;
  content: string;
  score: number;
}

export interface KnowledgeDocument {
  documentId: string;
  title: string;
  source?: string;
  chunks: number;
  createdAt: number;
}

const MAX_CHUNK_CHARS = 900;

/** Trocea por párrafos sin partir frases a la mitad. */
export function chunkText(text: string, maxChars = MAX_CHUNK_CHARS): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  const paragraphs = clean.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  const push = () => {
    const value = current.trim();
    if (value) chunks.push(value);
    current = '';
  };
  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      push();
      for (let index = 0; index < paragraph.length; index += maxChars) {
        chunks.push(paragraph.slice(index, index + maxChars));
      }
      continue;
    }
    if (current.length + paragraph.length + 2 > maxChars) push();
    current = current ? current + '\n\n' + paragraph : paragraph;
  }
  push();
  return chunks;
}

export class KnowledgeService {
  constructor(
    private readonly db: Db,
    private readonly embeddings: EmbeddingService,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Indexa un documento y devuelve cuántos trozos generó. */
  async addDocument(input: KnowledgeInput): Promise<{ documentId: string; chunks: number }> {
    const title = input.title.trim().slice(0, 200);
    const parts = chunkText(input.text);
    if (!title) throw new Error('el documento necesita un título');
    if (parts.length === 0) throw new Error('el documento está vacío');
    const documentId = newId();
    const createdAt = this.now();
    const insertChunk = this.db.prepare(
      `INSERT INTO knowledge(id, guild_id, document_id, title, source, chunk_index, content, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertEmbedding = this.db.prepare(
      `INSERT OR REPLACE INTO embeddings(owner_type, owner_id, model, dim, vector, updated_at)
       VALUES ('knowledge', ?, ?, ?, ?, ?)`,
    );
    for (const [index, content] of parts.entries()) {
      const id = `${documentId}:${index}`;
      insertChunk.run(
        id,
        input.guildId,
        documentId,
        title,
        input.source?.slice(0, 300) ?? null,
        index,
        content,
        createdAt,
      );
      const embedding = await this.embeddings.embed(`${title}\n${content}`);
      insertEmbedding.run(id, embedding.model, embedding.dim, vectorToBlob(embedding.vector), createdAt);
    }
    return { documentId, chunks: parts.length };
  }

  /** Trozos más parecidos a la consulta, del mismo servidor. */
  async search(guildId: string, query: string, limit = 5): Promise<KnowledgeHit[]> {
    const clean = query.trim();
    if (!clean) return [];
    const rows = this.db
      .prepare(
        `SELECT k.document_id, k.title, k.source, k.content, e.vector, e.dim
           FROM knowledge k
           JOIN embeddings e ON e.owner_type = 'knowledge' AND e.owner_id = k.id
          WHERE k.guild_id = ?`,
      )
      .all(guildId) as Array<{
      document_id: string;
      title: string;
      source: string | null;
      content: string;
      vector: Buffer;
      dim: number;
    }>;
    if (rows.length === 0) return [];
    const embedding = await this.embeddings.embed(clean);
    const queryVector = embedding.vector;
    const scored = rows.map((row) => ({
      documentId: row.document_id,
      title: row.title,
      ...(row.source ? { source: row.source } : {}),
      content: row.content,
      score: cosine(queryVector, blobToVector(row.vector, row.dim)),
    }));
    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(1, Math.min(20, limit)))
      .filter((hit) => hit.score > 0.05);
  }

  list(guildId: string): KnowledgeDocument[] {
    const rows = this.db
      .prepare(
        `SELECT document_id, title, source, COUNT(*) AS chunks, MIN(created_at) AS created_at
           FROM knowledge WHERE guild_id = ?
          GROUP BY document_id, title, source
          ORDER BY created_at DESC`,
      )
      .all(guildId) as Array<{
      document_id: string;
      title: string;
      source: string | null;
      chunks: number;
      created_at: number;
    }>;
    return rows.map((row) => ({
      documentId: row.document_id,
      title: row.title,
      ...(row.source ? { source: row.source } : {}),
      chunks: Number(row.chunks),
      createdAt: Number(row.created_at),
    }));
  }

  remove(documentId: string, guildId?: string): boolean {
    const ids = this.db
      .prepare(
        guildId
          ? 'SELECT id FROM knowledge WHERE document_id = ? AND guild_id = ?'
          : 'SELECT id FROM knowledge WHERE document_id = ?',
      )
      .all(...(guildId ? [documentId, guildId] : [documentId])) as Array<{ id: string }>;
    if (ids.length === 0) return false;
    const removeEmbedding = this.db.prepare(
      `DELETE FROM embeddings WHERE owner_type = 'knowledge' AND owner_id = ?`,
    );
    for (const row of ids) removeEmbedding.run(row.id);
    this.db
      .prepare(
        guildId
          ? 'DELETE FROM knowledge WHERE document_id = ? AND guild_id = ?'
          : 'DELETE FROM knowledge WHERE document_id = ?',
      )
      .run(...(guildId ? [documentId, guildId] : [documentId]));
    return true;
  }
}
