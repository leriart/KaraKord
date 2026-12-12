import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isIP } from 'node:net';

const run = promisify(execFile);

/**
 * Lee una página con un navegador real (Chromium headless) para que el
 * JavaScript de la web se ejecute antes de extraer el texto. Es lo que
 * `read_link` no puede hacer: muchas webs modernas sirven el contenido por JS
 * y con una petición HTTP simple llegan vacías.
 */

export interface RenderedPage {
  title?: string;
  text: string;
  truncated: boolean;
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|::1$|0\.0\.0\.0$)/i;

/** Bloquea localhost y rangos privados para no abrir un SSRF. */
export function isPublicUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname;
  if (PRIVATE_HOST.test(host)) return false;
  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 192 && b === 168) return false;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return false;
    if (a === 169 && b === 254) return false;
  }
  if (isIP(host) === 6) return false;
  return true;
}

export async function readRenderedPage(
  url: string,
  options: { timeoutMs?: number; maxChars?: number; chromium?: string } = {},
): Promise<RenderedPage | { error: string }> {
  if (!isPublicUrl(url)) return { error: 'esa URL no es pública' };
  const chromium = options.chromium ?? 'chromium';
  const maxChars = Math.max(500, Math.min(20_000, options.maxChars ?? 6_000));
  const timeoutMs = Math.max(5_000, Math.min(30_000, options.timeoutMs ?? 15_000));
  const dir = await mkdtemp(join(tmpdir(), 'neisa-page-'));
  try {
    const { stdout } = await run(
      chromium,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--virtual-time-budget=8000',
        '--dump-dom',
        `--user-data-dir=${dir}`,
        url,
      ],
      {
        maxBuffer: 24 * 1024 * 1024,
        timeout: timeoutMs,
        // Chromium necesita un HOME escribible para su perfil; sin esto
        // aborta con «Failed to create headless user data directory».
        env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: join(dir, '.config') },
      },
    );
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(stdout)?.[1]?.trim();
    const text = stdout
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
    return {
      ...(title ? { title } : {}),
      text: text.slice(0, maxChars),
      truncated: text.length > maxChars,
    };
  } catch (error) {
    return {
      error: `no pude abrir la página: ${error instanceof Error ? error.message.slice(0, 120) : 'error'}`,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
