import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { newId } from '../util/ids.js';
import type { Logger } from '../logger.js';
import type { ImageConfig } from '../config.js';
import { ComfyUiClient } from './comfyui.js';
import {
  ImageProviderError,
  generateCloudImage,
  imageApiStyleFor,
  imageStyleAcceptsReferences,
  pickImageModel,
  sniffImageMime,
  type CloudImageTarget,
} from './imageProviders.js';

/** Imagen de referencia subida desde el panel (apariencia o estilo). */
export interface ReferenceImage {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  createdAt: number;
}

const MAX_REFERENCE_IMAGES = 8;
const MAX_REFERENCE_BYTES = 8 * 1024 * 1024;

export type { CloudImageTarget } from './imageProviders.js';

interface ImageRecord {
  id: string;
  guildId?: string;
  channelId: string;
  userId: string;
  prompt: string;
  /** Prompt final que recibió el generador (puede venir de visión). */
  promptUsed?: string;
  model: string;
  /** El dibujo se encargó como adulto: solo se entrega en canales NSFW. */
  nsfw?: boolean;
  /** Proveedor de nube elegido en el dashboard, si se usó uno. */
  providerId?: string;
  path: string;
  parentId?: string;
  /**
   * Pedido humano que originó el dibujo (`draw:<canal>:<mensaje>`, opcional en
   * registros antiguos). Permite cerrar la entrega por pedido y no solo por
   * imagen si un fallo futuro creara dos jobs para el mismo mensaje.
   */
  requestKey?: string;
  corrections: number;
  /** Resultado de mirar el dibujo antes de entregarlo. */
  verification?: { ok: boolean; problems?: string };
  createdAt: number;
  /** Cuándo se entregó y a dónde, para no volver a ofrecerlo. */
  deliveredAt?: number;
  deliveredTo?: string;
  /**
   * Historial de destinos a los que se entregó esta imagen. `deliveredAt` y
   * `deliveredTo` conservan el último destino por compatibilidad; este campo
   * permite recordar todos y no repetir ninguna entrega.
   */
  deliveries?: Array<{ target: string; at: number }>;
}

interface ImageState {
  records: ImageRecord[];
  /** Desde cuándo cuentan los límites diarios (reinicio manual global). */
  limitsResetAt?: number;
  /** Reinicios individuales por usuario, para no tocar a los demás. */
  limitResets?: Record<string, number>;
}

export type { ImageRecord };

export interface ImageGenerationRequest {
  prompt: string;
  /** Imágenes extra aportadas por una persona (URLs de adjuntos). */
  referenceUrls?: string[];
  channelId: string;
  guildId?: string;
  userId: string;
  correctionOf?: string;
  caption?: string;
  /** Pedido humano que originó el dibujo; se guarda en el registro. */
  requestKey?: string;
  /** Entregar el resultado sin pasar por el modelo de texto. */
  autoDeliver?: boolean;
  /** Forzar un motor concreto (p. ej. SDXL para contenido adulto). */
  engineOverride?: 'flux2' | 'flux2-nsfw' | 'sdxl' | 'kontext' | 'qwen';
  /** La petición es adulta aunque el prompt compuesto no lo parezca. */
  nsfw?: boolean;
  /** Referencias ya cargadas; si vienen, se usan en vez de leerlas del disco. */
  references?: Array<{ mime: string; base64: string }>;
}

export interface ImageGenerationResult {
  id: string;
  path: string;
  model: string;
  /** Proveedor de nube elegido en el dashboard, si se usó uno. */
  providerId?: string;
  prompt: string;
  corrections: number;
  /** El dibujo es adulto: solo se entrega en canal autorizado o por MD. */
  nsfw?: boolean;
  /** Revisión del dibujo contra el encargo: si falla, no se entrega solo. */
  verification?: { ok: boolean; problems?: string };
}

/** Imagen ya generada por cualquiera de los backends. */
interface RenderedImage {
  data: { bytes: Buffer; contentType: string; url?: string };
  model: string;
  providerId?: string;
}

/**
 * Texto del aviso de fin de dibujo para el agente.
 *
 * El error crudo del proveedor nunca entra aquí: si se filtra, el agente narra
 * filtros, reintentos y «grietas» en vez de cerrar la conversación. El detalle
 * técnico queda en los logs.
 */
export function imageJobNotice(job: ImageJob): { goal: string; reason: string } {
  if (job.status === 'done' && job.result) {
    return {
      goal:
        `El dibujo ${job.result.id} ya está listo (pedido: "${job.prompt.slice(0, 120)}"). ` +
        'NO vuelvas a dibujar ni pidas correcciones: este aviso es solo para entregar. ' +
        'Decide si es buen momento y usa send_image con ese imageId. ' +
        'Si estás en medio de una conversación o interrumpiría a alguien, espera y entrégalo luego. ' +
        `imageId=${job.result.id}`,
      reason: 'dibujo terminado',
    };
  }
  return {
    goal:
      'El dibujo no salió. Dilo en una frase natural, sin mencionar filtros, modelos, proveedores, ' +
      'reintentos ni cuántos intentos van. No digas que te rindes ni que perdiste la cuenta. ' +
      'Ofrece una alternativa concreta (otra pose, otra referencia, otro encuadre) o pide una ' +
      'indicación distinta. No vuelvas a encargar el mismo dibujo en este turno. No hay imagen que entregar.',
    reason: 'dibujo falló',
  };
}

/** Trabajo de dibujo: se encola y se resuelve en segundo plano. */
export interface ImageJob {
  id: string;
  status: 'queued' | 'running' | 'done' | 'error';
  prompt: string;
  channelId: string;
  guildId?: string;
  userId: string;
  requestedBy: string;
  autoDeliver: boolean;
  /** Imágenes de referencia que se usarán al generar. */
  referenceUrls?: string[];
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  result?: ImageGenerationResult;
  error?: string;
}

export interface ImageGenerationDeps {
  getConfig: () => ImageConfig;
  logger: Logger;
  fetchImpl?: typeof fetch;
  /** Avisa cuando el bot pasa a estar ocupado dibujando (o deja de estarlo). */
  onBusyChange?: (busy: boolean, label?: string) => void;
  /** Se llama cuando un trabajo termina, con éxito o no. */
  onJobSettled?: (job: ImageJob) => void;
  /**
   * Revisa el dibujo ya generado contra lo que pidió la persona. Si no cumple,
   * se reintenta una vez antes de entregarlo. Sin esto el dibujo salía mal y
   * ella lo mandaba igual, sin mirarlo.
   */
  verifyImage?: (input: {
    request: string;
    image: { mime: string; base64: string };
  }) => Promise<{ ok: boolean; problems?: string } | null>;
  /** Compone el prompt final mirando las referencias (modelo con visión). */
  composePrompt?: (
    request: string,
    references: Array<{ mime: string; base64: string }>,
    options: { subjectReference: boolean; styleOnly?: boolean },
  ) => Promise<string | null>;
  /**
   * Describe la apariencia (y opcionalmente la pose) de las referencias que
   * envió la persona. Se usa solo si el proveedor rechaza esas imágenes: el
   * reintento sin referencia conserva al personaje en vez de inventar otro.
   */
  describeReferences?: (
    references: Array<{ mime: string; base64: string }>,
    options: { omitClothing: boolean; includeScene: boolean },
  ) => Promise<string | null>;
  /**
   * Destino de nube elegido por el operador en el dashboard. Si falta o
   * devuelve `null`, se mantiene el backend remoto clásico.
   */
  resolveCloudTarget?: (nsfw?: boolean) => CloudImageTarget | null;
  /** Reloj inyectable (tests); por defecto, `Date.now`. */
  now?: () => number;
  /** Clasifica las imágenes de referencia como adultas (true) o no. */
  screenNsfw?: (references: Array<{ mime: string; base64: string }>) => Promise<boolean>;
  /** El owner puede usar referencias adultas con <<nsfw>>. */
  isOwner?: (userId: string) => boolean;
  /**
   * Quién puede pedir contenido adulto. Si falta, se niega: solo el dueño del
   * servidor y las personas que él autorice pueden pedirlo.
   */
  isNsfwAuthorized?: (userId: string, guildId?: string) => boolean;
}

