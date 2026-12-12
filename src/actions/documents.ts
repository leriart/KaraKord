import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * Extrae el texto de un documento para que el agente pueda leerlo.
 *
 * - PDF: pdftotext (poppler).
 * - DOCX: el XML del zip, sin etiquetas.
 * - TXT, MD, CSV y similares: tal cual.
 *
 * Devuelve siempre un resultado; si no puede, `error` con el motivo.
 */
export interface DocumentText {
  text: string;
  kind: 'pdf' | 'docx' | 'text';
  truncated: boolean;
}

export async function extractDocumentText(
  data: Buffer,
  name: string,
  options: { maxChars?: number } = {},
): Promise<DocumentText | { error: string }> {
  const maxChars = Math.max(500, Math.min(40_000, options.maxChars ?? 6_000));
  const lower = name.toLowerCase();
  const dir = await mkdtemp(join(tmpdir(), 'neisa-doc-'));
  try {
    if (lower.endsWith('.pdf')) {
      const file = join(dir, 'doc.pdf');
      await writeFile(file, data);
      try {
        const { stdout } = await run('pdftotext', ['-layout', file, '-'], {
          maxBuffer: 12 * 1024 * 1024,
        });
        return finish(stdout, 'pdf', maxChars);
      } catch {
        return { error: 'no pude leer el PDF (puede estar escaneado o protegido)' };
      }
    }
    if (lower.endsWith('.docx')) {
      const file = join(dir, 'doc.docx');
      await writeFile(file, data);
      try {
        const { stdout } = await run('unzip', ['-p', file, 'word/document.xml'], {
          maxBuffer: 24 * 1024 * 1024,
        });
        const text = stdout
          .replace(/<w:p[ >]/g, '\n<w:p ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .replace(/[ \t]+\n/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        return finish(text, 'docx', maxChars);
      } catch {
        return { error: 'no pude leer el DOCX' };
      }
    }
    const text = data.toString('utf8');
    if (text.includes('\u0000')) return { error: 'el archivo no parece texto' };
    return finish(text, 'text', maxChars);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function finish(text: string, kind: DocumentText['kind'], maxChars: number): DocumentText {
  const clean = text.replace(/\r\n/g, '\n').trim();
  return {
    text: clean.slice(0, maxChars),
    kind,
    truncated: clean.length > maxChars,
  };
}
