import { chmodSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveKey } from '../src/security/secrets.js';

describe('clave de secretos', () => {
  it('corrige permisos laxos de una clave existente', () => {
    const dir = mkdtempSync(join(tmpdir(), 'karakord-secret-'));
    const path = join(dir, 'secret.key');
    writeFileSync(path, Buffer.alloc(32, 7));
    chmodSync(path, 0o644);
    const key = deriveKey(undefined, path);
    expect(key).toHaveLength(32);
    expect(statSync(path).mode & 0o077).toBe(0);
  });
});
