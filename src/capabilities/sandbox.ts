import { Worker } from 'node:worker_threads';

/**
 * Sandbox para codigo de capacidades generadas.
 *
 * Diseno:
 * - El codigo de la capacidad NO se interpola dentro de un script. Se compila
 *   como cuerpo de funcion con `vm.compileFunction` y solo se le pasan los
 *   valores permitidos como parametros. El cuerpo es sincrono; para usar
 *   `await`, devuelve una promesa (por ejemplo con una IIFE async).
 * - Se ejecuta en un contexto `vm` sin `codeGeneration` de strings/wasm, con
 *   `globalThis`, `require`, `process`, `module`, `Buffer`, `fetch` y los
 *   timers sombreados como `undefined`.
 * - La entrada se serializa a JSON y se parsea dentro del contexto para que
 *   los objetos que ve la capacidad sean del realm aislado, nunca del worker.
 * - El runner es un script fijo (sin codigo del usuario). Solo publica una
 *   funcion compilada y una cadena JSON, que elimina antes de invocarla.
 * - Un worker con timeout duro y limites de memoria contiene incluso bucles
 *   asincronos que el timeout de `vm` no puede cortar.
 *
 * Node no ofrece un sandbox de red/fs nativo por contexto; cuando esta
 * disponible, el worker usa ademas el modelo de permisos como segunda barrera.
 * Aun asi no sustituye la revision humana: el registro solo ejecuta
 * capacidades cuyos permisos hayan sido autorizados explicitamente.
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

const MAX_CODE_CHARS = 20_000;
const MAX_OUTPUT_CHARS = 100_000;

/**
 * Si Node soporta el modelo de permisos, el worker se crea sin acceso a
 * filesystem, red, procesos hijos ni addons. Es una segunda barrera de sistema
 * operativo por si algun dia apareciera un escape del contexto vm. En Node 22
 * antiguo el flag era experimental; si no existe, se mantiene solo el sandbox
 * vm + worker.
 */
const PERMISSION_FLAG = process.allowedNodeEnvironmentFlags?.has('--permission')
  ? '--permission'
  : process.allowedNodeEnvironmentFlags?.has('--experimental-permission')
    ? '--experimental-permission'
    : undefined;
const WORKER_EXEC_ARGV = PERMISSION_FLAG ? [PERMISSION_FLAG] : [];

/**
 * Parametros de la funcion que ejecuta el codigo de la capacidad.
 *
 * Los nombres Node/host se declaran como parametros a proposito: asi quedan
 * sombreados como `undefined` incluso si un contexto vm futuro los expusiera.
 * `input`, `output`, `console` y `utils` se publican como globals del contexto
 * (no como parametros) para no chocar con `const input`/`const output` locales.
 */
const FUNCTION_PARAMS = [
  'globalThis',
  'global',
  'require',
  'process',
  'module',
  'exports',
  'Buffer',
  'fetch',
  '__filename',
  '__dirname',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'queueMicrotask',
] as const;

/**
 * Script fijo que invoca la funcion compilada. No contiene codigo del usuario:
 * la funcion llega por una propiedad temporal del contexto y se elimina antes
 * de llamarla. Tambien se elimina `globalThis` del contexto para que el codigo
 * no pueda alcanzar el objeto global a traves de el.
 */
const RUNNER_SOURCE = [
  '"use strict";',
  '(async () => {',
  '  const root = globalThis;',
  '  const fn = root.__karakordFn;',
  "  Reflect.deleteProperty(root, '__karakordFn');",
  '  const inputJson = root.__karakordInput;',
  "  Reflect.deleteProperty(root, '__karakordInput');",
  '  const parse = JSON.parse;',
  '  const stringify = JSON.stringify;',
  '  const input = parse(inputJson);',
  '  const output = Object.create(null);',
  '  const limitedConsole = Object.freeze({',
  '    log: function () {},',
  '    info: function () {},',
  '    warn: function () {},',
  '    error: function () {},',
  '    debug: function () {},',
  '  });',
  '  const pureUtils = Object.freeze({',
  '    clamp: function (value, min, max) {',
  '      return Math.min(Math.max(Number(value), Number(min)), Number(max));',
  '    },',
  '    round: function (value, digits) {',
  '      const factor = Math.pow(10, Number(digits) || 0);',
  '      return Math.round(Number(value) * factor) / factor;',
  '    },',
  '    parseJson: function (text) {',
  '      try { return parse(text); } catch { return null; }',
  '    },',
  '    toJson: function (value) {',
  '      try { return stringify(value); } catch { return null; }',
  '    },',
  '  });',
  '  root.input = input;',
  '  root.output = output;',
  '  root.console = limitedConsole;',
  '  root.utils = pureUtils;',
  "  Reflect.deleteProperty(root, 'globalThis');",
  '  const returned = await Reflect.apply(fn, Object.create(null), []);',
  '  const value = returned === undefined',
  '    ? (Object.keys(output).length > 0 ? output : null)',
  '    : returned;',
  '  const json = stringify(value);',
  '  if (typeof json !== "string") throw new Error("La salida no es serializable");',
  '  return json;',
  '})();',
].join('\n');