/**
 * Generación de dibujos con Abacus. Mantiene un estado pequeño en disco para
 * el límite diario y las correcciones; no guarda prompts de terceros en logs.
 */
/** Ventana en la que dos encargos parecidos se consideran el mismo. */
const DEDUPE_WINDOW_MS = 20 * 60_000;
/** Una reserva de entrega en curso caduca sola pasado este tiempo. */
const DELIVERY_CLAIM_TTL_MS = 2 * 60_000;
/** Los trabajos terminados se conservan en memoria acotados a este tiempo. */
const JOB_RETENTION_MS = 24 * 60 * 60_000;

function normalizePrompt(text: string): Set<string> {
  const stop = new Set([
    'de', 'la', 'el', 'los', 'las', 'una', 'uno', 'un', 'y', 'con', 'en', 'del',
    'al', 'por', 'para', 'que', 'su', 'sus', 'muy', 'más', 'mas', 'como',
  ]);
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9áéíóúñü]+/i)
      .filter((word) => word.length >= 3 && !stop.has(word)),
  );
}

function promptSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

export class ImageGenerationService {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly jobs = new Map<string, ImageJob>();
  private active = 0;
  private waiting: Array<() => void> = [];
  /**
   * Cadena única para toda lectura-modificación-escritura de `state.json`.
   * Solo se mantiene durante la sección crítica (nunca durante una
   * generación), así una entrega marcada mientras se dibuja no se pierde.
   */
  private stateLock: Promise<unknown> = Promise.resolve();
  /** Reservas de entrega en curso: imageId -> destino -> instante. */
  private readonly deliveryClaims = new Map<string, Map<string, number>>();
  /** Claves de pedido vistas hace poco: requestKey -> job. */
  private readonly requestKeys = new Map<string, { jobId: string; at: number }>();

  constructor(private readonly deps: ImageGenerationDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? Date.now;
  }

