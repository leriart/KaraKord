import { describe, expect, it } from 'vitest';
import { runCommand } from '../src/voice/process.js';

describe('runCommand', () => {
  it('no tumba el proceso si el binario cierra stdin antes de leerlo', async () => {
    const result = await runCommand('sh', ['-c', 'exit 1'], {
      input: 'x'.repeat(200_000),
      timeoutMs: 5_000,
    });
    expect(result.code).toBe(1);
  });

  it('devuelve la salida del binario', async () => {
    const result = await runCommand('sh', ['-c', 'printf hola'], { timeoutMs: 5_000 });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('hola');
  });
});
