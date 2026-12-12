import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import type { Client } from 'discord.js';
import type { Logger } from '../logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { MemoryStore } from '../memory/store.js';
import type { SettingsService } from '../settings/service.js';
import type { ImageGenerationService } from '../actions/imageGeneration.js';
import { sniffImageMime } from '../actions/imageProviders.js';
import type { Brain, ChatContentPart } from '../brain/types.js';
import { newId } from '../util/ids.js';
import { truncate } from '../util/text.js';

/**
 * Cómo se presenta el bot: estatus, foto de perfil y banner. Ella elige; el
 * servicio solo aplica los cambios con los límites que Discord y el operador
 * ponen, y deja todo en la auditoría (`self.*`).
 *
 * Los candidatos para foto y banner son sus propios dibujos y el «armario»
 * (imágenes que el operador deja a su disposición desde el panel).
 */

export type ProfileImageKind = 'avatar' | 'banner';
export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'invisible';

export interface ProfileCandidate {
  id: string;
  source: 'drawing' | 'wardrobe';
  label: string;
  createdAt: number;
}

export interface WardrobeImage {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  createdAt: number;
}

export interface SelfPresentationDeps {
  client: Client;
  settings: SettingsService;
  memory: MemoryStore;
  logger: Logger;
  metrics?: Metrics;
  /** Dibujos propios como candidatos. */
  image?: ImageGenerationService;
  /** Carpeta base para el armario (se usa `<dir>/profile`). */
  getDir: () => string;
  /** Refresca la presencia en Discord tras cambiar los ajustes. */
  refreshPresence?: () => void;
  /** Cerebro con visión para que describa su foto y banner. */
  vision?: Brain;
  /** Binario de ffmpeg para rotar y encuadrar la imagen. */
  ffmpeg?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** Cómo encuadrar la imagen antes de aplicarla. */
export interface ImageTransform {
  /** Grados: 0, 90, 180 o 270. */
  rotate?: number;
  /** Acercamiento (1 = normal, 2 = el doble). */
  zoom?: number;
  /** Desplazamiento horizontal (-1 a 1). */
  offsetX?: number;
  /** Desplazamiento vertical (-1 a 1). */
  offsetY?: number;
  /** cover recorta para llenar; contain añade fondo. */
  fit?: 'cover' | 'contain';
}

export interface ImageChangeResult {
  ok: boolean;
  error?: string;
  /** Minutos que faltan para poder volver a cambiarla. */
  waitMinutes?: number;
}

const MAX_WARDROBE = 24;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const HOUR_MS = 3_600_000;
const STATUS_PER_HOUR = 12;
const DESCRIPTION_TTL_MS = 6 * HOUR_MS;

export const STATUSES: readonly PresenceStatus[] = ['online', 'idle', 'dnd', 'invisible'];

function extensionOfMime(mime: string): string {
  return mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
}

export class SelfPresentation {
  private descriptions = new Map<string, { text: string; at: number }>();

  constructor(private readonly deps: SelfPresentationDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private get config() {
    return this.deps.settings.get().presence.selfExpression;
  }

  private wardrobeDir(): string {
    return join(this.deps.getDir(), 'profile');
  }

  // ------------------------------------------------------------ armario

  async listWardrobe(): Promise<WardrobeImage[]> {
    try {
      const parsed = JSON.parse(await readFile(join(this.wardrobeDir(), 'index.json'), 'utf8')) as unknown;
      return Array.isArray(parsed)
        ? parsed.filter(
            (entry): entry is WardrobeImage =>
              typeof entry === 'object' &&
              entry !== null &&
              typeof (entry as WardrobeImage).id === 'string' &&
              typeof (entry as WardrobeImage).mime === 'string',
          )
        : [];
    } catch {
      return [];
    }
  }

  async addToWardrobe(input: { name: string; data: Buffer }): Promise<WardrobeImage> {
    if (input.data.length === 0) throw new Error('la imagen está vacía');
    if (input.data.length > MAX_IMAGE_BYTES) throw new Error('la imagen supera los 8 MB');
    const mime = sniffImageMime(input.data);
    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') {
      throw new Error('solo se aceptan imágenes PNG, JPEG o WEBP');
    }
    const current = await this.listWardrobe();
    if (current.length >= MAX_WARDROBE) throw new Error(`máximo ${MAX_WARDROBE} imágenes en el armario`);
    const dir = this.wardrobeDir();
    await mkdir(dir, { recursive: true });
    const image: WardrobeImage = {
      id: newId('wr'),
      name: input.name.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 80) || 'imagen',
      mime,
      bytes: input.data.length,
      createdAt: this.now(),
    };
    await writeFile(join(dir, `${image.id}${extensionOfMime(mime)}`), input.data);
    await writeFile(join(dir, 'index.json'), JSON.stringify([...current, image], null, 2));
    return image;
  }

