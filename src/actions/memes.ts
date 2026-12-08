import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import {
  MEME_TEMPLATES as BASE_MEME_TEMPLATES,
  type MemeSpec,
} from '../filter/participation.js';

export type { MemeSpec };

/**
 * Memes con memegen.link (open source, sin API key) y plantillas locales
 * opcionales. Si hay una plantilla local y ffmpeg funciona, se devuelve un
 * archivo; en cualquier otro caso se cae a la URL de memegen.
 *
 * Ninguna funcion lanza hacia el llamador: un meme invalido o un fallo de
 * ffmpeg se traduce en `null` o en el respaldo remoto.
 */

const DEFAULT_TEMPLATES_DIR = 'data/memes/templates';
const DEFAULT_CACHE_DIR = 'data/memes/cache';
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TEXT_LENGTH = 120;
const MAX_TEMPLATE_LENGTH = 48;
const MAX_RENDER_WIDTH = 800;
const IMAGE_EXTENSIONS = new Set(['.gif', '.png', '.jpg', '.jpeg', '.webp', '.bmp']);
const EXTRA_MEME_TEMPLATES = [
  'philosoraptor',
  'rollsafe',
  'sadfrog',
  'spongebob',
  'success',
  'yuno',
  'zero-wing',
] as const;

/** Lista permitida: la de participacion mas plantillas seguras de memegen. */
export const MEME_TEMPLATES = [...BASE_MEME_TEMPLATES, ...EXTRA_MEME_TEMPLATES] as const;

const MEME_TEMPLATE_SET = new Set<string>(MEME_TEMPLATES);

export interface MemeResult {
  kind: 'url' | 'file';
  url?: string;
  path?: string;
  template: string;
  source: 'memegen' | 'local';
}

export interface LocalMemeTemplate {
  id: string;
  file: string;
  tags: string[];
  title?: string;
}

export interface LocalMemeMatch extends LocalMemeTemplate {
  path: string;
}

export interface LocalMemeLibraryOptions {
  dir?: string;
  /** Ruta al indice; por defecto `<dir>/index.json`. */
  indexFile?: string;
}

export interface MemeRunnerOptions {
  timeoutMs?: number;
  cwd?: string;
}

export interface MemeRunnerResult {
  stdout?: string;
  stderr?: string;
  code?: number;
}

export type MemeRunner = (
  bin: string,
  args: string[],
  options?: MemeRunnerOptions,
) => Promise<MemeRunnerResult | void>;

export interface RenderLocalMemeOptions {
  cacheDir?: string;
  outputPath?: string;
  runner?: MemeRunner;
  ffmpeg?: string;
  timeoutMs?: number;
}

export interface MemeServiceOptions extends LocalMemeLibraryOptions {
  local?: LocalMemeLibrary;
  /** Alias de `dir` para integraciones que lo prefieren explicito. */
  localDir?: string;
  /** Alias de `indexFile`. */
  localIndexFile?: string;
  cacheDir?: string;
  runner?: MemeRunner;
  ffmpeg?: string;
  timeoutMs?: number;
  /** Descarga los memes de memegen para enviarlos como archivo. */
  downloadRemote?: boolean;
  /** Inyectable para tests o para reutilizar el fetch del proceso. */
  fetchImpl?: typeof fetch;
}

export interface CreateMemeOptions {
  /** Permite desactivar la busqueda local para forzar memegen. */
  allowLocal?: boolean;
  cacheDir?: string;
  outputPath?: string;
  runner?: MemeRunner;
  ffmpeg?: string;
  timeoutMs?: number;
  /** Fuerza o desactiva la descarga del meme remoto en esta llamada. */
  downloadRemote?: boolean;
  fetchImpl?: typeof fetch;
}

const execFileAsync = promisify(execFile);

const defaultRunner: MemeRunner = async (bin, args, options = {}) => {
  const result = await execFileAsync(bin, args, {
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    cwd: options.cwd,
    maxBuffer: 1_000_000,
  });
  return { stdout: String(result.stdout), stderr: String(result.stderr), code: 0 };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeForMatch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(value: unknown, max = MAX_TEXT_LENGTH): string {
  if (typeof value !== 'string') return '';
  const clean = value
    .normalize('NFKC')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const points = Array.from(clean);
  return points.length > max ? points.slice(0, max).join('').trim() : clean;
}

function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const tag = cleanText(item, 48);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= 12) break;
  }
  return tags;
}

function titleFromFile(file: string): string {
  const stem = basename(file, extname(file))
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stem) return file;
  return stem.charAt(0).toUpperCase() + stem.slice(1);
}

