import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runSandboxed } from '../src/capabilities/sandbox.js';

const tempDir = mkdtempSync(join(tmpdir(), 'karakord-sandbox-'));
afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

describe('sandbox de capacidades', () => {
  it('ejecuta codigo puro con input, output, console y utilidades', async () => {
    const result = await runSandboxed(
      'output.value = utils.round(input.x * 2.5, 1); console.log("ignorado");',
      { x: 2 },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toEqual({ value: 5 });
  });

  it('permite declarar variables locales input/output sin chocar con los globals', async () => {
    const result = await runSandboxed(
      'const input = { x: 5 }; const output = { value: input.x + 1 }; return output;',
      { x: 1 },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toEqual({ value: 6 });
  });

  it('compila el codigo como cuerpo de funcion, sin interpolar strings', async () => {
    const marker = join(tempDir, 'escape.txt');
    const payload = `}); require("node:fs").writeFileSync(${JSON.stringify(marker)}, "escaped"); (async()=>{`;
    const result = await runSandboxed(payload, {});
    expect(result.ok).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(result.error).toMatch(/SyntaxError|Unexpected|Invalid|compil/i);
  });

  it('no expone require, process, globalThis, module, Buffer, fetch ni timers', async () => {
    const result = await runSandboxed(
      [
        'return {',
        '  require: typeof require,',
        '  process: typeof process,',
        '  globalThis: typeof globalThis,',
        '  module: typeof module,',
        '  buffer: typeof Buffer,',
        '  fetch: typeof fetch,',
        '  setTimeout: typeof setTimeout,',
        '  karakordFn: typeof __karakordFn,',
        '  karakordInput: typeof __karakordInput,',
        '  processFromThis: (function () { return typeof this.process; })(),',
        '  globalThisFromThis: (function () { return typeof this.globalThis; })(),',
        '};',
      ].join('\n'),
      {},
    );
    expect(result.ok).toBe(true);
    expect(result.output).toEqual({
      require: 'undefined',
      process: 'undefined',
      globalThis: 'undefined',
      module: 'undefined',
      buffer: 'undefined',
      fetch: 'undefined',
      setTimeout: 'undefined',
      karakordFn: 'undefined',
      karakordInput: 'undefined',
      processFromThis: 'undefined',
      globalThisFromThis: 'undefined',
    });
  });

  it('falla de forma controlada ante process.exit', async () => {
    const result = await runSandboxed('process.exit(0); return { ok: true };', {});
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/process|undefined|not a function/i);
  });

  it('falla de forma controlada al acceder a globalThis.process', async () => {
    const result = await runSandboxed('return globalThis.process;', {});
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/globalThis|undefined/i);
  });

  it('no permite require ni acceso a filesystem', async () => {
    const result = await runSandboxed(
      'return require("node:fs").readFileSync("/etc/passwd", "utf8");',
      {},
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/require|undefined|not a function/i);
    expect(String(result.output ?? '')).not.toContain('root:');
  });

  it('no permite import dinamico', async () => {
    const result = await runSandboxed('return import("node:fs");', {});
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/import|dynamic|callback|not a function/i);
  });

  it('no permite acceso a red', async () => {
    const result = await runSandboxed('return fetch("http://127.0.0.1:9/");', {});
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/fetch|undefined|not a function/i);
  });

  it('bloquea escapes por constructor y eval', async () => {
    const constructorEscape = await runSandboxed(
      'return ({}).constructor.constructor("return process")();',
      {},
    );
    expect(constructorEscape.ok).toBe(false);
    expect(constructorEscape.error).toMatch(/EvalError|Code generation|prohibid/i);

    const evalEscape = await runSandboxed('return eval("1 + 1");', {});
    expect(evalEscape.ok).toBe(false);
    expect(evalEscape.error).toMatch(/EvalError|Code generation|prohibid/i);

    const asyncConstructor = await runSandboxed(
      'return (async function () {}).constructor("return process")();',
      {},
    );
    expect(asyncConstructor.ok).toBe(false);
    expect(asyncConstructor.error).toMatch(/EvalError|Code generation|prohibid/i);
  });

  it('mantiene la entrada en el realm aislado y sin host en this', async () => {
    const result = await runSandboxed(
      [
        'let constructorError = null;',
        'try { input.constructor.constructor("return process")(); } catch (error) { constructorError = error.name; }',
        'return {',
        '  sameRealm: Object.getPrototypeOf(input) === Object.prototype,',
        '  constructorError,',
        '  thisConstructor: typeof this.constructor,',
        '};',
      ].join('\n'),
      { x: 1 },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toEqual({
      sameRealm: true,
      constructorError: 'EvalError',
      thisConstructor: 'undefined',
    });
  });

  it('corta tambien bucles asincronos con el timeout duro del worker', async () => {
    const result = await runSandboxed(
      'return (async () => { while (true) { await Promise.resolve(); } })();',
      {},
      { timeoutMs: 100 },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Timeout|tiempo|termin/i);
  });

  it('limita el tamano de la salida', async () => {
    const result = await runSandboxed('return "x".repeat(100001);', {});
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/salida|100000/i);
  });
});