  async readWardrobe(id: string): Promise<{ image: WardrobeImage; data: Buffer } | null> {
    const image = (await this.listWardrobe()).find((entry) => entry.id === id);
    if (!image) return null;
    try {
      return { image, data: await readFile(join(this.wardrobeDir(), `${image.id}${extensionOfMime(image.mime)}`)) };
    } catch {
      return null;
    }
  }

  async removeFromWardrobe(id: string): Promise<boolean> {
    const current = await this.listWardrobe();
    const image = current.find((entry) => entry.id === id);
    if (!image) return false;
    await rm(join(this.wardrobeDir(), `${image.id}${extensionOfMime(image.mime)}`), { force: true });
    await writeFile(
      join(this.wardrobeDir(), 'index.json'),
      JSON.stringify(
        current.filter((entry) => entry.id !== id),
        null,
        2,
      ),
    );
    return true;
  }

  // ---------------------------------------------------------- candidatos

  async candidates(): Promise<ProfileCandidate[]> {
    const wardrobe = (await this.listWardrobe()).map<ProfileCandidate>((image) => ({
      id: `wardrobe:${image.id}`,
      source: 'wardrobe',
      label: image.name,
      createdAt: image.createdAt,
    }));
    const drawings = this.deps.image
      ? (await this.deps.image.gallery(20).catch(() => [])).map<ProfileCandidate>((record) => ({
          id: `drawing:${record.id}`,
          source: 'drawing',
          label: truncate(record.prompt, 90),
          createdAt: record.createdAt,
        }))
      : [];
    return [...wardrobe, ...drawings];
  }

  /** Bytes de un candidato (`drawing:<id>` o `wardrobe:<id>`). */
  async readCandidate(candidateId: string): Promise<{ data: Buffer; mime: string; label: string } | null> {
    const [source, ...rest] = candidateId.split(':');
    const id = rest.join(':');
    if (!id) return null;
    if (source === 'wardrobe') {
      const found = await this.readWardrobe(id);
      return found ? { data: found.data, mime: found.image.mime, label: found.image.name } : null;
    }
    if (source === 'drawing' && this.deps.image) {
      const record = await this.deps.image.findImage(id);
      if (!record) return null;
      try {
        const data = await readFile(record.path);
        const mime = sniffImageMime(data);
        return mime ? { data, mime, label: truncate(record.prompt, 90) } : null;
      } catch {
        return null;
      }
    }
    return null;
  }

  // ------------------------------------------------------------- estado

  /** Cambios de imagen recientes (auditoría `self.avatar` y `self.banner`). */
  private recentImageChanges(kind?: ProfileImageKind): Array<{ action: string; at: number }> {
    const since = this.now() - 24 * HOUR_MS;
    return this.deps.memory
      .listAuditByAction(kind ? [`self.${kind}`] : ['self.avatar', 'self.banner'], since)
      .filter((row) => (row.detail as { ok?: boolean } | undefined)?.ok !== false)
      .map((row) => ({ action: row.action, at: row.createdAt }));
  }

  /** ¿Puede cambiar ahora esta imagen? Si no, cuántos minutos faltan. */
  imageLimit(kind: ProfileImageKind): { allowed: boolean; waitMinutes: number; reason?: string } {
    const config = this.config;
    if (!config.enabled || !config[kind]) {
      return { allowed: false, waitMinutes: 0, reason: 'el operador desactivó este cambio' };
    }
    const changes = this.recentImageChanges();
    const last = Math.max(0, ...changes.filter((entry) => entry.action === `self.${kind}`).map((entry) => entry.at));
    const gapMs = config.minHoursBetweenImageChanges * HOUR_MS;
    if (last && this.now() - last < gapMs) {
      return {
        allowed: false,
        waitMinutes: Math.ceil((gapMs - (this.now() - last)) / 60_000),
        reason: 'cambió esta imagen hace poco',
      };
    }
    if (changes.length >= config.dailyImageChanges) {
      const oldest = Math.min(...changes.map((entry) => entry.at));
      return {
        allowed: false,
        waitMinutes: Math.ceil((oldest + 24 * HOUR_MS - this.now()) / 60_000),
        reason: 'alcanzó el máximo de cambios de imagen del día',
      };
    }
    return { allowed: true, waitMinutes: 0 };
  }

