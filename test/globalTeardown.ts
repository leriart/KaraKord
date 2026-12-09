import { readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STALE_MS = 5 * 60_000;

/**
 * Borra los directorios temporales viejos que dejan las pruebas para no llenar
 * /tmp. Solo toca los que llevan minutos sin usarse, para no romper otra
 * ejecución que esté corriendo en paralelo.
 */
export default function setup(): () => void {
  const sweep = (): void => {
    const root = tmpdir();
    const now = Date.now();
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('karakord-')) continue;
      const path = join(root, entry.name);
      try {
        if (now - statSync(path).mtimeMs > STALE_MS) rmSync(path, { recursive: true, force: true });
      } catch {
        // otro proceso lo borró primero
      }
    }
  };
  sweep();
  return sweep;
}
