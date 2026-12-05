import { Worker } from 'node:worker_threads';

/**
 * Sandbox para codigo de capacidades generadas.
 *
 * Aisla el codigo en un worker con limites de memoria, sin require/process/fetch
 * en el contexto vm y con timeout duro. No es una frontera de seguridad
 * perfecta (Node no ofrece sandbox de red nativo), por eso solo se ejecuta
 * codigo aprobado por un owner/admin y con permisos declarados.
 */

export interface SandboxResult {
  ok: boolean;
  output?: unknown;
  error?: string;
  ms: number;
}

export interface SandboxOptions {
  timeoutMs?: number;
  memoryMb?: number;
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');

(async () => {
  const started = Date.now();
  try {
    const sandbox = Object.create(null);
    sandbox.input = workerData.input;
    sandbox.console = Object.freeze({
      log: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    });
    sandbox.JSON = JSON;
    sandbox.Math = Math;
    sandbox.NUMBER = Number;
    sandbox.STRING = String;
    sandbox.BOOLEAN = Boolean;
    sandbox.ARRAY = Array;
    sandbox.OBJECT = Object;
    sandbox.DATE = Date;
    sandbox.REGEXP = RegExp;
    sandbox.PROMISE = Promise;
    vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
    const script = new vm.Script('(async () => { "use strict";\\n' + workerData.code + '\\n})()', {
      filename: 'capability.js',
    });
    const value = await script.runInContext(sandbox, { timeout: workerData.timeoutMs });
    const json = JSON.stringify(value ?? null);
    if (json.length > 100000) throw new Error('La salida supera 100000 caracteres');
    parentPort.postMessage({ ok: true, output: JSON.parse(json), ms: Date.now() - started });
  } catch (error) {
    parentPort.postMessage({
      ok: false,
      error: error && error.stack ? String(error.stack).slice(0, 2000) : String(error),
      ms: Date.now() - started,
    });
  }
})();
`;

export function runSandboxed(
  code: string,
  input: unknown,
  options: SandboxOptions = {},
): Promise<SandboxResult> {
  const timeoutMs = Math.max(100, options.timeoutMs ?? 2_000);
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { code, input, timeoutMs },
      resourceLimits: {
        maxOldGenerationSizeMb: options.memoryMb ?? 32,
        maxYoungGenerationSizeMb: 8,
        stackSizeMb: 4,
      },
      stdout: true,
      stderr: true,
    });

    const finish = (result: SandboxResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: `Timeout de ${timeoutMs} ms`, ms: Date.now() - started });
    }, timeoutMs + 250);
    timer.unref?.();

    worker.once('message', (message: unknown) => {
      if (isResult(message)) {
        finish({ ...message, ms: message.ms ?? Date.now() - started });
      } else {
        finish({ ok: false, error: 'Respuesta invalida del sandbox', ms: Date.now() - started });
      }
    });
    worker.once('error', (error) => {
      finish({ ok: false, error: String(error), ms: Date.now() - started });
    });
    worker.once('exit', (code) => {
      if (!settled) {
        finish({
          ok: false,
          error: code === 0 ? 'El sandbox termino sin resultado' : `El sandbox termino con codigo ${code}`,
          ms: Date.now() - started,
        });
      }
    });
  });
}

function isResult(value: unknown): value is SandboxResult {
  return typeof value === 'object' && value !== null && typeof (value as { ok?: unknown }).ok === 'boolean';
}
