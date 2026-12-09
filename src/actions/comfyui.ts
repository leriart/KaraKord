import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Logger } from '../logger.js';
import type { ImageConfig } from '../config.js';

/** Resultado de una generación local: bytes ya leídos del disco. */
export interface LocalImageResult {
  bytes: Buffer;
  contentType: string;
}

interface ComfyWorkflowNode {
  class_type: string;
  inputs: Record<string, unknown>;
}

/**
 * Cliente mínimo de ComfyUI. Encola un workflow Flux o SDXL en el servidor
 * local (127.0.0.1 por defecto), espera a que termine y devuelve el PNG.
 *
 * No ejecuta código del servidor: solo habla HTTP con la API pública de
 * ComfyUI (/prompt, /history, /view). El servidor debe escuchar solo en
 * loopback; el worker local se encarga del transporte hasta el VPS.
 */
export class ComfyUiClient {
  constructor(
    private readonly getConfig: () => ImageConfig,
    private readonly deps: { logger: Logger; fetchImpl?: typeof fetch },
  ) {}

  private get fetchImpl(): typeof fetch {
    return this.deps.fetchImpl ?? fetch;
  }

  /**
   * Genera una imagen con el backend local. `mode` decide el workflow:
   * `flux` usa el modelo de difusión fp8; `sdxl` usa el checkpoint de
   * ilustración. Si el modo pedido falla, se intenta el otro.
   */
  async generate(prompt: string): Promise<LocalImageResult> {
    const config = this.getConfig();
    if (!config.localEnabled) throw new Error('generación local desactivada');
    const modes: Array<'flux' | 'sdxl'> = [];
    const preferred = config.localModel === 'sdxl' ? 'sdxl' : 'flux';
    modes.push(preferred);
    modes.push(preferred === 'flux' ? 'sdxl' : 'flux');
    let lastError: unknown;
    for (const mode of modes) {
      try {
        return await this.runOnce(config, prompt, mode);
      } catch (error) {
        lastError = error;
        this.deps.logger.warn({ err: error, mode }, 'Generación local falló; se prueba el otro modelo');
      }
    }
    throw lastError instanceof Error ? lastError : new Error('no se pudo generar en local');
  }

  private async runOnce(
    config: ImageConfig,
    prompt: string,
    mode: 'flux' | 'sdxl',
  ): Promise<LocalImageResult> {
    const workflow = mode === 'flux' ? this.fluxWorkflow(prompt, config) : this.sdxlWorkflow(prompt, config);
    const base = config.localUrl.replace(/\/+$/, '');
    const clientId = `karakord-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const queued = await this.postJson<{ prompt_id?: string; error?: unknown }>(`${base}/prompt`, {
      prompt: workflow,
      client_id: clientId,
    });
    const promptId = queued.prompt_id;
    if (!promptId) throw new Error(`ComfyUI rechazó el workflow: ${JSON.stringify(queued.error ?? queued).slice(0, 300)}`);

    const deadline = Date.now() + config.localTimeoutMs;
    let filename: string | undefined;
    let subfolder = '';
    while (Date.now() < deadline) {
      const history = await this.getJson<Record<string, unknown>>(`${base}/history/${promptId}`);
      const entry = history[promptId] as
        | { outputs?: Record<string, { images?: Array<{ filename?: string; subfolder?: string }> }> }
        | undefined;
      if (entry?.outputs) {
        for (const output of Object.values(entry.outputs)) {
          const image = output.images?.[0];
          if (image?.filename) {
            filename = image.filename;
            subfolder = image.subfolder ?? '';
            break;
          }
        }
        if (filename) break;
      }
      await sleep(1_500);
    }
    if (!filename) throw new Error('ComfyUI no devolvió imagen antes del límite');

    const view = new URL(`${base}/view`);
    view.searchParams.set('filename', filename);
    if (subfolder) view.searchParams.set('subfolder', subfolder);
    view.searchParams.set('type', 'output');
    const response = await this.fetchImpl(view, {
      signal: AbortSignal.timeout(config.localTimeoutMs),
    });
    if (!response.ok) throw new Error(`descarga de ComfyUI HTTP ${response.status}`);
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'image/png',
    };
  }

  /** Workflow Flux: UNet fp8 + CLIP doble + VAE aparte. */
  private fluxWorkflow(prompt: string, config: ImageConfig): Record<string, ComfyWorkflowNode> {
    return {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: config.localFluxModel, weight_dtype: 'default' } },
      '2': {
        class_type: 'DualCLIPLoader',
        inputs: { clip_name1: config.localT5Model, clip_name2: config.localClipModel, type: 'flux' },
      },
      '3': { class_type: 'VAELoader', inputs: { vae_name: config.localVaeModel } },
      '4': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
      '5': { class_type: 'EmptySD3LatentImage', inputs: { width: 832, height: 1216, batch_size: 1 } },
      '6': {
        class_type: 'KSampler',
        inputs: {
          seed: randomSeed(),
          steps: 20,
          cfg: 1,
          sampler_name: 'euler',
          scheduler: 'simple',
          denoise: 1,
          model: ['1', 0],
          positive: ['4', 0],
          negative: ['4', 0],
          latent_image: ['5', 0],
        },
      },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
      '8': { class_type: 'SaveImage', inputs: { filename_prefix: 'karakord', images: ['7', 0] } },
    };
  }

  /** Workflow SDXL: checkpoint único, CLIP integrado. */
  private sdxlWorkflow(prompt: string, config: ImageConfig): Record<string, ComfyWorkflowNode> {
    return {
      '1': {
        class_type: 'CheckpointLoaderSimple',
        inputs: { ckpt_name: config.localSdxlModel },
      },
      '2': {
        class_type: 'CLIPTextEncode',
        inputs: { text: prompt, clip: ['1', 1] },
      },
      '3': {
        class_type: 'CLIPTextEncode',
        inputs: {
          text: 'baja calidad, borroso, deformado, texto, marca de agua, mala anatomia',
          clip: ['1', 1],
        },
      },
      '4': { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216, batch_size: 1 } },
      '5': {
        class_type: 'KSampler',
        inputs: {
          seed: randomSeed(),
          steps: 28,
          cfg: 6,
          sampler_name: 'dpmpp_2m',
          scheduler: 'karras',
          denoise: 1,
          model: ['1', 0],
          positive: ['2', 0],
          negative: ['3', 0],
          latent_image: ['4', 0],
        },
      },
      '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
      '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'karakord', images: ['6', 0] } },
    };
  }

  private async postJson<T>(url: string, body: unknown): Promise<T> {
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`ComfyUI HTTP ${response.status}: ${text.slice(0, 300)}`);
    }
    return (await response.json()) as T;
  }

  private async getJson<T>(url: string): Promise<T> {
    const response = await this.fetchImpl(url);
    if (!response.ok) throw new Error(`ComfyUI HTTP ${response.status}`);
    return (await response.json()) as T;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}

/** Reexportado para el worker que corre fuera del bot. */
export async function readImageFile(path: string): Promise<LocalImageResult> {
  const bytes = await readFile(path === '' ? join(tmpdir(), 'missing') : path);
  return { bytes, contentType: 'image/png' };
}