/**
 * Fuente fija del worker. El codigo del usuario viaja por `workerData`, nunca
 * se concatena en esta fuente. Se neutralizan globales del worker como defensa
 * en profundidad por si algun dia apareciera un escape del contexto vm.
 */
const WORKER_SOURCE = [
  '"use strict";',
  "const { parentPort, workerData } = require('node:worker_threads');",
  "const vm = require('node:vm');",
  `const FUNCTION_PARAMS = ${JSON.stringify(FUNCTION_PARAMS)};`,
  `const RUNNER_SOURCE = ${JSON.stringify(RUNNER_SOURCE)};`,
  `const MAX_OUTPUT_CHARS = ${MAX_OUTPUT_CHARS};`,
  "for (const name of ['process', 'Buffer', 'fetch', 'module', 'exports', 'require', 'global', 'WebSocket', 'EventSource']) {",
  '  try { globalThis[name] = undefined; } catch {}',
  '}',
  'function formatError(error) {',
  '  try {',
  "    const stack = error && error.stack;",
  '    return String(stack || error).slice(0, 2000);',
  '  } catch {',
  "    return 'Error no serializable en el sandbox';",
  '  }',
  '}',
  'async function run() {',
  '  const started = Date.now();',
  '  try {',
  '    const sandbox = Object.create(null);',
  '    const context = vm.createContext(sandbox, {',
  "      name: 'karakord-capability',",
  '      codeGeneration: { strings: false, wasm: false },',
  '    });',
  '    const fn = vm.compileFunction(workerData.code, FUNCTION_PARAMS, {',
  "      filename: 'capability.js',",
  '      parsingContext: context,',
  '    });',
  '    sandbox.__karakordFn = fn;',
  '    sandbox.__karakordInput = workerData.inputJson;',
  "    const script = new vm.Script(RUNNER_SOURCE, { filename: 'capability-runner.js' });",
  '    const json = await script.runInContext(context, { timeout: workerData.timeoutMs });',
  "    if (typeof json !== 'string') throw new Error('Respuesta invalida del sandbox');",
  '    if (json.length > MAX_OUTPUT_CHARS) throw new Error(`La salida supera ${MAX_OUTPUT_CHARS} caracteres`);',
  '    parentPort.postMessage({ ok: true, output: JSON.parse(json), ms: Date.now() - started });',
  '  } catch (error) {',
  '    parentPort.postMessage({ ok: false, error: formatError(error), ms: Date.now() - started });',
  '  }',
  '}',
  'void run();',
].join('\n');

export function runSandboxed(
  code: string,
  input: unknown,
  options: SandboxOptions = {},
): Promise<SandboxResult> {
  const timeoutMs = Math.max(100, options.timeoutMs ?? 2_000);
  const started = Date.now();
  if (typeof code !== 'string' || code.trim().length === 0) {
    return Promise.resolve({ ok: false, error: 'La capacidad no tiene codigo', ms: 0 });
  }
  if (code.length > MAX_CODE_CHARS) {
    return Promise.resolve({
      ok: false,
      error: `El codigo supera ${MAX_CODE_CHARS} caracteres`,
      ms: 0,
    });
  }

  let inputJson: string;
  try {
    const serialized = JSON.stringify(input === undefined ? null : input);
    if (typeof serialized !== 'string') {
      return Promise.resolve({ ok: false, error: 'La entrada no es serializable', ms: 0 });
    }
    inputJson = serialized;
  } catch {
    return Promise.resolve({ ok: false, error: 'La entrada no es serializable', ms: 0 });
  }

  let worker: Worker;
  try {
    worker = new Worker(WORKER_SOURCE, {
      eval: true,
      execArgv: WORKER_EXEC_ARGV,
      workerData: { code, inputJson, timeoutMs },
      resourceLimits: {
        maxOldGenerationSizeMb: Math.max(8, options.memoryMb ?? 32),
        maxYoungGenerationSizeMb: 8,
        stackSizeMb: 4,
      },
      stdout: true,
      stderr: true,
    });
  } catch (error) {
    return Promise.resolve({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      ms: Date.now() - started,
    });
  }

  return new Promise((resolve) => {
    let settled = false;

    const finish = (result: SandboxResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve({ ...result, ms: result.ms || Date.now() - started });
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
