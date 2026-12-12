import { describe, expect, it } from 'vitest';
import { extractDocumentText } from '../src/actions/documents.js';

describe('lectura de documentos', () => {
  it('lee un txt tal cual', async () => {
    const result = await extractDocumentText(Buffer.from('Hola, esto es una nota.'), 'nota.txt');
    expect('error' in result).toBe(false);
    if ('error' in result) return;
    expect(result.kind).toBe('text');
    expect(result.text).toBe('Hola, esto es una nota.');
  });

  it('recorta al máximo pedido y lo marca', async () => {
    const result = await extractDocumentText(Buffer.from('a'.repeat(2000)), 'largo.md', {
      maxChars: 500,
    });
    if ('error' in result) throw new Error(result.error);
    expect(result.text.length).toBe(500);
    expect(result.truncated).toBe(true);
  });

  it('rechaza un binario que no es texto', async () => {
    const result = await extractDocumentText(Buffer.from([0x00, 0x01, 0x02, 0x00]), 'raro.bin');
    expect('error' in result).toBe(true);
  });
});
