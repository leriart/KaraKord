import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Borra los directorios temporales que dejan las pruebas para no llenar /tmp. */
export default function setup(): () => void {
  return () => {
    const root = tmpdir();
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('karakord-')) {
        rmSync(join(root, entry.name), { recursive: true, force: true });
      }
    }
  };
}