  /** Estado actual tal como lo ve Discord, con foto, banner y estatus. */
  async current(): Promise<{
    avatarUrl: string | null;
    bannerUrl: string | null;
    status: PresenceStatus;
    customStatus: string;
    customEmoji: string;
    activities: string[];
  }> {
    const user = this.deps.client.user;
    let avatarUrl: string | null = null;
    let bannerUrl: string | null = null;
    if (user) {
      // El banner solo llega con un fetch forzado del usuario.
      const fresh = await user.fetch(true).catch(() => user);
      avatarUrl = fresh.displayAvatarURL({ extension: 'png', size: 512 });
      bannerUrl = typeof fresh.bannerURL === 'function' ? (fresh.bannerURL({ extension: 'png', size: 1024 }) ?? null) : null;
    }
    const presence = this.deps.settings.get().presence;
    return {
      avatarUrl,
      bannerUrl,
      status: presence.status,
      customStatus: presence.customStatus,
      customEmoji: presence.customEmoji,
      activities: presence.activities,
    };
  }

  /** Describe con visión cómo se ve su foto y su banner; guarda el resultado un rato. */
  async look(): Promise<{ avatar: string | null; banner: string | null; seen: boolean }> {
    const state = await this.current();
    const vision = this.deps.vision;
    if (!vision) return { avatar: null, banner: null, seen: false };
    const describe = async (url: string | null, what: string): Promise<string | null> => {
      if (!url) return null;
      const cached = this.descriptions.get(url);
      if (cached && this.now() - cached.at < DESCRIPTION_TTL_MS) return cached.text;
      try {
        const response = await (this.deps.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(10_000) });
        if (!response.ok) return null;
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null;
        const mime = sniffImageMime(bytes) ?? 'image/png';
        const part: ChatContentPart = { type: 'image', mimeType: mime, data: bytes.toString('base64') };
        const reply = await vision.chat({
          sessionKey: 'karakord:self-look',
          maxTokens: 220,
          temperature: 0.3,
          timeoutMs: 20_000,
          maxRetries: 0,
          messages: [
            {
              role: 'user',
              content: `Describe en español, en 2 o 3 frases y sin interpretar, ${what} que ves: personajes, colores, estilo, ambiente y cualquier texto.`,
              parts: [part],
            },
          ],
        });
        const text = truncate(reply.text.replace(/\s+/g, ' ').trim(), 400);
        if (text) this.descriptions.set(url, { text, at: this.now() });
        return text || null;
      } catch (error) {
        this.deps.logger.debug({ err: error }, 'No pudo ver su propia imagen');
        return null;
      }
    };
    const [avatar, banner] = await Promise.all([
      describe(state.avatarUrl, 'esta foto de perfil'),
      describe(state.bannerUrl, 'este banner de perfil'),
    ]);
    return { avatar, banner, seen: Boolean(avatar || banner) };
  }

  /**
   * Nota breve para el prompt: lo que ella tiene puesto ahora y si cambió su
   * foto o banner hace poco, para que lo viva con coherencia en la charla.
   */
  describeSelf(): string {
    const presence = this.deps.settings.get().presence;
    const lines: string[] = [];
    const parts = [
      presence.status === 'online' ? '' : `estado ${presence.status}`,
      presence.customStatus ? `frase «${presence.customStatus}»` : '',
      presence.activities[0] ? `actividad «${presence.activities[0]}»` : '',
    ].filter(Boolean);
    if (parts.length > 0) lines.push(`Tu estatus ahora: ${parts.join(', ')}. Es tuyo: si ya no es cierto, cámbialo.`);
    const week = this.now() - 7 * 24 * HOUR_MS;
    const changes = this.deps.memory
      .listAuditByAction(['self.avatar', 'self.banner'], week)
      .filter((row) => (row.detail as { ok?: boolean } | undefined)?.ok !== false);
    for (const kind of ['avatar', 'banner'] as const) {
      const last = changes.find((row) => row.action === `self.${kind}`);
      if (!last) continue;
      const hours = Math.max(1, Math.round((this.now() - last.createdAt) / HOUR_MS));
      const when = hours < 48 ? `hace ${hours} h` : `hace ${Math.round(hours / 24)} días`;
      const reason = (last.detail as { reason?: string } | undefined)?.reason;
      lines.push(
        `Cambiaste tu ${kind === 'avatar' ? 'foto de perfil' : 'banner'} ${when}${reason ? ` (${truncate(reason, 100)})` : ''}. Si alguien lo nota, cuéntalo con naturalidad.`,
      );
    }
    return lines.join('\n');
  }

  // ------------------------------------------------------------ cambios

  /**
   * Cambia la foto o el banner. `force` salta los límites propios (uso manual
   * del operador); los de Discord siguen valiendo y el error se devuelve claro.
   */
  /** Aplica una imagen que no está en el armario (adjunto o URL de alguien). */
  async setImageData(
    kind: ProfileImageKind,
    data: Buffer,
    mime: string,
    options: { actor: string; reason?: string; force?: boolean; transform?: ImageTransform },
  ): Promise<ImageChangeResult> {
    if (!options.force) {
      const limit = this.imageLimit(kind);
      if (!limit.allowed) {
        return {
          ok: false,
          error:
            limit.waitMinutes > 0
              ? `${limit.reason}; puedes volver a intentarlo en ${limit.waitMinutes} min`
              : (limit.reason ?? 'no permitido'),
          ...(limit.waitMinutes > 0 ? { waitMinutes: limit.waitMinutes } : {}),
        };
      }
    }
    const user = this.deps.client.user;
    if (!user) return { ok: false, error: 'el bot todavía no está conectado' };
    if (sniffImageMime(data) !== mime) return { ok: false, error: 'la imagen no es válida' };
    const prepared = await this.transformImage(kind, data, options.transform);
    if (!prepared) return { ok: false, error: 'no se pudo preparar la imagen' };
    try {
      if (kind === 'avatar') await user.setAvatar(prepared);
      else await user.setBanner(prepared);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Discord rechazó el cambio';
      this.deps.memory.audit({
        actor: options.actor,
        action: `self.${kind}`,
        target: 'externo',
        detail: { ok: false, error: message },
        createdAt: this.now(),
      });
      return { ok: false, error: truncate(message, 200) };
    }
    this.descriptions.clear();
    this.deps.memory.audit({
      actor: options.actor,
      action: `self.${kind}`,
      target: 'externo',
      detail: {
        ok: true,
        label: 'imagen externa',
        ...(options.reason ? { reason: truncate(options.reason, 200) } : {}),
      },
      createdAt: this.now(),
    });
    this.deps.metrics?.counter('karakord_self_image_changes_total', { kind });
    return { ok: true };
  }

  /** Rotar, acercar y encuadrar con ffmpeg al tamaño que pide Discord. */
  private async transformImage(
    kind: ProfileImageKind,
    data: Buffer,
    transform: ImageTransform = {},
  ): Promise<Buffer | null> {
    const ffmpeg = this.deps.ffmpeg;
    if (!ffmpeg) return data;
    const dir = join(this.deps.getDir(), 'profile');
    await mkdir(dir, { recursive: true });
    const input = join(dir, `tmp-${newId()}.img`);
    const output = join(dir, `tmp-${newId()}.png`);
    await writeFile(input, data);
    const [width, height] = kind === 'avatar' ? [512, 512] : [960, 540];
    const rotate = ((Math.round((transform.rotate ?? 0) / 90) * 90) % 360 + 360) % 360;
    const zoom = Math.min(3, Math.max(1, Number(transform.zoom) || 1));
    const offsetX = Math.max(-1, Math.min(1, Number(transform.offsetX) || 0));
    const offsetY = Math.max(-1, Math.min(1, Number(transform.offsetY) || 0));
    const fit = transform.fit === 'contain' ? 'contain' : 'cover';
    const rotateFilter =
      rotate === 90 ? 'transpose=1,' : rotate === 180 ? 'transpose=1,transpose=1,' : rotate === 270 ? 'transpose=2,' : '';
    const fitFilter =
      fit === 'contain'
        ? `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x101014`
        : `scale=${Math.round(width * zoom)}:${Math.round(height * zoom)}:force_original_aspect_ratio=increase,crop=${width}:${height}:(iw-${width})/2+${offsetX}*iw:(ih-${height})/2+${offsetY}*ih`;
    const filter = `${rotateFilter}${fitFilter}`;
    const ok = await new Promise<boolean>((resolve) => {
      const child = spawn(ffmpeg, ['-y', '-i', input, '-vf', filter, '-frames:v', '1', output], {
        stdio: 'ignore',
      });
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
    });
    try {
      if (!ok) return data;
      return await readFile(output);
    } finally {
      await rm(input, { force: true });
      await rm(output, { force: true });
    }
  }

  async setImage(
    kind: ProfileImageKind,
    candidateId: string,
    options: { actor: string; reason?: string; force?: boolean },
  ): Promise<ImageChangeResult> {
    if (!options.force) {
      const limit = this.imageLimit(kind);
      if (!limit.allowed) {
        return {
          ok: false,
          error:
            limit.waitMinutes > 0
              ? `${limit.reason}; puedes volver a intentarlo en ${limit.waitMinutes} min`
              : (limit.reason ?? 'no permitido'),
          ...(limit.waitMinutes > 0 ? { waitMinutes: limit.waitMinutes } : {}),
        };
      }
    }
    const user = this.deps.client.user;
    if (!user) return { ok: false, error: 'el bot todavía no está conectado' };
    const candidate = await this.readCandidate(candidateId);
    if (!candidate) return { ok: false, error: 'esa imagen no existe; consulta my_profile para ver las opciones' };
    const mime = sniffImageMime(candidate.data);
    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') {
      return { ok: false, error: 'formato no válido (usa PNG, JPEG o WEBP)' };
    }
    try {
      if (kind === 'avatar') await user.setAvatar(candidate.data);
      else await user.setBanner(candidate.data);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Discord rechazó el cambio';
      this.deps.memory.audit({
        actor: options.actor,
        action: `self.${kind}`,
        target: candidateId,
        detail: { ok: false, error: message },
        createdAt: this.now(),
      });
      return { ok: false, error: truncate(message, 200) };
    }
    this.descriptions.clear();
    this.deps.memory.audit({
      actor: options.actor,
      action: `self.${kind}`,
      target: candidateId,
      detail: { ok: true, label: candidate.label, reason: options.reason ? truncate(options.reason, 200) : undefined },
      createdAt: this.now(),
    });
    this.deps.metrics?.counter('karakord_self_image_changes_total', { kind });
    return { ok: true };
  }

  /** Estatus que ella elige: estado, texto personalizado y actividad. */
  setStatus(
    input: { status?: PresenceStatus; text?: string; emoji?: string; activity?: string },
    options: { actor: string; force?: boolean },
  ): { ok: boolean; error?: string; applied?: Record<string, unknown> } {
    const config = this.config;
    if (!options.force && (!config.enabled || !config.status)) {
      return { ok: false, error: 'el operador desactivó los cambios de estatus' };
    }
    if (input.status !== undefined && !STATUSES.includes(input.status)) {
      return { ok: false, error: 'estado no válido (online, idle, dnd o invisible)' };
    }
    const since = this.now() - HOUR_MS;
    const recent = this.deps.memory.listAuditByAction(['self.status'], since).length;
    if (!options.force && recent >= STATUS_PER_HOUR) {
      return { ok: false, error: 'ya cambiaste tu estatus demasiadas veces esta hora; déjalo un rato' };
    }
    const patch: Record<string, unknown> = {};
    if (input.status !== undefined) patch.status = input.status;
    if (input.text !== undefined) patch.customStatus = truncate(input.text.trim(), 128);
    if (input.emoji !== undefined) patch.customEmoji = truncate(input.emoji.trim(), 16);
    if (input.activity !== undefined) {
      const activity = truncate(input.activity.trim(), 120);
      // La actividad elegida entra al frente de la rotación en vez de borrar
      // las demás: así Neisa suma su estatus sin quedarse con uno solo para
      // siempre. Una actividad vacía la quita de la lista.
      const current = this.deps.settings.get().presence.activities;
      patch.activities = activity
        ? [activity, ...current.filter((entry) => entry !== activity)].slice(0, 10)
        : [...current];
    }
    if (Object.keys(patch).length === 0) return { ok: false, error: 'no indicaste nada que cambiar' };
    this.deps.settings.update({ presence: patch }, options.actor);
    this.deps.memory.audit({
      actor: options.actor,
      action: 'self.status',
      detail: { ok: true, ...patch },
      createdAt: this.now(),
    });
    this.deps.refreshPresence?.();
    this.deps.metrics?.counter('karakord_self_status_changes_total');
    return { ok: true, applied: patch };
  }
}
