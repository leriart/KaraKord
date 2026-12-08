import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';

const PRIVATE_TERM = Buffer.from('bmVpc2E=', 'base64').toString('utf8');

describe('contenido privado', () => {
  it('el arbol no contiene referencias privadas', () => {
    let hits = '';
    try {
      hits = execFileSync('git', ['grep', '-niI', PRIVATE_TERM, '--', '.', ':!node_modules', ':!dist'], {
        encoding: 'utf8',
        cwd: process.cwd(),
      });
    } catch {
      hits = '';
    }
    expect(hits.trim()).toBe('');
  });
});

