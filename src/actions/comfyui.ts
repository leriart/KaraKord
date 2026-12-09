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

/** Imagen de referencia ya codificada como base64 (para subir a ComfyUI). */
export interface LocalReference {
  mime: string;
  base64: string;
}

/**
 * Cliente mínimo de ComfyUI. Encola un workflow en el servidor local
 * (127.0.0.1 por defecto), espera a que termine y devuelve el PNG.
 *
 * Motor: Flux Kontext dev. A diferencia de IPAdapter (que solo existe para
 * SDXL/SD1.5 y no entiende Chroma), Kontext acepta imágenes de referencia
 * como latent condicionante de forma nativa. Eso permite replicar el estilo
 * de las referencias sin plugins ni adaptadores.
 *
 * No ejecuta código del servidor: solo habla HTTP con la API pública de
 * ComfyUI (/prompt, /history, /view, /upload/image). El servidor debe
 * escuchar solo en loopback; el túnel se encarga del transporte al VPS.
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
   * Genera una imagen. Las `references` se envían a Kontext como latent de
   * referencia, que es lo que transfiere el estilo real (línea, paleta,
   * proporciones) en vez de solo describirlo en el texto.
   */
  async generate(
    prompt: string,
    references: LocalReference[] = [],
    engineOverride?: 'flux2' | 'flux2-nsfw' | 'sdxl' | 'kontext' | 'qwen',
  ): Promise<LocalImageResult> {
    const config = this.getConfig();
    if (!config.localEnabled) throw new Error('generación local desactivada');
    const base = config.localUrl.replace(/\/+$/, '');

    // Se decide el motor antes de subir nada: si el motor elegido no usa
    // referencias, subirlas sería tiempo perdido.
    const engine = engineOverride ?? (references.length > 0 ? config.localEngineWithRefs : config.localEngine);
    // Con el 9B, ReferenceLatent transfiere estilo sin copiar (similitud 0.05
    // medida y 99.6% de píxeles distintos). Con el 4B sí copiaba (0.89), así
    // que la referencia se controla por configuración.
    const usesReferences = engine !== 'flux2' || config.flux2References;
    const uploaded: string[] = [];
    for (const reference of usesReferences ? references.slice(0, config.localMaxReferences) : []) {
      try {
        uploaded.push(await this.uploadImage(base, reference));
      } catch (error) {
        this.deps.logger.warn({ err: error }, 'No se pudo subir una referencia de estilo');
      }
    }
    if (usesReferences && references.length > 0 && uploaded.length === 0) {
      this.deps.logger.warn('Ninguna referencia de estilo se pudo usar; se genera sin ellas');
    }
    this.deps.logger.info({ engine, references: uploaded.length }, 'Motor de dibujo');
    const workflow =
      engine === 'qwen'
        ? this.qwenWorkflow(prompt, config, uploaded)
        : engine === 'sdxl'
          ? this.sdxlWorkflow(prompt, config, uploaded)
          : engine === 'flux2'
            ? this.flux2Workflow(prompt, config, uploaded)
            : engine === 'flux2-nsfw'
              ? this.flux2Workflow(
                  prompt,
                  config,
                  uploaded,
                  config.localFlux2NsfwModel || config.localFlux2Model,
                )
              : this.kontextWorkflow(prompt, config, uploaded);
    return this.runWorkflow(base, config, workflow);
  }

  /**
   * Workflow Qwen-Image 2.1 (turbo). Es el motor con mejor anatomía de manos
   * del momento y además entiende texto dentro de la imagen. El nodo de
   * codificado devuelve condicionamiento positivo, negativo y un latent, así
   * que no hace falta duplicar el encoder.
   */
  private qwenWorkflow(
    prompt: string,
    config: ImageConfig,
    referenceImages: string[],
  ): Record<string, ComfyWorkflowNode> {
    const styledPrompt = referenceImages.length
      ? `${prompt}. Conserva la técnica de dibujo de la referencia: tipo de línea, paleta y proporciones del personaje. Composición nueva.`
      : prompt;
    const negative =
      'manos deformes, dedos de más, dedos de menos, dedos fusionados, muñecas rotas, ' +
      'pies deformes, anatomía incorrecta, texto ilegible, marca de agua, baja calidad, borroso';

    const nodes: Record<string, ComfyWorkflowNode> = {
      '1': {
        class_type: 'UNETLoader',
        inputs: { unet_name: config.localQwenModel, weight_dtype: 'default' },
      },
      '2': {
        class_type: 'CLIPLoader',
        inputs: { clip_name: config.localQwenTextEncoder, type: 'qwen_image' },
      },
      '3': { class_type: 'VAELoader', inputs: { vae_name: config.localQwenVae } },
      '4': {
        class_type: 'TextEncodeQwenImage21',
        inputs: {
          clip: ['2', 0],
          prompt: styledPrompt,
          negative_prompt: negative,
          resolution: Math.max(config.localWidth, config.localHeight),
          images: {},
        },
      },
      '5': {
        class_type: 'EmptySD3LatentImage',
        inputs: { width: config.localWidth, height: config.localHeight, batch_size: 1 },
      },
    };

    // Referencias opcionales: entran al codificador como latents.
    referenceImages.forEach((image, index) => {
      const id = `4${index}`;
      nodes[id] = { class_type: 'LoadImage', inputs: { image } };
      (nodes['4'].inputs.images as Record<string, unknown>)[`image_${index + 1}`] = [id, 0];
    });

    const seed = randomSeed();
    nodes['30'] = {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps: config.localQwenSteps,
        cfg: config.localQwenCfg,
        sampler_name: 'euler',
        scheduler: 'simple',
        denoise: 1,
        model: ['1', 0],
        positive: ['4', 0],
        negative: ['4', 1],
        latent_image: ['5', 0],
      },
    };

    // Segunda pasada: se amplía el latent y se vuelve a muestrear con poca
    // denoising. Es lo que remata manos y dedos sin cambiar la composición.
    let finalLatent: [string, number] = ['30', 0];
    if (config.localHires) {
      nodes['20'] = {
        class_type: 'LatentUpscale',
        inputs: {
          samples: ['30', 0],
          upscale_method: 'bislerp',
          width: roundTo16(config.localWidth * config.localHiresScale),
          height: roundTo16(config.localHeight * config.localHiresScale),
          crop: 'disabled',
        },
      };
      nodes['21'] = {
        class_type: 'KSampler',
        inputs: {
          seed: seed + 1,
          steps: config.localHiresSteps,
          cfg: config.localQwenCfg,
          sampler_name: 'euler',
          scheduler: 'simple',
          denoise: config.localHiresDenoise,
          model: ['1', 0],
          positive: ['4', 0],
          negative: ['4', 1],
          latent_image: ['20', 0],
        },
      };
      finalLatent = ['21', 0];
    }

    nodes['31'] = { class_type: 'VAEDecode', inputs: { samples: finalLatent, vae: ['3', 0] } };
    if (config.signature && config.signature.trim()) {
      nodes['33'] = {
        class_type: 'KarakordSignature',
        inputs: {
          images: ['31', 0],
          text: config.signature.trim(),
          size: config.signatureSize,
          opacity: config.signatureOpacity,
          margin: config.signatureMargin,
        },
      };
    }
    nodes['32'] = {
      class_type: 'SaveImage',
      inputs: { filename_prefix: 'karakord', images: [config.signature ? '33' : '31', 0] },
    };
    return nodes;
  }

  /**
   * Workflow FLUX.2 (Klein). Generación nueva, con mejor anatomía y
   * coherencia que FLUX.1. Usa su propio latente y planificador.
   */
  /**
   * Workflow FLUX.2 (Klein). Generación nueva, con mejor anatomía y
   * coherencia que FLUX.1. Acepta referencias con ReferenceLatent.
   */
  private flux2Workflow(
    prompt: string,
    config: ImageConfig,
    uploaded: string[] = [],
    modelOverride?: string,
  ): Record<string, ComfyWorkflowNode> {
    const negative = config.negativePrompt;

    const nodes: Record<string, ComfyWorkflowNode> = {
      '1': {
        class_type: 'UNETLoader',
        inputs: {
          unet_name: modelOverride ?? config.localFlux2Model,
          weight_dtype: 'default',
        },
      },
      '2': {
        // Un encoder .gguf necesita el nodo de ComfyUI-GGUF.
        class_type: config.localFlux2TextEncoder.endsWith('.gguf')
          ? 'CLIPLoaderGGUF'
          : 'CLIPLoader',
        inputs: { clip_name: config.localFlux2TextEncoder, type: 'flux2' },
      },
      '3': { class_type: 'VAELoader', inputs: { vae_name: config.localFlux2Vae } },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: { text: [prompt, config.stylePrompt].filter(Boolean).join('. '), clip: ['2', 0] },
      },
      '5': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['2', 0] } },
      '6': {
        class_type: 'EmptyFlux2LatentImage',
        inputs: { width: config.localWidth, height: config.localHeight, batch_size: 1 },
      },
    };

    // Referencias por ReferenceLatent: verificado que FLUX.2 las aplica.
    let positiveRef: [string, number] = ['4', 0];
    uploaded.forEach((image, index) => {
      const loadId = `4${index}`;
      const encId = `5${index}`;
      const refId = `6${index}`;
      nodes[loadId] = { class_type: 'LoadImage', inputs: { image } };
      nodes[encId] = { class_type: 'VAEEncode', inputs: { pixels: [loadId, 0], vae: ['3', 0] } };
      nodes[refId] = {
        class_type: 'ReferenceLatent',
        inputs: { conditioning: positiveRef, latent: [encId, 0] },
      };
      positiveRef = [refId, 0];
    });

    // LoRA opcional: se aplica al modelo antes de muestrear.
    let modelRef: [string, number] = ['1', 0];
    if (config.localFlux2Lora.trim()) {
      nodes['7'] = {
        class_type: 'LoraLoaderModelOnly',
        inputs: {
          model: ['1', 0],
          lora_name: config.localFlux2Lora.trim(),
          strength_model: config.localFlux2LoraStrength,
        },
      };
      modelRef = ['7', 0];
    }

    nodes['30'] = {
      class_type: 'KSampler',
      inputs: {
        seed: randomSeed(),
        steps: config.localFlux2Steps,
        cfg: config.localFlux2Cfg,
        sampler_name: config.localFlux2Sampler,
        scheduler: config.localFlux2Scheduler,
        denoise: 1,
        model: modelRef,
        positive: positiveRef,
        negative: ['5', 0],
        latent_image: ['6', 0],
      },
    };
    nodes['31'] = { class_type: 'VAEDecode', inputs: { samples: ['30', 0], vae: ['3', 0] } };
    if (config.signature && config.signature.trim()) {
      nodes['33'] = {
        class_type: 'KarakordSignature',
        inputs: {
          images: ['31', 0],
          text: config.signature.trim(),
          size: config.signatureSize,
          opacity: config.signatureOpacity,
          margin: config.signatureMargin,
        },
      };
    }
    nodes['32'] = {
      class_type: 'SaveImage',
      inputs: { filename_prefix: 'karakord', images: [config.signature ? '33' : '31', 0] },
    };
    return nodes;
  }

  /**
   * Workflow SDXL de ilustración con IPAdapter. SDXL es el terreno donde
   * IPAdapter funciona de verdad (no como con Qwen o Chroma), así que aquí
   * el estilo de las referencias sí se transfiere. El checkpoint es de
   * ilustración y dibuja manos bastante mejor que un modelo general.
   */
  private sdxlWorkflow(
    prompt: string,
    config: ImageConfig,
    referenceImages: string[],
  ): Record<string, ComfyWorkflowNode> {
    const negative =
      'manos deformes, dedos de más, dedos de menos, dedos fusionados, pies deformes, ' +
      'anatomía incorrecta, texto, marca de agua, firma, baja calidad, borroso, jpeg artifacts';

    const nodes: Record<string, ComfyWorkflowNode> = {
      '1': {
        class_type: 'CheckpointLoaderSimple',
        inputs: { ckpt_name: config.localSdxlModel },
      },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['1', 1] } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['1', 1] } },
      '4': {
        class_type: 'EmptyLatentImage',
        inputs: { width: config.localWidth, height: config.localHeight, batch_size: 1 },
      },
    };

    let modelRef: [string, number] = ['1', 0];
    if (referenceImages.length > 0) {
      nodes['10'] = {
        class_type: 'IPAdapterUnifiedLoader',
        inputs: { model: modelRef, preset: 'PLUS (high strength)' },
      };
      let last = '10';
      referenceImages.forEach((image, index) => {
        const loadId = `4${index}`;
        const adapterId = `5${index}`;
        nodes[loadId] = { class_type: 'LoadImage', inputs: { image } };
        nodes[adapterId] = {
          class_type: 'IPAdapter',
          inputs: {
            model: [last, 0],
            ipadapter: ['10', 1],
            image: [loadId, 0],
            weight: config.localStyleWeight,
            start_at: 0,
            end_at: 1,
            weight_type: 'style transfer',
          },
        };
        last = adapterId;
      });
      modelRef = [last, 0];
    }

    nodes['30'] = {
      class_type: 'KSampler',
      inputs: {
        seed: randomSeed(),
        steps: config.localSteps,
        cfg: 6,
        sampler_name: 'dpmpp_2m',
        scheduler: 'karras',
        denoise: 1,
        model: modelRef,
        positive: ['2', 0],
        negative: ['3', 0],
        latent_image: ['4', 0],
      },
    };
    nodes['31'] = { class_type: 'VAEDecode', inputs: { samples: ['30', 0], vae: ['1', 2] } };
    if (config.signature && config.signature.trim()) {
      nodes['33'] = {
        class_type: 'KarakordSignature',
        inputs: {
          images: ['31', 0],
          text: config.signature.trim(),
          size: config.signatureSize,
          opacity: config.signatureOpacity,
          margin: config.signatureMargin,
        },
      };
    }
    nodes['32'] = {
      class_type: 'SaveImage',
      inputs: { filename_prefix: 'karakord', images: [config.signature ? '33' : '31', 0] },
    };
    return nodes;
  }

  /**
   * Workflow Flux Kontext. La primera referencia entra como latent de
   * condicionamiento (ReferenceLatent); el prompt describe la escena nueva
   * y pide explícitamente conservar la técnica de dibujo.
   */
  private kontextWorkflow(
    prompt: string,
    config: ImageConfig,
    referenceImages: string[],
  ): Record<string, ComfyWorkflowNode> {
    const styledPrompt = referenceImages.length
      ? `${prompt}. Mantén el estilo de dibujo de la referencia: misma técnica, tipo de línea, paleta de color, proporciones y nivel de detalle del personaje. Composición nueva, no copies la pose.`
      : prompt;

    const nodes: Record<string, ComfyWorkflowNode> = {
      '1': {
        class_type: 'UNETLoader',
        inputs: { unet_name: config.localKontextModel, weight_dtype: 'default' },
      },
      '2': {
        class_type: 'DualCLIPLoader',
        inputs: { clip_name1: config.localT5Model, clip_name2: config.localClipModel, type: 'flux' },
      },
      '3': { class_type: 'VAELoader', inputs: { vae_name: config.localVaeModel } },
      '4': {
        class_type: 'CLIPTextEncode',
        inputs: { text: styledPrompt, clip: ['2', 0] },
      },
      '5': {
        class_type: 'CLIPTextEncode',
        inputs: {
          text: 'baja calidad, borroso, deformado, manos malas, dedos de mas, dedos de menos, pies malos, texto, marca de agua, anatomia incorrecta',
          clip: ['2', 0],
        },
      },
      '6': {
        class_type: 'EmptySD3LatentImage',
        inputs: { width: config.localWidth, height: config.localHeight, batch_size: 1 },
      },
      '7': { class_type: 'FluxGuidance', inputs: { conditioning: ['4', 0], guidance: 2.5 } },
    };

    // Con referencias: se codifican con el VAE y condicionan el sampler.
    let positiveRef: [string, number] = ['7', 0];
    if (referenceImages.length > 0) {
      let last: [string, number] = ['7', 0];
      referenceImages.forEach((image, index) => {
        const loadId = `4${index}`;
        const encId = `5${index}`;
        const refId = `6${index}`;
        nodes[loadId] = {
          class_type: 'LoadImage',
          inputs: { image, upload: 'image' },
        };
        nodes[encId] = {
          class_type: 'VAEEncode',
          inputs: { pixels: [loadId, 0], vae: ['3', 0] },
        };
        nodes[refId] = {
          class_type: 'ReferenceLatent',
          inputs: { conditioning: last, latent: [encId, 0] },
        };
        last = [refId, 0];
      });
      positiveRef = last;
    }

    nodes['30'] = {
      class_type: 'KSampler',
      inputs: {
        seed: randomSeed(),
        steps: config.localSteps,
        cfg: 1,
        sampler_name: 'euler',
        scheduler: 'simple',
        denoise: 1,
        model: ['1', 0],
        positive: positiveRef,
        negative: ['5', 0],
        latent_image: ['6', 0],
      },
    };
    nodes['31'] = { class_type: 'VAEDecode', inputs: { samples: ['30', 0], vae: ['3', 0] } };
    // Firma en cursiva en la esquina. El texto llega por configuración, nunca
    // está escrito en el código.
    if (config.signature && config.signature.trim()) {
      nodes['33'] = {
        class_type: 'KarakordSignature',
        inputs: {
          images: ['31', 0],
          text: config.signature.trim(),
          size: config.signatureSize,
          opacity: config.signatureOpacity,
          margin: config.signatureMargin,
        },
      };
    }
    nodes['32'] = {
      class_type: 'SaveImage',
      inputs: { filename_prefix: 'karakord', images: [config.signature ? '33' : '31', 0] },
    };
    return nodes;
  }

  /** Sube una imagen a la carpeta input de ComfyUI y devuelve su nombre. */
  private async uploadImage(base: string, reference: LocalReference): Promise<string> {
    const ext = reference.mime.includes('png') ? 'png' : reference.mime.includes('webp') ? 'webp' : 'jpg';
    const name = `karakord-ref-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
    const form = new FormData();
    form.append('image', new Blob([Buffer.from(reference.base64, 'base64')], { type: reference.mime }), name);
    form.append('overwrite', 'true');
    const response = await this.fetchImpl(`${base}/upload/image`, { method: 'POST', body: form });
    if (!response.ok) throw new Error(`subida a ComfyUI HTTP ${response.status}`);
    const payload = (await response.json()) as { name?: string; subfolder?: string };
    if (!payload.name) throw new Error('ComfyUI no devolvió nombre de imagen');
    return payload.subfolder ? `${payload.subfolder}/${payload.name}` : payload.name;
  }

  private async runWorkflow(
    base: string,
    config: ImageConfig,
    workflow: Record<string, ComfyWorkflowNode>,
  ): Promise<LocalImageResult> {
    const clientId = `karakord-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const queued = await this.postJson<{ prompt_id?: string; error?: unknown }>(`${base}/prompt`, {
      prompt: workflow,
      client_id: clientId,
    });
    const promptId = queued.prompt_id;
    if (!promptId) {
      throw new Error(`ComfyUI rechazó el workflow: ${JSON.stringify(queued.error ?? queued).slice(0, 400)}`);
    }

    const deadline = Date.now() + config.localTimeoutMs;
    let filename: string | undefined;
    let subfolder = '';
    let missingPolls = 0;
    while (Date.now() < deadline) {
      // Si el trabajo desaparece de la cola sin historial, ComfyUI lo perdió
      // (por ejemplo tras reiniciar): mejor fallar rápido que esperar el límite.
      if (missingPolls >= 4) {
        await this.interrupt(base);
        throw new Error('ComfyUI perdió el trabajo en cola');
      }
      const history = await this.getJson<Record<string, unknown>>(`${base}/history/${promptId}`);
      const entry = history[promptId] as
        | {
            status?: { status_str?: string; messages?: Array<[string, { exception_message?: string }]> };
            outputs?: Record<string, { images?: Array<{ filename?: string; subfolder?: string }> }>;
          }
        | undefined;
      if (entry?.status?.status_str === 'error') {
        const detail = entry.status.messages?.find(([kind]) => kind === 'execution_error')?.[1];
        throw new Error(`ComfyUI error: ${detail?.exception_message ?? 'desconocido'}`);
      }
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
      if (entry) {
        missingPolls = 0;
      } else {
        const queued = await this.queueState(base, promptId).catch(() => null);
        missingPolls = queued === false ? missingPolls + 1 : 0;
      }
      await sleep(1_500);
    }
    if (!filename) {
      // Se acabó el tiempo: cancelar en ComfyUI para no dejar la GPU ocupada
      // con un trabajo que ya nadie va a recoger.
      await this.interrupt(base);
      throw new Error('el dibujo tardó demasiado y se canceló');
    }

    const view = new URL(`${base}/view`);
    view.searchParams.set('filename', filename);
    if (subfolder) view.searchParams.set('subfolder', subfolder);
    view.searchParams.set('type', 'output');
    const response = await this.fetchImpl(view, { signal: AbortSignal.timeout(config.localTimeoutMs) });
    if (!response.ok) throw new Error(`descarga de ComfyUI HTTP ${response.status}`);
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'image/png',
    };
  }

  /** Cancela lo que esté ejecutándose y vacía la cola pendiente. */
  private async interrupt(base: string): Promise<void> {
    try {
      await this.fetchImpl(`${base}/interrupt`, { method: 'POST' });
      await this.fetchImpl(`${base}/queue`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clear: true }),
      });
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'No se pudo cancelar el trabajo en ComfyUI');
    }
  }

  /** true si el prompt sigue en cola (ejecutándose o esperando). */
  private async queueState(base: string, promptId: string): Promise<boolean> {
    const queue = await this.getJson<{
      queue_running?: unknown[][];
      queue_pending?: unknown[][];
    }>(`${base}/queue`);
    const ids = [...(queue.queue_running ?? []), ...(queue.queue_pending ?? [])]
      .map((item) => item[1])
      .filter((id): id is string => typeof id === 'string');
    return ids.includes(promptId);
  }

  private async postJson<T>(url: string, body: unknown): Promise<T> {
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`ComfyUI HTTP ${response.status}: ${text.slice(0, 400)}`);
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

/** Los latentes necesitan múltiplos de 16. */
function roundTo16(value: number): number {
  return Math.max(16, Math.round(value / 16) * 16);
}

function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}
