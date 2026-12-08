import { spawn } from 'node:child_process';

export interface CommandResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface CommandOptions {
  input?: string | Buffer;
  timeoutMs?: number;
  maxOutputBytes?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export type CommandRunner = (
  bin: string,
  args: string[],
  options?: CommandOptions,
) => Promise<CommandResult>;

/** Ejecuta un binario con stdin opcional, timeout y salida acotada. */
export const runCommand: CommandRunner = (bin, args, options = {}) => {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxBytes = options.maxOutputBytes ?? 1_000_000;
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`${bin} excedio ${timeoutMs} ms`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < maxBytes) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < maxBytes) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    // Un binario que sale antes de leer stdin (modelo inválido, crash) emite
    // EPIPE. Sin listener, Node mata el proceso completo.
    child.stdin.on('error', (error: Error) => {
      if (settled) return;
      const detail = `\n[stdin] ${error.message}`;
      if (stderr.length + detail.length <= maxBytes) stderr += detail;
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, code: code ?? -1 });
    });
    if (options.input !== undefined) child.stdin.end(options.input);
    else child.stdin.end();
  });
};
