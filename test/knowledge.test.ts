import { describe, expect, it } from 'vitest';
import { Db } from '../src/memory/db.js';
import { EmbeddingService } from '../src/memory/embeddings.js';
import { KnowledgeService, chunkText } from '../src/memory/knowledge.js';

function build() {
  const db = new Db(':memory:');
  const embeddings = new EmbeddingService({ url: '', model: 'local', dim: 256 });
  return new KnowledgeService(db, embeddings);
}

describe('base de conocimiento', () => {
  it('trocea por párrafos sin pasarse del máximo', () => {
    const chunks = chunkText('Primer párrafo.\n\nSegundo párrafo.\n\nTercero.', 30);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 30)).toBe(true);
  });

  it('indexa un documento y lo encuentra por significado', async () => {
    const knowledge = build();
    const added = await knowledge.addDocument({
      guildId: 'g1',
      title: 'Normas de la comunidad',
      text: 'No se permite spam ni publicidad.\n\nUsa el canal correcto para cada tema.',
    });
    expect(added.chunks).toBeGreaterThan(0);
    const hits = await knowledge.search('g1', '¿puedo mandar publicidad?');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.title).toBe('Normas de la comunidad');
  });

  it('no mezcla servidores', async () => {
    const knowledge = build();
    await knowledge.addDocument({ guildId: 'g1', title: 'A', text: 'contenido sobre gatos' });
    expect(await knowledge.search('g2', 'gatos')).toEqual([]);
  });

  it('lista y borra documentos', async () => {
    const knowledge = build();
    const added = await knowledge.addDocument({ guildId: 'g1', title: 'Guía', text: 'algo útil' });
    expect(knowledge.list('g1').map((doc) => doc.documentId)).toEqual([added.documentId]);
    expect(knowledge.remove(added.documentId, 'g1')).toBe(true);
    expect(knowledge.list('g1')).toEqual([]);
    expect(await knowledge.search('g1', 'algo útil')).toEqual([]);
  });
});
