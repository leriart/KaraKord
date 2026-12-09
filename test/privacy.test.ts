import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';

describe('contenido privado', () => {
  it('no versiona .env, bases de datos ni claves privadas', () => {
    const files = execFileSync('git', ['ls-files'], { encoding: 'utf8', cwd: process.cwd() })
      .split('\n')
      .filter(Boolean);
    expect(
      files.some((file) => /(^|\/)\.env$/.test(file) || /(^|\/)\.env\.(local|production|development|test)$/.test(file)),
    ).toBe(false);
    expect(files.some((file) => /\.(db|sqlite|sqlite3)$/i.test(file))).toBe(false);
    expect(files.some((file) => /(^|\/)secret\.key$/.test(file))).toBe(false);
  });

  it('no contiene claves privadas ni tokens con formato real', () => {
    let hits = '';
    try {
      hits = execFileSync(
        'git',
        [
          'grep',
          '-nI',
          '-E',
          'BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|[MN][A-Za-z0-9]{23}\\.[A-Za-z0-9_-]{6}\\.[A-Za-z0-9_-]{27}',
          '--',
          '.',
          ':!node_modules',
          ':!dist',
        ],
        { encoding: 'utf8', cwd: process.cwd() },
      );
    } catch {
      hits = '';
    }
    expect(hits.trim()).toBe('');
  });
});