function safeRelativeFile(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const file = value.trim().replace(/\\/g, '/');
  if (!file || file.startsWith('/') || file.includes('\0')) return null;
  const parts = file.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  if (!IMAGE_EXTENSIONS.has(extname(file).toLowerCase())) return null;
  return file;
}

function resolveInside(base: string, file: string): string | null {
  const root = resolve(base);
  const target = resolve(root, file);
  if (target !== root && !target.startsWith(root + sep)) return null;
  return target;
}

async function isUsableFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function listTemplateFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter(
        (entry) => entry.isFile() && IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase()),
      )
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/**
 * Normaliza y valida un `MemeSpec`: plantilla no vacia, textos sin controles
 * y como maximo 120 caracteres por linea.
 */
export function normalizeMemeSpec(spec: MemeSpec | null | undefined): MemeSpec | null {
  if (!spec || typeof spec !== 'object') return null;
  const template = cleanText(spec.template, MAX_TEMPLATE_LENGTH);
  if (!template) return null;
  const topText = cleanText(spec.topText);
  const bottomText = cleanText(spec.bottomText);
  if (!topText && !bottomText) return null;
  return { template, topText, bottomText };
}

function memeSegment(text: string): string {
  const escaped = cleanText(text)
    .replace(/%/g, '~p')
    .replace(/\?/g, '~q')
    .replace(/&/g, '~a')
    .replace(/#/g, '~h')
    .replace(/\//g, '~s')
    .replace(/\\/g, '~b')
    .replace(/</g, '~l')
    .replace(/>/g, '~g')
    .replace(/'/g, "''")
    .replace(/_/g, '__')
    .replace(/-/g, '--')
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}~_.!?,:;()'-]/gu, '');
  return escaped || '_';
}

/**
 * Construye una URL de memegen.link o `null` si la plantilla no esta permitida
 * o no queda texto. Los caracteres especiales de memegen se escapan.
 */
export function buildMemeUrl(spec: MemeSpec | null | undefined): string | null {
  const normalized = normalizeMemeSpec(spec);
  if (!normalized || !MEME_TEMPLATE_SET.has(normalized.template)) return null;
  const top = memeSegment(normalized.topText);
  const bottom = memeSegment(normalized.bottomText);
  if (top === '_' && bottom === '_') return null;
  return `https://api.memegen.link/images/${normalized.template}/${encodeURIComponent(top)}/${encodeURIComponent(bottom)}.jpg?width=800`;
}

const REMOTE_IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

/**
 * Descarga un meme de memegen a la cache local. Discord no siempre puede
 * resolver la URL remota dentro de un embed (la imagen queda con 0x0), asi
 * que enviarlo como archivo es mas fiable. Devuelve null sin lanzar.
 */
async function downloadRemoteMeme(
  url: string,
  cacheDir: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<string | null> {
  let tempPath: string | undefined;
  try {
    const dir = resolve(cacheDir);
    await mkdir(dir, { recursive: true });
    const hash = createHash('sha256').update(url).digest('hex').slice(0, 40);
    for (const ext of Object.values(REMOTE_IMAGE_EXTENSIONS)) {
      const cached = join(dir, `${hash}${ext}`);
      if (await isUsableFile(cached)) return cached;
    }

    const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    const mime = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    const ext = REMOTE_IMAGE_EXTENSIONS[mime];
    if (!ext) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength === 0 || buffer.byteLength > 8 * 1024 * 1024) return null;

    const output = join(dir, `${hash}${ext}`);
    tempPath = `${output}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tempPath, buffer);
    await rename(tempPath, output);
    tempPath = undefined;
    return output;
  } catch {
    return null;
  } finally {
    if (tempPath) await rm(tempPath, { force: true }).catch(() => undefined);
  }
}

/**
 * Biblioteca de plantillas locales. Si no hay `index.json`, cada imagen del
 * directorio se convierte en una plantilla cuyo id sale del nombre del archivo.
 */
export class LocalMemeLibrary {
  readonly dir: string;
  readonly indexFile: string;

  constructor(options: LocalMemeLibraryOptions = {}) {
    this.dir = resolve(options.dir ?? DEFAULT_TEMPLATES_DIR);
    this.indexFile = resolve(options.indexFile ?? join(this.dir, 'index.json'));
  }

  async list(): Promise<LocalMemeTemplate[]> {
    const indexed = await this.readIndex();
    const entries = indexed.length > 0 ? indexed : await this.fromFiles();
    const seen = new Set<string>();
    const result: LocalMemeTemplate[] = [];
    for (const entry of entries) {
      const key = entry.id.toLowerCase();
      if (seen.has(key)) continue;
      const path = resolveInside(this.dir, entry.file);
      if (!path || !(await isUsableFile(path))) continue;
      seen.add(key);
      result.push(entry);
    }
    return result;
  }

  /** Busca por id, nombre de archivo o tag; devuelve la mejor coincidencia. */
  async find(template: string): Promise<LocalMemeMatch | null> {
    const query = normalizeForMatch(typeof template === 'string' ? template : '');
    if (!query) return null;
    let best: { match: LocalMemeMatch; score: number } | null = null;
    for (const entry of await this.list()) {
      const id = normalizeForMatch(entry.id);
      const stem = normalizeForMatch(basename(entry.file, extname(entry.file)));
      const file = normalizeForMatch(basename(entry.file));
      const tags = entry.tags.map(normalizeForMatch).filter(Boolean);
      const title = normalizeForMatch(entry.title ?? '');
      let score = 0;
      if (id === query) score += 10;
      if (stem === query) score += 8;
      if (file === query) score += 10;
      if (title === query) score += 8;
      if (tags.includes(query)) score += 6;
      if (id.includes(query) || stem.includes(query) || file.includes(query)) score += 2;
      if (tags.some((tag) => tag.startsWith(query))) score += 2;
      if (score <= 0) continue;
      const path = resolveInside(this.dir, entry.file);
      if (!path) continue;
      if (
        !best ||
        score > best.score ||
        (score === best.score && entry.id.localeCompare(best.match.id) < 0)
      ) {
        best = { match: { ...entry, path }, score };
      }
    }
    return best?.match ?? null;
  }

  /** Atajo: busca la plantilla del spec y la renderiza con ffmpeg. */
  async render(spec: MemeSpec, options: RenderLocalMemeOptions = {}): Promise<string | null> {
    const normalized = normalizeMemeSpec(spec);
    if (!normalized) return null;
    const match = await this.find(normalized.template);
    if (!match) return null;
    return renderLocalMeme(match, normalized, options);
  }

  /** Alias del metodo `render`. */
  async renderLocalMeme(
    spec: MemeSpec,
    options: RenderLocalMemeOptions = {},
  ): Promise<string | null> {
    return this.render(spec, options);
  }

  private async readIndex(): Promise<LocalMemeTemplate[]> {
    let raw: string;
    try {
      raw = await readFile(this.indexFile, 'utf8');
    } catch {
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    const list = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.templates)
        ? parsed.templates
        : [];
    const entries: LocalMemeTemplate[] = [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const file = safeRelativeFile(item.file);
      const id = cleanText(item.id, MAX_TEMPLATE_LENGTH);
      if (!file || !id) continue;
      const entry: LocalMemeTemplate = { id, file, tags: cleanTags(item.tags) };
      const title = cleanText(item.title, 120);
      if (title) entry.title = title;
      entries.push(entry);
    }
    return entries;
  }

  private async fromFiles(): Promise<LocalMemeTemplate[]> {
    return (await listTemplateFiles(this.dir)).map((file) => {
      const stem = basename(file, extname(file));
      const tags = normalizeForMatch(stem.replace(/[-_]+/g, ' ')).split(' ').filter(Boolean);
      return {
        id: stem,
        file,
        tags: tags.length > 0 ? tags : [normalizeForMatch(stem)].filter(Boolean),
        title: titleFromFile(file),
      };
    });
  }
}

function escapeFilterValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/,/g, '\\,');
}

/** Escapa texto para usarlo en un `drawtext=text='...'` de ffmpeg. */
export function escapeDrawText(value: string): string {
  return cleanText(value)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/%/g, '\\%')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function drawTextFilter(textFile: string, position: 'top' | 'bottom'): string {
  const y = position === 'top' ? 'h*0.05' : 'h-text_h-h*0.05';
  return [
    `drawtext=textfile='${escapeFilterValue(textFile)}'`,
    'expansion=none',
    'fontcolor=white',
    'fontsize=48',
    'borderw=3',
    'bordercolor=black',
    'x=(w-text_w)/2',
    `y=${y}`,
  ].join(':');
}

/**
 * Renderiza una plantilla local con ffmpeg (`drawtext` arriba y abajo) y un
 * runner inyectable. Devuelve la ruta del PNG o `null` si algo falla.
 */
export async function renderLocalMeme(
  template: LocalMemeMatch,
  spec: MemeSpec,
  options: RenderLocalMemeOptions = {},
): Promise<string | null> {
  let textDir: string | undefined;
  try {
    const normalized = normalizeMemeSpec(spec);
    if (!normalized) return null;
    const templatePath = resolve(template.path);
    if (!(await isUsableFile(templatePath))) return null;

    const cacheDir = resolve(options.cacheDir ?? DEFAULT_CACHE_DIR);
    await mkdir(cacheDir, { recursive: true });
    const info = await stat(templatePath);
    const hash = createHash('sha256')
      .update(
        `${templatePath}\0${info.size}\0${info.mtimeMs}\0${normalized.topText}\0${normalized.bottomText}`,
      )
      .digest('hex')
      .slice(0, 40);
    const output = options.outputPath
      ? resolve(options.outputPath)
      : join(cacheDir, `${hash}.png`);
    if (await isUsableFile(output)) return output;

    textDir = await mkdtemp(join(tmpdir(), 'karakord-meme-'));
    const filters = [`scale=${MAX_RENDER_WIDTH}:-1`];
    if (normalized.topText) {
      const path = join(textDir, 'top.txt');
      await writeFile(path, normalized.topText, 'utf8');
      filters.push(drawTextFilter(path, 'top'));
    }
    if (normalized.bottomText) {
      const path = join(textDir, 'bottom.txt');
      await writeFile(path, normalized.bottomText, 'utf8');
      filters.push(drawTextFilter(path, 'bottom'));
    }

    const runner = options.runner ?? defaultRunner;
    const result = await runner(
      options.ffmpeg ?? 'ffmpeg',
      ['-y', '-i', templatePath, '-vf', filters.join(','), '-frames:v', '1', output],
      { timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS },
    );
    if (result && typeof result.code === 'number' && result.code !== 0) return null;
    return (await isUsableFile(output)) ? output : null;
  } catch {
    return null;
  } finally {
    if (textDir) await rm(textDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Servicio de memes local-first. Si la plantilla local no existe o ffmpeg
 * falla, devuelve una URL de memegen. Nunca lanza.
 */
export class MemeService {
  private readonly local: LocalMemeLibrary;
  private readonly cacheDir: string;
  private readonly runner: MemeRunner;
  private readonly ffmpeg: string;
  private readonly timeoutMs: number;
  private readonly downloadRemote: boolean;
  private readonly fetchImpl?: typeof fetch;

  constructor(options: MemeServiceOptions = {}) {
    this.local =
      options.local ??
      new LocalMemeLibrary({
        dir: options.localDir ?? options.dir,
        indexFile: options.localIndexFile ?? options.indexFile,
      });
    this.cacheDir = resolve(options.cacheDir ?? DEFAULT_CACHE_DIR);
    this.runner = options.runner ?? defaultRunner;
    this.ffmpeg = options.ffmpeg ?? 'ffmpeg';
    this.timeoutMs = clampInteger(options.timeoutMs, 1, 120_000, DEFAULT_TIMEOUT_MS);
    this.downloadRemote = options.downloadRemote === true;
    this.fetchImpl = options.fetchImpl;
  }

  /**
   * Atajo estatico: `MemeService.create(spec, options)`.
   * Las mismas opciones sirven para configurar biblioteca, runner y cache.
   */
  static create(
    spec: MemeSpec | null,
    options: MemeServiceOptions & CreateMemeOptions = {},
  ): Promise<MemeResult | null> {
    return new MemeService(options).create(spec, options);
  }

  async create(
    spec: MemeSpec | null,
    options: CreateMemeOptions = {},
  ): Promise<MemeResult | null> {
    try {
      const normalized = normalizeMemeSpec(spec);
      if (!normalized) return null;

      if (options.allowLocal !== false) {
        const match = await this.local.find(normalized.template);
        if (match) {
          const path = await renderLocalMeme(match, normalized, {
            cacheDir: options.cacheDir ?? this.cacheDir,
            outputPath: options.outputPath,
            runner: options.runner ?? this.runner,
            ffmpeg: options.ffmpeg ?? this.ffmpeg,
            timeoutMs: options.timeoutMs ?? this.timeoutMs,
          });
          if (path) {
            return {
              kind: 'file',
              path,
              template: normalized.template,
              source: 'local',
            };
          }
        }
      }

      const url = buildMemeUrl(normalized);
      if (!url) return null;
      const shouldDownload = options.downloadRemote ?? this.downloadRemote;
      const fetchImpl = options.fetchImpl ?? this.fetchImpl;
      if (shouldDownload && fetchImpl) {
        const path = await downloadRemoteMeme(
          url,
          options.cacheDir ?? this.cacheDir,
          fetchImpl,
          options.timeoutMs ?? this.timeoutMs,
        );
        if (path) {
          return {
            kind: 'file',
            path,
            template: normalized.template,
            source: 'memegen',
          };
        }
      }
      return {
        kind: 'url',
        url,
        template: normalized.template,
        source: 'memegen',
      };
    } catch {
      return null;
    }
  }
}

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** Atajo funcional equivalente a `new MemeService(options).create(spec)`. */
export async function createMeme(
  spec: MemeSpec | null,
  options: MemeServiceOptions & CreateMemeOptions = {},
): Promise<MemeResult | null> {
  return MemeService.create(spec, options);
}