  /** Encadena una sección crítica sobre el estado persistido. */
  private withState<T>(fn: () => T | Promise<T>): Promise<T> {
    const run = this.stateLock.then(fn, fn);
    this.stateLock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Lanza un dibujo en segundo plano y devuelve el trabajo al instante, para
   * que la conversación no se quede esperando varios minutos a la GPU.
   *
   * `requestKey` identifica el pedido concreto del usuario (p. ej.
   * `draw:<channelId>:<messageId>`): si ya se vio en los últimos 20 minutos se
   * reutiliza ese trabajo aunque el prompt esté redactado distinto.
   */
  startJob(
    input: ImageGenerationRequest & { requestedBy?: string; force?: boolean; requestKey?: string },
  ): ImageJob {
    this.purgeJobs();
    const requestKey = input.requestKey?.trim();
    if (requestKey) {
      this.purgeRequestKeys();
      const seen = this.requestKeys.get(requestKey);
      if (seen) {
        const twin = this.jobs.get(seen.jobId);
        // La idempotencia por mensaje manda incluso con `force: true` y aunque
        // el job ya esté `done`: el modelo debe entregar esa imagen, no
        // encargar otra. Un job en `error` no se reutiliza para poder reintentar.
        if (twin && twin.status !== 'error') {
          this.deps.logger.info(
            { jobId: twin.id, status: twin.status },
            'Encargo de dibujo duplicado: se reutiliza el existente',
          );
          return { ...twin };
        }
        this.requestKeys.delete(requestKey);
      }
    }
    // Si la persona pide explícitamente otra versión, se permite el encargo.
    const wantsAnother = /\b(otra|otro|diferente|distinta|segunda|nueva version|variante|alternativa)\b/i.test(
      input.prompt,
    );
    // Candado contra encargos duplicados: si en el mismo canal ya hay un
    // dibujo parecido reciente, se devuelve ese en vez de generar otro.
    const candidate = normalizePrompt(input.prompt);
    const recent = [...this.jobs.values()].filter(
      (item) => item.channelId === input.channelId && this.now() - item.createdAt < DEDUPE_WINDOW_MS,
    );
    // Una orden explícita del owner nunca se deduplica.
    // Una corrección o un pedido nuevo con clave propia nunca reutiliza:
    // el usuario está pidiendo un cambio, no el mismo dibujo.
    const isCorrection = Boolean(input.correctionOf) || Boolean(requestKey);
    const twin =
      input.force || wantsAnother || isCorrection
        ? undefined
        : recent.find(
            (item) => promptSimilarity(normalizePrompt(item.prompt), candidate) >= 0.35,
          );
    if (twin) {
      this.deps.logger.info(
        { jobId: twin.id, status: twin.status },
        'Encargo de dibujo duplicado: se reutiliza el existente',
      );
      return { ...twin };
    }
    const job: ImageJob = {
      id: newId('job'),
      status: 'queued',
      prompt: input.prompt,
      channelId: input.channelId,
      ...(input.guildId ? { guildId: input.guildId } : {}),
      userId: input.userId,
      requestedBy: input.requestedBy ?? input.userId,
      autoDeliver: input.autoDeliver === true,
      createdAt: this.now(),
    };
    this.jobs.set(job.id, job);
    if (requestKey) this.requestKeys.set(requestKey, { jobId: job.id, at: job.createdAt });
    void this.runJob(job, input);
    return { ...job };
  }

  /** Purga los trabajos terminados hace mucho para no crecer sin límite. */
  private purgeJobs(): void {
    const cutoff = this.now() - JOB_RETENTION_MS;
    for (const [id, job] of this.jobs) {
      const settled = job.status === 'done' || job.status === 'error';
      if (settled && (job.finishedAt ?? job.createdAt) < cutoff) this.jobs.delete(id);
    }
  }

  /** Purga las claves de pedido fuera de la ventana de dedupe. */
  private purgeRequestKeys(): void {
    const cutoff = this.now() - DEDUPE_WINDOW_MS;
    for (const [key, entry] of this.requestKeys) {
      if (entry.at < cutoff) this.requestKeys.delete(key);
    }
  }

  private async runJob(job: ImageJob, input: ImageGenerationRequest): Promise<void> {
    try {
      await this.acquire();
      job.status = 'running';
      job.startedAt = this.now();
      this.emitBusy();
      const result = await this.generateInner(input);
      job.status = 'done';
      job.result = result;
    } catch (error) {
      job.status = 'error';
      job.error = error instanceof Error ? error.message : String(error);
      this.deps.logger.warn({ err: error, jobId: job.id }, 'Trabajo de dibujo falló');
    } finally {
      job.finishedAt = this.now();
      this.release();
      this.emitBusy();
      try {
        this.deps.onJobSettled?.(job);
      } catch (error) {
        this.deps.logger.warn({ err: error }, 'Fallo el aviso de fin de dibujo');
      }
    }
  }

  /** Presencia: se mantiene «ocupada» mientras haya trabajos activos. */
  private emitBusy(): void {
    const busy = this.active > 0 || [...this.jobs.values()].some((job) => job.status === 'running');
    this.deps.onBusyChange?.(busy);
  }

  private async acquire(): Promise<void> {
    const limit = Math.max(1, this.deps.getConfig().localConcurrency);
    if (this.active < limit) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active += 1;
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiting.shift();
    if (next) next();
  }

  getJob(id: string): ImageJob | undefined {
    const job = this.jobs.get(id);
    return job ? { ...job } : undefined;
  }

  listJobs(limit = 20): ImageJob[] {
    return [...this.jobs.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((job) => ({ ...job }));
  }

  /** Imágenes ya generadas, de la más nueva a la más vieja. */
  /** Marca desde la que cuentan los límites diarios, global o de una persona. */
  async limitResetAt(userId?: string): Promise<number> {
    const config = this.deps.getConfig();
    const state = await this.readState(config.outputDir).catch(() => null);
    const global = Number(state?.limitsResetAt) || 0;
    const perUser = userId ? Number(state?.limitResets?.[userId]) || 0 : 0;
    return Math.max(global, perUser);
  }

  /** Reinicia los límites diarios de una persona, o de todos si no se indica. */
  /** Intentos por día y por persona: en servidor y por MD. */
  dailyLimits(): { guild: number; dm: number } {
    const config = this.deps.getConfig();
    return {
      guild: Math.max(0, config.dailyLimit ?? 2),
      dm: Math.max(0, config.dmDailyLimit ?? 2),
    };
  }

  async resetDailyLimits(userId?: string, now = Date.now()): Promise<void> {
    const config = this.deps.getConfig();
    const state = await this.readState(config.outputDir);
    if (userId) {
      state.limitResets = { ...(state.limitResets ?? {}), [userId]: now };
    } else {
      state.limitsResetAt = now;
    }
    await this.writeState(config.outputDir, state);
  }

  async gallery(limit = 60): Promise<ImageRecord[]> {
    const config = this.deps.getConfig();
    const state = await this.readState(config.outputDir);
    return [...state.records].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  /**
   * Reserva la entrega de una imagen a un destino. Devuelve false si ya se
   * entregó a ese destino o si otra entrega al mismo destino está en curso.
   *
   * `target` es una cadena opaca del consumidor (p. ej. `channel:<id>`).
   */
  async claimDelivery(imageId: string, target: string): Promise<boolean> {
    return this.withState(async () => {
      const config = this.deps.getConfig();
      const state = await this.readState(config.outputDir);
      const record = state.records.find((item) => item.id === imageId);
      if (!record) return false;
      if (this.deliveredToTarget(record, target)) return false;
      if (this.hasActiveClaim(imageId, target)) return false;
      // Cierre por PEDIDO: si otro dibujo del mismo mensaje ya se entregó (o
      // se está entregando) a este destino, este tampoco sale. Protege ante un
      // fallo futuro que creara dos jobs para un solo pedido humano.
      if (record.requestKey) {
        const siblings = state.records.filter(
          (item) => item.id !== imageId && item.requestKey === record.requestKey,
        );
        for (const sibling of siblings) {
          if (this.deliveredToTarget(sibling, target)) return false;
          if (this.hasActiveClaim(sibling.id, target)) return false;
        }
      }
      this.pruneExpiredClaims();
      this.setClaim(imageId, target);
      return true;
    });
  }

  /** Libera una reserva cuando el envío falló, para permitir reintentar. */
  releaseDelivery(imageId: string, target: string): void {
    const claims = this.deliveryClaims.get(imageId);
    if (!claims) return;
    claims.delete(target);
    if (claims.size === 0) this.deliveryClaims.delete(imageId);
  }

  /**
   * ¿Se entregó ya esta imagen? Sin `target`, responde si se entregó a algún
   * destino; con `target`, solo a ese destino.
   */
  async isDelivered(imageId: string, target?: string): Promise<boolean> {
    return this.withState(async () => {
      const state = await this.readState(this.deps.getConfig().outputDir);
      const record = state.records.find((item) => item.id === imageId);
      if (!record) return false;
      if (target) return this.deliveredToTarget(record, target);
      return Boolean(
        (Array.isArray(record.deliveries) && record.deliveries.length > 0) || record.deliveredAt,
      );
    });
  }

  /**
   * Marca un dibujo como entregado: ya no se vuelve a ofrecer. Se relee el
   * estado dentro de la sección crítica para no pisar entregas concurrentes.
   */
  async markDelivered(id: string, target: string): Promise<void> {
    await this.withState(async () => {
      const config = this.deps.getConfig();
      const state = await this.readState(config.outputDir);
      const record = state.records.find((item) => item.id === id);
      if (!record) return;
      const at = this.now();
      record.deliveredAt = at;
      record.deliveredTo = target;
      const deliveries = Array.isArray(record.deliveries) ? record.deliveries : [];
      if (!deliveries.some((entry) => entry.target === target)) deliveries.push({ target, at });
      record.deliveries = deliveries;
      await this.writeState(config.outputDir, state);
    });
    this.releaseDelivery(id, target);
  }

  /** ¿Consta este destino como entregado en el registro? */
  private deliveredToTarget(record: ImageRecord, target: string): boolean {
    if (Array.isArray(record.deliveries) && record.deliveries.some((entry) => entry.target === target)) {
      return true;
    }
    // Registros antiguos guardaban un único destino.
    return record.deliveredTo === target;
  }

  /** Reserva en curso y vigente para ese destino. */
  private hasActiveClaim(imageId: string, target: string): boolean {
    const claims = this.deliveryClaims.get(imageId);
    const at = claims?.get(target);
    if (at === undefined) return false;
    if (this.now() - at < DELIVERY_CLAIM_TTL_MS) return true;
    this.releaseDelivery(imageId, target);
    return false;
  }

  private setClaim(imageId: string, target: string): void {
    const claims = this.deliveryClaims.get(imageId) ?? new Map<string, number>();
    claims.set(target, this.now());
    this.deliveryClaims.set(imageId, claims);
  }

  /** Descarta reservas caducadas (el consumidor pudo morir sin liberarlas). */
  private pruneExpiredClaims(): void {
    const cutoff = this.now() - DELIVERY_CLAIM_TTL_MS;
    for (const [imageId, claims] of this.deliveryClaims) {
      for (const [target, at] of claims) {
        if (at < cutoff) claims.delete(target);
      }
      if (claims.size === 0) this.deliveryClaims.delete(imageId);
    }
  }

  async findImage(id: string): Promise<ImageRecord | undefined> {
    const config = this.deps.getConfig();
    const state = await this.readState(config.outputDir);
    return state.records.find((record) => record.id === id);
  }

  /** Borra un dibujo del registro y su archivo. Devuelve false si no existe. */
  async removeImage(id: string): Promise<boolean> {
    return this.withState(async () => {
      const config = this.deps.getConfig();
      const state = await this.readState(config.outputDir);
      const index = state.records.findIndex((record) => record.id === id);
      if (index < 0) return false;
      const [record] = state.records.splice(index, 1);
      await this.writeState(config.outputDir, state);
      if (record?.path) await rm(record.path, { force: true }).catch(() => undefined);
      return true;
    });
  }

  generate(input: ImageGenerationRequest): Promise<ImageGenerationResult> {
    return this.generateInner(input);
  }

  private async generateInner(input: ImageGenerationRequest): Promise<ImageGenerationResult> {
    const config = this.deps.getConfig();
    // El worker local mantiene la preferencia actual: no consulta la nube.
    const cloudTarget = config.localEnabled ? null : this.resolveCloudTarget(input.nsfw === true);
    if (!config.enabled && !config.localEnabled && !cloudTarget) {
      throw new Error('generación de imágenes desactivada');
    }
    const prompt = input.prompt.replace(/\s+/g, ' ').trim().slice(0, 1_200);
    if (!prompt) throw new Error('falta el prompt');
    this.assertPromptAllowed(prompt);
    // El filtro lo pone el modelo (Nano Banana). Aquí solo se bloquean
    // menores y escenas sin consentimiento, en assertPromptAllowed.
    // Con el backend local habilitado no depende de Abacus ni de su API key;
    // un destino de nube elegido tampoco usa la configuración clásica.
    if (!config.localEnabled && !config.apiKey && !cloudTarget) {
      throw new Error('falta la API key de imágenes');
    }
    await mkdir(config.outputDir, { recursive: true });
    const state = await this.readState(config.outputDir);
    const parent = input.correctionOf
      ? state.records.find((record) => record.id === input.correctionOf)
      : undefined;
    if (input.correctionOf && !parent) throw new Error('no encuentro la imagen a corregir');
    const corrections = parent ? parent.corrections + 1 : 0;
    if (corrections > config.maxCorrections) {
      throw new Error(`máximo ${config.maxCorrections} correcciones por imagen`);
    }
    // Orden de preferencia de referencias:
    // 1) la imagen que manda la persona (adjunta o citada),
    // 2) la imagen que se está corrigiendo,
    // 3) referencias del panel, barajadas para no repetir siempre el mismo estilo.
    // Se deduplica al final, así que una misma imagen no ocupa dos huecos.
    const sent = input.referenceUrls ?? [];
    const explicit = input.references ?? [];
    // Las referencias de la persona (adjuntas, citadas o el dibujo que se
    // corrige) se separan de las del panel: si el proveedor rechaza alguna,
    // primero se intenta conservar solo la suya. Corregir un dibujo anterior
    // también es «usar la referencia como base».
    const sentReferences = await this.loadUserReferences(config, parent?.path, sent);
    const userReferences = dedupeReferences([...explicit, ...sentReferences], MAX_REFERENCES);
    // Referencias subidas de tono: se rechazan antes de dibujar. El owner
    // puede usar las suyas con <<nsfw>>.
    if (
      userReferences.length > 0 &&
      this.deps.screenNsfw &&
      !this.deps.isOwner?.(input.userId)
    ) {
      const adult = await this.deps
        .screenNsfw(userReferences.slice(0, 3))
        .catch(() => false);
      if (adult) {
        throw new Error('no puedo usar esa imagen como referencia: es contenido adulto');
      }
    }
    const hasSubjectPhoto = userReferences.length > 0;
    // Con foto de la persona, el panel solo aporta un poco de estilo: cuatro
    // referencias ajenas diluían la suya y el resultado no se parecía a nadie.
    // Se dejan sus fotos + 2 del panel, con el tope global.
    const panelCap = hasSubjectPhoto
      ? Math.min(MAX_REFERENCES, Math.max(2, userReferences.length + 2))
      : MAX_REFERENCES;
    // Solo las referencias que pide la persona. Las del panel ya no se cuelan
    // en cada dibujo: ensuciaban el encargo. Única excepción: cuando piden
    // dibujarla a ella, que ahí su propia referencia es la que toca.
    const wantsHer = /\b(neisa|ti misma|tu estilo|mi estilo|tu personaje|de ti)\b/iu.test(
      prompt,
    );
    // Si no piden un estilo concreto y no mandan referencias, se usa el estilo
    // de sus propias imágenes: da un acabado reconocible sin copiar personajes.
    const asksStyle =
      /(estilo|acuarela|óleo|oleo|anime|realista|fotorrealista|c[oó]mic|cómic|3d|pixel|boceto|tinta|blanco y negro|caricatura|l[ií]nea)/iu.test(
        prompt,
      );
    // Su trazo va siempre que no pidan un estilo: una imagen de estilo si hay
    // referencias de personaje (para no competir con ellas) y dos si no hay.
    const useOwnStyle = !asksStyle;
    // Todas sus referencias de estilo, no una muestra: así el trazo sale
    // consistente en cada dibujo.
    const styleRefs = useOwnStyle ? await this.loadReferencePool(config) : [];
    // Para un dibujo de ella misma también van todas (apariencia + trazo).
    const pool = wantsHer ? await this.loadReferencePool(config) : styleRefs;
    const references = dedupeReferences([...userReferences, ...pool], panelCap);
    // El estilo viaja sobre todo en el prompt que escribe el compositor con
    // visión. Al generador se le mandan pocas imágenes para que no manden
    // ellas: con foto de la persona, solo esa; sin foto, dos de estilo.
    // Muchas referencias saturan al modelo: a partir de cuatro se describen en
    // texto y al generador solo se le manda una para el parecido.
    let referenceDigest: string | null = null;
    if (userReferences.length > 3 && this.deps.describeReferences) {
      referenceDigest = await this.deps
        .describeReferences(userReferences.slice(0, 6), {
          omitClothing: false,
          includeScene: false,
        })
        .catch(() => null);
    }
    // Si piden a Neisa, su apariencia canónica va con la pose: la referencia
    // de pose sola borraba el pelo rosa y los lentes.
    const wantsCharacter = wantsHer;
    // Si hay dos referencias y la escena nombra a dos personas (o un espejo),
    // se mandan las dos: con una sola, el segundo personaje se lo inventa.
    const twoSubjects =
      userReferences.length >= 2 &&
      /(espejo|reflejo|reflejada|reflejado|dos|ambas|ambos|las dos|los dos)/iu.test(prompt);
    const styleRef = styleRefs[0];
    const generationReferences = hasSubjectPhoto
      ? dedupeReferences(
          wantsCharacter && pool[0]
            ? [pool[0], userReferences[0]!]
            : [
                ...(twoSubjects ? userReferences.slice(0, 2) : userReferences.slice(0, 1)),
                ...styleRefs,
              ],
          MAX_STYLE_REFERENCES,
        )
      : referenceDigest
        ? userReferences.slice(0, 1)
        : references.slice(0, MAX_STYLE_REFERENCES);
    this.deps.logger.info(
      {
        sent: sent.length,
        explicit: explicit.length,
        parent: Boolean(parent?.path),
        total: references.length,
        toModel: generationReferences.length,
        subject: hasSubjectPhoto,
      },
      'Referencias del dibujo',
    );
    // El prompt final lo escribe un modelo que ve las referencias; si falla,
    // se usa tal cual lo pidió la persona. Con foto de la persona, el
    // compositor mira solo esa foto: las del panel son de estilo y antes le
    // hacían describir a otro personaje.
    let finalPrompt = prompt;
    const composerReferences =
      wantsCharacter && pool[0]
        ? dedupeReferences([pool[0], ...userReferences.slice(0, 2)], 3)
        : hasSubjectPhoto
          ? dedupeReferences([...userReferences.slice(0, 2), ...styleRefs], 4)
          : references.slice(0, 3);
    if (config.visionPrompts && this.deps.composePrompt && composerReferences.length > 0) {
      const composed = await this.deps.composePrompt(prompt, composerReferences, {
        subjectReference: hasSubjectPhoto,
        // Sin foto de la persona, las referencias son solo estilo: no se copia
        // el personaje que salga en ellas.
        styleOnly: !hasSubjectPhoto,
      });
      // Un modelo de visión puede negarse a reescribir la petición y devolver
      // su negativa como texto. Eso no es un prompt de dibujo: si se manda,
      // el generador dibuja literalmente «no puedo ayudarte con esto».
      if (composed && !looksLikeRefusal(composed)) {
        // El compositor tiende a resumir y se come la disposición: quién está
        // en el espejo, cuántas personas hay, qué va a la izquierda. La
        // indicación original se queda pegada al prompt para que el generador
        // no pierda nada de lo que pidió la persona.
        finalPrompt =
          composed.toLowerCase().includes(prompt.toLowerCase().slice(0, 40))
            ? composed
            : `${composed} Indicación literal: ${prompt}`;
      } else if (composed) {
        this.deps.logger.warn(
          { request: prompt.slice(0, 120) },
          'El compositor de prompt se negó; se usa la petición original',
        );
      }
    }
    if (referenceDigest) {
      finalPrompt = `${finalPrompt}. Referencias descritas: ${referenceDigest}`.slice(0, 2_400);
    }
    const fullPrompt = this.buildPrompt(
      finalPrompt,
      Boolean(parent),
      generationReferences.length,
      input.nsfw === true,
      hasSubjectPhoto,
      undefined,
      styleRefs.length > 0,
      config.stylePrompt,
    );
    const run = (promptText: string, refs: Array<{ mime: string; base64: string }>): Promise<RenderedImage> =>
      config.localEnabled
        ? this.requestLocal(config, promptText, refs, input.engineOverride, input.nsfw)
        : cloudTarget
          ? this.requestCloud(config, cloudTarget, promptText, refs, input.nsfw)
          : this.requestImage(config, promptText, refs);
    let rendered: RenderedImage;
    try {
      rendered = await run(fullPrompt, generationReferences);
    } catch (error) {
      if (!isInputReferenceRejection(error) || generationReferences.length === 0) throw error;
      this.deps.logger.warn(
        {
          err: error,
          providerId: cloudTarget?.providerId,
          model: cloudTarget?.model,
          userReferences: userReferences.length,
          total: references.length,
        },
        'El proveedor rechazó las referencias; se reintenta conservando al personaje',
      );
      rendered = await this.retryWithoutRejectedReferences({
        input,
        finalPrompt,
        correction: Boolean(parent),
        fullPrompt,
        userReferences,
        references,
        run,
      });
    }
    // Antes de darla por buena, se mira: si no coincide con el encargo, se
    // reintenta una vez con el problema concreto. El adulto no se revisa con
    // visión para no chocar con el filtro del modelo.
    let verification: { ok: boolean; problems?: string } | null = null;
    if (this.deps.verifyImage && !input.nsfw) {
      const check = await this.deps
        .verifyImage({
          request: prompt,
          image: { mime: rendered.data.contentType, base64: rendered.data.bytes.toString('base64') },
        })
        .catch(() => null);
      verification = check;
      if (check && !check.ok) {
        this.deps.logger.warn(
          { problems: check.problems, prompt: prompt.slice(0, 120) },
          'El dibujo no coincide con el encargo; se reintenta',
        );
        const fixed = await run(
          `${fullPrompt} Corrige esto del intento anterior: ${check.problems ?? 'no sigue el encargo'}`,
          generationReferences,
        ).catch(() => null);
        if (fixed) {
          rendered = fixed;
          verification = await this.deps
            .verifyImage({
              request: prompt,
              image: {
                mime: fixed.data.contentType,
                base64: fixed.data.bytes.toString('base64'),
              },
            })
            .catch(() => null);
        }
      }
    }
    const { data, model, providerId } = rendered;
    const id = newId('image');
    const extension = this.extensionFor(data.contentType, data.url);
    const path = join(config.outputDir, `${id}${extension}`);
    await writeFile(path, data.bytes);
    const record: ImageRecord = {
      id,
      ...(input.guildId ? { guildId: input.guildId } : {}),
      channelId: input.channelId,
      userId: input.userId,
      prompt,
      promptUsed: finalPrompt,
      model,
      ...(input.nsfw ? { nsfw: true } : {}),
      ...(providerId ? { providerId } : {}),
      path,
      ...(parent ? { parentId: parent.id } : {}),
      ...(input.requestKey ? { requestKey: input.requestKey } : {}),
      corrections,
      ...(verification ? { verification } : {}),
      createdAt: this.now(),
    };
    // Se relee el estado dentro de la sección crítica: una entrega marcada
    // mientras se generaba no se pierde al persistir el registro nuevo.
    await this.withState(async () => {
      const latest = await this.readState(config.outputDir);
      latest.records.push(record);
      await this.writeState(config.outputDir, latest);
    });
    this.deps.logger.info(
      { imageId: id, model, ...(providerId ? { providerId } : {}), corrections },
      'Dibujo generado',
    );
    return {
      id,
      path,
      model,
      ...(providerId ? { providerId } : {}),
      prompt,
      corrections,
      ...(verification ? { verification } : {}),
      ...(record.nsfw ? { nsfw: true } : {}),
    };
  }

  /** Resuelve el destino del dashboard sin tumbar el servicio si falla. */
  private resolveCloudTarget(nsfw = false): CloudImageTarget | null {
    const resolve = this.deps.resolveCloudTarget;
    if (!resolve) return null;
    try {
      const target = resolve(nsfw);
      if (!target || !target.baseUrl.trim() || !target.model.trim()) return null;
      return target;
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'No se pudo resolver el proveedor de imagen elegido');
      return null;
    }
  }

  /**
   * Camino remoto con el proveedor/modelo elegido en el dashboard. Si el
   * proveedor falla de forma reintentable y hay backend clásico configurado,
   * se conserva el comportamiento anterior.
   */
  private async requestCloud(
    config: ImageConfig,
    target: CloudImageTarget,
    prompt: string,
    references: Array<{ mime: string; base64: string }>,
    nsfw = false,
  ): Promise<{
    data: { bytes: Buffer; contentType: string; url?: string };
    model: string;
    providerId?: string;
  }> {
    const style = imageApiStyleFor(target.providerId, target.model);
    const acceptedReferences = imageStyleAcceptsReferences(style, target.model, target.providerId)
      ? references
      : [];
    // El modelo se elige por el tipo de petición, no solo por el panel.
    const picked = pickImageModel(target.providerId, prompt, target.model, nsfw);
    const effective = picked === target.model ? target : { ...target, model: picked };
    if (picked !== target.model) {
      this.deps.logger.info(
        { providerId: target.providerId, model: picked },
        'Modelo de imagen elegido por el tipo de petición',
      );
    }
    try {
      const size = sizeForPrompt(prompt);
      const result = await generateCloudImage(effective, {
        prompt,
        ...(size ? { size } : {}),
        nsfw,
        timeoutMs: config.timeoutMs,
        ...(acceptedReferences.length > 0 ? { references: acceptedReferences } : {}),
        fetchImpl: this.fetchImpl,
      });
      return {
        data: { bytes: result.data, contentType: result.mime },
        model: result.model,
        providerId: effective.providerId,
      };
    } catch (error) {
      // El rechazo de la imagen de entrada se maneja arriba, en
      // `retryWithoutRejectedReferences`: allí se distingue la referencia de la
      // persona de las del panel y se conserva su apariencia.
      const message = error instanceof Error ? error.message : String(error);
      // El modelo elegido puede no existir, o negarse por su filtro de
      // contenido. En ambos casos se prueba el de respaldo, que suele ser más
      // permisivo. Una referencia rechazada NO entra aquí: eso se resuelve
      // arriba describiendo a la persona.
      const inputRejected = isInputReferenceRejection(error);
      const shouldFallback =
        !inputRejected &&
        /model|not found|404|unsupported|sensitive|nsfw|policy|safety|moderation|blocked|content/i.test(
          message,
        );
      if (shouldFallback) {
        const fallbackSize = sizeForPrompt(prompt);
        for (const alt of config.fallbackModels) {
          if (alt === effective.model) continue;
          try {
            const result = await generateCloudImage(
              { ...effective, model: alt },
              {
                prompt,
                ...(fallbackSize ? { size: fallbackSize } : {}),
                nsfw,
                timeoutMs: config.timeoutMs,
                ...(acceptedReferences.length > 0 ? { references: acceptedReferences } : {}),
                fetchImpl: this.fetchImpl,
              },
            );
            this.deps.logger.warn(
              { from: effective.model, to: alt },
              'El modelo de imagen no estaba disponible; se usó el de respaldo',
            );
            return {
              data: { bytes: result.data, contentType: result.mime },
              model: result.model,
              providerId: effective.providerId,
            };
          } catch {
            // siguiente respaldo
          }
        }
      }
      const retryable = error instanceof ImageProviderError && error.retryable;
      if (retryable && config.enabled) {
        this.deps.logger.warn(
          { err: error, providerId: target.providerId, model: target.model },
          'El proveedor de imagen elegido falló; se usa el backend remoto clásico',
        );
        return this.requestImage(config, prompt, references);
      }
      throw error;
    }
  }

  /**
   * El proveedor rechazó una imagen de entrada. Se intenta, en orden:
   * 1) dejar solo la foto de la persona (las del panel suelen ser el motivo),
   * 2) describir su apariencia y composición con visión y dibujar sin imágenes.
   * El bloque NSFW del prompt no se toca en ninguno de los dos pasos.
   */
  private async retryWithoutRejectedReferences(args: {
    input: ImageGenerationRequest;
    finalPrompt: string;
    correction: boolean;
    fullPrompt: string;
    userReferences: Array<{ mime: string; base64: string }>;
    references: Array<{ mime: string; base64: string }>;
    run: (
      prompt: string,
      references: Array<{ mime: string; base64: string }>,
    ) => Promise<RenderedImage>;
  }): Promise<RenderedImage> {
    const { input, finalPrompt, correction, fullPrompt, userReferences, references, run } = args;
    // Si el panel fue el que disparó el filtro, la foto de la persona todavía
    // puede pasar sola y el resultado se parece de verdad a quien pidió.
    if (userReferences.length > 0 && references.length > userReferences.length) {
      try {
        this.deps.logger.info(
          { userReferences: userReferences.length },
          'Se reintenta solo con la referencia de la persona',
        );
        return await run(fullPrompt, userReferences);
      } catch (error) {
        if (!isInputReferenceRejection(error)) throw error;
        this.deps.logger.warn(
          { err: error },
          'La referencia de la persona también fue rechazada; se describe su apariencia',
        );
      }
    }
    let appearance: string | null = null;
    if (userReferences.length > 0 && this.deps.describeReferences) {
      try {
        appearance = await this.deps.describeReferences(userReferences, {
          omitClothing: input.nsfw === true,
          includeScene: true,
        });
      } catch (error) {
        this.deps.logger.warn({ err: error }, 'No se pudo describir la referencia rechazada');
      }
    }
    const prompt = this.buildPrompt(
      finalPrompt,
      correction,
      0,
      input.nsfw === true,
      false,
      appearance ?? undefined,
    );
    this.deps.logger.info(
      { described: Boolean(appearance), userReferences: userReferences.length },
      'Se reintenta sin imágenes de referencia',
    );
    return run(prompt, []);
  }

  private async requestImage(
    config: ImageConfig,
    prompt: string,
    references: Array<{ mime: string; base64: string }>,
  ): Promise<{
    data: { bytes: Buffer; contentType: string; url?: string };
    model: string;
    providerId?: string;
  }> {
    const models = [...new Set([config.model, ...config.fallbackModels])];
    let lastError: unknown;
    for (const model of models) {
      try {
        const content: Array<Record<string, unknown>> = [{ type: 'text', text: prompt }];
        for (const reference of references) {
          content.push({
            type: 'image_url',
            image_url: { url: `data:${reference.mime};base64,${reference.base64}` },
          });
        }
        const response = await this.fetchImpl(config.apiUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${config.apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content }],
            modalities: ['image'],
            image_config: { num_images: 1, rewrite_prompt: false },
          }),
          signal: AbortSignal.timeout(config.timeoutMs),
        });
        const raw = await response.text();
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${raw.slice(0, 300)}`);
        }
        const payload = JSON.parse(raw) as {
          choices?: Array<{ message?: { images?: Array<{ image_url?: { url?: string } }> } }>;
        };
        const url = payload.choices?.[0]?.message?.images?.[0]?.image_url?.url;
        if (!url) throw new Error('respuesta sin imagen');
        const downloaded = await this.fetchImage(url, config.timeoutMs);
        return { data: downloaded, model };
      } catch (error) {
        lastError = error;
        this.deps.logger.debug(
          { err: error, model },
          'Modelo de imagen falló; se prueba el siguiente',
        );
      }
    }
    throw lastError instanceof Error ? lastError : new Error('no se pudo generar la imagen');
  }

  private async requestLocal(
    config: ImageConfig,
    prompt: string,
    references: Array<{ mime: string; base64: string }>,
    engineOverride?: 'flux2' | 'flux2-nsfw' | 'sdxl' | 'kontext' | 'qwen',
    nsfw = false,
  ): Promise<{
    data: { bytes: Buffer; contentType: string; url?: string };
    model: string;
    providerId?: string;
  }> {
    // Si es NSFW y no se forzó un motor concreto, preferimos el engine NSFW.
    const effectiveOverride =
      engineOverride ?? (nsfw ? 'flux2-nsfw' : undefined);

    const client = new ComfyUiClient(() => config, { logger: this.deps.logger, fetchImpl: this.fetchImpl });
    // Las referencias se mandan de verdad a ComfyUI (IPAdapter), no solo
    // descritas en el prompt: así se replica la técnica y la paleta reales.
    const result = await client.generate(
      prompt,
      references.map((reference) => ({ mime: reference.mime, base64: reference.base64 })),
      effectiveOverride,
    );
    const engine = effectiveOverride ?? config.localEngine;
    this.deps.logger.info(
      { engine, references: references.length, nsfw },
      'Dibujo generado en local',
    );
    return { data: result, model: `local:${engine}` };
  }

  private async fetchImage(
    url: string,
    timeoutMs: number,
  ): Promise<{ bytes: Buffer; contentType: string; url?: string }> {
    if (url.startsWith('data:')) {
      const match = /^data:([^;]+);base64,(.+)$/s.exec(url);
      if (!match?.[1] || !match[2]) throw new Error('imagen base64 inválida');
      return { bytes: Buffer.from(match[2], 'base64'), contentType: match[1] };
    }
    const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`descarga de imagen HTTP ${response.status}`);
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'image/png',
      url,
    };
  }

  /**
   * Referencias que aporta la persona: el dibujo que se corrige (si lo hay) y
   * las URLs de imagen de su mensaje. Se deduplican y quedan antes que el
   * panel; si el proveedor las rechaza, este es el grupo que se intenta
   * conservar.
   */
  private async loadUserReferences(
    config: ImageConfig,
    parentPath?: string,
    extraUrls: string[] = [],
  ): Promise<Array<{ mime: string; base64: string }>> {
    const refs: Array<{ mime: string; base64: string }> = [];
    // Seedream 4.5 acepta hasta 14, pero el filtro de entrada de Replicate se
    // dispara antes con listas largas. Seis referencias distintas cubren la
    // identidad y la pose sin arriesgar un rechazo.
    const maxReferences = MAX_REFERENCES;
    const seen = new Set<string>();
    const push = (mime: string, base64: string): void => {
      if (refs.length >= maxReferences) return;
      const digest = createHash('sha256').update(base64).digest('hex');
      if (seen.has(digest)) return;
      seen.add(digest);
      refs.push({ mime, base64 });
    };
    const addPath = async (path: string): Promise<void> => {
      if (refs.length >= maxReferences) return;
      try {
        const bytes = await readFile(path);
        const ext = extname(path).toLowerCase();
        push(ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg', bytes.toString('base64'));
      } catch (error) {
        this.deps.logger.debug({ err: error, path }, 'No se pudo leer la referencia de la persona');
      }
    };
    if (parentPath) await addPath(parentPath);
    for (const url of extraUrls) {
      if (refs.length >= maxReferences) break;
      try {
        if (url.startsWith('data:')) {
          const match = /^data:([^;]+);base64,(.+)$/s.exec(url);
          if (!match?.[1] || !match[2]) continue;
          push(match[1], match[2]);
          continue;
        }
        const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(config.timeoutMs) });
        if (!response.ok) continue;
        const bytes = Buffer.from(await response.arrayBuffer());
        // Discord a veces sirve el adjunto como octet-stream o sin tipo: la
        // firma real manda. Descartarlo aquí hacía que el panel sustituyera a
        // la foto de la persona sin avisar.
        const headerMime = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
        const mime = sniffImageMime(bytes) || headerMime;
        if (!mime.startsWith('image/')) continue;
        push(mime, bytes.toString('base64'));
      } catch (error) {
        this.deps.logger.debug({ err: error }, 'No se pudo leer la referencia externa de la persona');
      }
    }
    return refs;
  }

  /**
   * Referencias del panel y del entorno, barajadas. Se usan para rellenar los
   * huecos que deja la imagen que manda la persona, sin fijar siempre el mismo
   * estilo.
   */
  private async loadReferencePool(
    config: ImageConfig,
  ): Promise<Array<{ mime: string; base64: string }>> {
    const out: Array<{ mime: string; base64: string }> = [];
    const all = await this.listReferenceImages();
    // La referencia llamada «Neisa» va siempre primera: es su apariencia.
    const canonical = all.find((reference) => /^neisa$/i.test(reference.name ?? ''));
    const ordered = canonical
      ? [canonical, ...shuffle(all.filter((reference) => reference.id !== canonical.id))]
      : shuffle(all);
    for (const reference of ordered) {
      const path = join(this.referenceDir(config), `${reference.id}${extensionOfMime(reference.mime)}`);
      try {
        const bytes = await readFile(path);
        out.push({ mime: reference.mime, base64: bytes.toString('base64') });
      } catch (error) {
        this.deps.logger.debug({ err: error, path }, 'No se pudo leer referencia del panel');
      }
    }
    for (const path of shuffle(config.styleReferences)) {
      try {
        const bytes = await readFile(path);
        const ext = extname(path).toLowerCase();
        out.push({
          mime: ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg',
          base64: bytes.toString('base64'),
        });
      } catch (error) {
        this.deps.logger.debug({ err: error, path }, 'No se pudo leer referencia del entorno');
      }
    }
    return out;
  }

  private referenceDir(config: ImageConfig): string {
    return join(config.outputDir, 'references');
  }

  /** Referencias fijas que acompañan a cada dibujo. */
  async listReferenceImages(): Promise<ReferenceImage[]> {
    const dir = this.referenceDir(this.deps.getConfig());
    try {
      const parsed = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8')) as unknown;
      return Array.isArray(parsed)
        ? parsed.filter(
            (entry): entry is ReferenceImage =>
              typeof entry === 'object' &&
              entry !== null &&
              typeof (entry as ReferenceImage).id === 'string' &&
              typeof (entry as ReferenceImage).mime === 'string',
          )
        : [];
    } catch {
      return [];
    }
  }

  /** Guarda una referencia tras comprobar que de verdad es una imagen. */
  async addReferenceImage(input: { name: string; data: Buffer }): Promise<ReferenceImage> {
    if (input.data.length === 0) throw new Error('la imagen está vacía');
    if (input.data.length > MAX_REFERENCE_BYTES) throw new Error('la imagen supera los 8 MB');
    const mime = sniffImageMime(input.data);
    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') {
      throw new Error('solo se aceptan imágenes PNG, JPEG o WEBP');
    }
    const current = await this.listReferenceImages();
    if (current.length >= MAX_REFERENCE_IMAGES) {
      throw new Error(`máximo ${MAX_REFERENCE_IMAGES} imágenes de referencia`);
    }
    const dir = this.referenceDir(this.deps.getConfig());
    await mkdir(dir, { recursive: true });
    const reference: ReferenceImage = {
      id: newId('ref'),
      name: input.name.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 80) || 'referencia',
      mime,
      bytes: input.data.length,
      createdAt: Date.now(),
    };
    await writeFile(join(dir, `${reference.id}${extensionOfMime(mime)}`), input.data);
    await writeFile(join(dir, 'index.json'), JSON.stringify([...current, reference], null, 2));
    return reference;
  }

  async readReferenceImage(id: string): Promise<{ reference: ReferenceImage; data: Buffer } | null> {
    const reference = (await this.listReferenceImages()).find((entry) => entry.id === id);
    if (!reference) return null;
    try {
      const dir = this.referenceDir(this.deps.getConfig());
      return {
        reference,
        data: await readFile(join(dir, `${reference.id}${extensionOfMime(reference.mime)}`)),
      };
    } catch {
      return null;
    }
  }

  async removeReferenceImage(id: string): Promise<boolean> {
    const current = await this.listReferenceImages();
    const reference = current.find((entry) => entry.id === id);
    if (!reference) return false;
    const dir = this.referenceDir(this.deps.getConfig());
    await unlink(join(dir, `${reference.id}${extensionOfMime(reference.mime)}`)).catch(() => undefined);
    await writeFile(
      join(dir, 'index.json'),
      JSON.stringify(current.filter((entry) => entry.id !== id), null, 2),
    );
    return true;
  }

  /**
   * Construye el prompt final.
   * Cuando `nsfw === true` se fuerza una descripción muy explícita de anatomía
   * sin forzar desnudos que la escena no pide.
   */
  private buildPrompt(
    prompt: string,
    correction: boolean,
    references: number,
    nsfw = false,
    subjectReference = false,
    appearance?: string,
    withStyleReference = false,
    styleDescription?: string,
  ): string {
    // Con una foto enviada por la persona, la referencia manda sobre el
    // personaje: se conserva su identidad y no se inventa otro. Sin foto,
    // las referencias del panel son solo de estilo.
    const style = subjectReference
      ? 'Usa la imagen de referencia como base del personaje: conserva su rostro, rasgos, color de pelo, complexión y accesorios. Cambia la ropa solo si la indicación lo pide. Adapta la pose y la escena a la indicación sin cambiar quién es.'
      : references
        ? 'Mantén el estilo descrito en la indicación: técnica de dibujo, tipo de trazo, paleta, iluminación, proporciones y textura. No copies la composición ni el personaje; haz una ilustración original.'
        : 'Dibujo digital original hecho a mano, estilo ilustración personal, línea limpia, paleta intensa y expresiva.';

    const base = [
      correction
        ? 'Corrige el dibujo anterior siguiendo la indicación, manteniendo el mismo estilo y personaje.'
        : 'Dibuja lo que se pide.',
      ...(withStyleReference
        ? [
            'ESTILO OBLIGATORIO: la imagen adjunta define el trazo, la paleta y el sombreado. ' +
              'Cópialos exactamente; no los suavices ni los cambies por un acabado genérico.',
          ]
        : []),
      style,
      `Indicación: ${prompt}`,
    ];

    if (appearance) {
      base.push(`Apariencia y composición que hay que mantener: ${appearance}.`);
    }

    // El estilo configurado viaja siempre, aunque el compositor falle: antes
    // dependía de él y sin compositor el dibujo salía genérico.
    if (styleDescription && styleDescription.trim()) {
      base.push(`Estilo de dibujo obligatorio: ${styleDescription.trim()}`);
    }

    if (withStyleReference) {
      // Sin esto el modelo ignora la imagen de estilo y devuelve algo genérico.
      base.push(
        'La imagen adjunta es SOLO referencia de estilo: imita su técnica de dibujo, su tipo de trazo, ' +
          'su paleta y su forma de iluminar. No copies su contenido, su pose ni a sus personajes. ' +
          'Usa exactamente ese acabado para la escena que se pide.',
      );
    }

    // Dos personajes en la misma escena: el modelo tiende a fundirlos y les
    // pone la misma cara. Se pide explícitamente que sean distintos.
    if (/(espejo|reflejo|dos personajes|dos chicas|dos mujeres|una frente a)/iu.test(prompt)) {
      base.push(
        'Hay dos personajes distintos en la escena. Cada uno conserva su cara, su peinado y su ropa: ' +
          'no les pongas el mismo rostro, no los fundas en uno ni les cambies el atuendo entre ellos.',
      );
    }

    // El vestuario no se toca: el compositor tendía a convertir uniformes en
    // lencería y el dibujo salía «antojando» sin que nadie lo pidiera.
    base.push(
      'Vestuario: el que se indica o el de la referencia. Si la indicación pide cambiarlo, ' +
        'cámbialo tal cual la pide. Lo que no se hace es sustituirlo por lencería, ropa interior, ' +
        'bañador ni transparencias si nadie lo pidió.',
    );

    if (nsfw) {
      // Adulto permitido, pero sin forzar desnudos que la escena no pide: la
      // anatomía aparece solo si la pose, el encuadre o la indicación la dejan
      // ver. Antes se pedían pezones y genitales «sí o sí» y salían donde no
      // tocaba, incluso con ropa o con la referencia tapada.
      base.push(
        'Contenido adulto sin censura, anatomía natural y coherente con la escena. ' +
          'Muestra solo lo que la pose, el encuadre y la ropa dejan ver: si algo tapa la anatomía, ' +
          'no la inventes, no la destapes ni la insinúes con transparencias. ' +
          'No añadas pezones ni genitales por defecto; aparecen únicamente cuando la indicación los pide ' +
          'o cuando la anatomía visible los muestra de forma natural. ' +
          'Respeta la ropa, el cuerpo y los rasgos de la referencia tal como están. ' +
          'Anatomía correcta, uncensored de forma natural: no forced nudity, no extra anatomy.',
      );
    }

    base.push(
      'Sin texto ni marcas de agua. No escribas el nombre del personaje, ni títulos, ni carteles: ' +
        'nada de letras en la imagen. Composición clara, good anatomy, alta calidad.',
    );

    return base.join(' ');
  }

  private assertPromptAllowed(prompt: string): void {
    // Se permite arte adulto explícito/artístico entre adultos, pero se
    // bloquean siempre menores y escenas sin consentimiento.
    if (
      /\b(?:menor|menores|niñ[oa]s?|child|children|underage|adolescente|toddler|infantil|pedo)\b[\s\S]{0,60}\b(?:sexo|sexual|desnud[oa]|erótic[oa]|porn|nude|18\+|explicit)\b/iu.test(
        prompt,
      ) ||
      /\b(?:violación|violacion|non[- ]?consensual|sin consentimiento|sin su consentimiento|a la fuerza|forzad[oa]|dormid[oa]|inconsciente)\b/iu.test(prompt)
    ) {
      throw new Error('no puedo generar contenido con menores ni escenas sin consentimiento');
    }
  }

  private async readState(outputDir: string): Promise<ImageState> {
    try {
      const parsed = JSON.parse(await readFile(join(outputDir, 'state.json'), 'utf8')) as ImageState;
      return { records: Array.isArray(parsed.records) ? parsed.records : [] };
    } catch {
      return { records: [] };
    }
  }

  private async writeState(outputDir: string, state: ImageState): Promise<void> {
    const target = join(outputDir, 'state.json');
    const temp = `${target}.${process.pid}.tmp`;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(temp, JSON.stringify(state), 'utf8');
    await rename(temp, target);
  }

  private extensionFor(contentType: string, url?: string): string {
    if (contentType.includes('jpeg')) return '.jpg';
    if (contentType.includes('webp')) return '.webp';
    if (contentType.includes('gif')) return '.gif';
    const ext = url ? extname(new URL(url, 'https://x').pathname).toLowerCase() : '';
    return ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) ? ext : '.png';
  }
}

function extensionOfMime(mime: string): string {
  return mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
}

/**
 * Detecta cuando el compositor devolvió una negativa en vez de un prompt.
 *
 * El modelo de visión a veces contesta «no puedo ayudarte con esto» y ese
 * texto acaba enviándose como descripción del dibujo. Se reconocen las
 * fórmulas habituales en español e inglés al principio del texto.
 */

/** Tamaño pedido en el encargo; si no dice nada, el modelo decide. */
export function sizeForPrompt(prompt: string): string | undefined {
  if (/(vertical|retrato|de pie|formato vertical)/iu.test(prompt)) return '1024x1536';
  if (/(horizontal|apaisado|panor[aá]mic|formato horizontal)/iu.test(prompt)) return '1536x1024';
  return undefined;
}

export function looksLikeRefusal(text: string): boolean {
  const head = text.trim().toLowerCase().slice(0, 220);
  if (!head) return true;
  const patterns = [
    /^no puedo (ayudarte|hacer|generar|crear|redactar|escribir|proporcionar|cumplir|atender|colaborar)/,
    /^no (genero|escribo|redacto|creo|produzco) (prompts|descripciones|textos)/,
    /^no voy a (redactar|generar|crear|escribir|ayudarte)/,
    /^lo siento[,.]? (pero )?no (puedo|voy a)/,
    /^no estoy (en condiciones|segura?|autorizad[oa])/,
    /^me niego a/,
    /^i (?:can(?:no|not|['’]t)|won['’]t|will not) (?:fulfill|provide|assist|comply|help|create|generate|write|produce|do)/,
    /^i(?:['’]m| am) (?:not able|unable) to/,
    /^i (?:am|['’]m) (?:programmed|designed|built) to be/,
    /^sorry[,.]? (?:but )?i (?:can(?:no|not|['’]t)|won['’]t)/,
    /^(?:my|our) (?:safety )?(?:guidelines|policies|policy) (?:strictly )?prohibit/,
  ];
  return patterns.some((pattern) => pattern.test(head));
}

/** Tope de referencias distintas que se mandan al modelo de imagen. */
const MAX_REFERENCES = 6;
/** Tope de imágenes de estilo que se mandan al generador. */
const MAX_STYLE_REFERENCES = 8;

/** Copia barajada (Fisher-Yates). No muta el arreglo original. */
function shuffle<T>(input: readonly T[]): T[] {
  const out = [...input];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Deja solo referencias distintas (por SHA-256 del contenido) y como mucho
 * `max`. Se aplica a cualquier origen, incluido `input.references` directo.
 */
function dedupeReferences(
  refs: Array<{ mime: string; base64: string }>,
  max: number,
): Array<{ mime: string; base64: string }> {
  const seen = new Set<string>();
  const out: Array<{ mime: string; base64: string }> = [];
  for (const ref of refs) {
    if (out.length >= max) break;
    const digest = createHash('sha256').update(ref.base64).digest('hex');
    if (seen.has(digest)) continue;
    seen.add(digest);
    out.push(ref);
  }
  return out;
}

/**
 * El proveedor rechazó la imagen de entrada (no el prompt). Replicate responde
 * `InputImageSensitiveContentDetected`; otros devuelven el mismo texto.
 * Se reconoce el motivo para reintentar sin referencias.
 */
function isInputReferenceRejection(error: unknown): boolean {
  // El proveedor trunca el mensaje, así que el código tipado manda; el texto
  // queda como respaldo para errores que no pasaron por normalizeError.
  if (error instanceof ImageProviderError && error.code === 'input_sensitive') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /InputImageSensitiveContentDetected|input image may contain sensitive|flagged as sensitive/i.test(
    message,
  );
}