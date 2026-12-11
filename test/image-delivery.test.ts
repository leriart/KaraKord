import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ImageGenerationService, type ImageJob } from '../src/actions/imageGeneration.js';
import type { ImageConfig } from '../src/config.js';
import type { Logger } from '../src/logger.js';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
]);
const PNG_B64 = PNG_BYTES.toString('base64');
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`;

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'karakord-delivery-'));
  tempDirs.push(dir);
  return dir;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function silentLogger(): Logger {
  const noop = (): void => undefined;
  return {
    trace: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => silentLogger(),
  } as unknown as Logger;
}

function imageConfig(overrides: Partial<ImageConfig> = {}): ImageConfig {
  return {
    enabled: false,
    apiUrl: 'https://classic.example/v1/chat/completions',
    model: 'classic-model',
    fallbackModels: [],
    styleReferences: [],
    outputDir: '/tmp/no-usado',
    maxCorrections: 3,
    timeoutMs: 1_000,
    localEnabled: false,
    localConcurrency: 1,
    visionPrompts: false,
    ...overrides,
  } as unknown as ImageConfig;
}

function stateRecord(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    channelId: 'c1',
    userId: 'u1',
    prompt: 'un dibujo',
    model: 'modelo',
    path: `/tmp/generated/${id}.png`,
    corrections: 0,
    createdAt: 1_000,
    ...overrides,
  };
}

/** Escribe `state.json` con registros ya existentes (sin llamar a un proveedor). */
async function seedState(outputDir: string, records: Array<Record<string, unknown>>): Promise<void> {
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, 'state.json'), JSON.stringify({ records }), 'utf8');
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('ImageGenerationService · reserva de entrega', () => {
  it('dos reservas simultáneas al mismo destino: solo una gana', async () => {
    const outputDir = await tempDir();
    await seedState(outputDir, [stateRecord('img-1')]);
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
    });

    const [first, second] = await Promise.all([
      service.claimDelivery('img-1', 'channel:c1'),
      service.claimDelivery('img-1', 'channel:c1'),
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(await service.isDelivered('img-1')).toBe(false);
  });

  it('una entrega marcada bloquea solo ese destino', async () => {
    const outputDir = await tempDir();
    await seedState(outputDir, [stateRecord('img-1')]);
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
    });

    expect(await service.claimDelivery('img-1', 'channel:c1')).toBe(true);
    await service.markDelivered('img-1', 'channel:c1');

    expect(await service.isDelivered('img-1', 'channel:c1')).toBe(true);
    expect(await service.claimDelivery('img-1', 'channel:c1')).toBe(false);
    expect(await service.claimDelivery('img-1', 'dm:u9')).toBe(true);
  });

  it('liberar la reserva permite volver a reservar', async () => {
    const outputDir = await tempDir();
    await seedState(outputDir, [stateRecord('img-1')]);
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
    });

    expect(await service.claimDelivery('img-1', 'channel:c1')).toBe(true);
    expect(await service.claimDelivery('img-1', 'channel:c1')).toBe(false);
    service.releaseDelivery('img-1', 'channel:c1');
    expect(await service.claimDelivery('img-1', 'channel:c1')).toBe(true);
  });

  it('una reserva en curso caduca sola a los dos minutos', async () => {
    const outputDir = await tempDir();
    await seedState(outputDir, [stateRecord('img-1')]);
    let clock = 1_000;
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      now: () => clock,
    });

    expect(await service.claimDelivery('img-1', 'channel:c1')).toBe(true);
    clock += 2 * 60_000 + 1;
    expect(await service.claimDelivery('img-1', 'channel:c1')).toBe(true);
  });

  it('un id inexistente nunca se reserva', async () => {
    const outputDir = await tempDir();
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
    });

    expect(await service.claimDelivery('no-existe', 'channel:c1')).toBe(false);
    expect(await service.isDelivered('no-existe')).toBe(false);
  });

  it('un registro antiguo con solo deliveredTo no se repite', async () => {
    const outputDir = await tempDir();
    await seedState(outputDir, [stateRecord('img-old', { deliveredTo: 'channel:c1' })]);
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
    });

    expect(await service.claimDelivery('img-old', 'channel:c1')).toBe(false);
    expect(await service.claimDelivery('img-old', 'channel:c2')).toBe(true);
  });

  it('dos imágenes del mismo pedido no se entregan dos veces al mismo destino', async () => {
    const outputDir = await tempDir();
    await seedState(outputDir, [
      stateRecord('img-a', { requestKey: 'draw:c1:m1' }),
      stateRecord('img-b', { requestKey: 'draw:c1:m1' }),
      stateRecord('img-otro', { requestKey: 'draw:c1:m2' }),
    ]);
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
    });

    expect(await service.claimDelivery('img-a', 'channel:c1')).toBe(true);
    // Otra imagen del mismo pedido no entra ni mientras la primera se envía.
    expect(await service.claimDelivery('img-b', 'channel:c1')).toBe(false);
    await service.markDelivered('img-a', 'channel:c1');
    expect(await service.claimDelivery('img-b', 'channel:c1')).toBe(false);
    // Otro pedido sí puede entregarse.
    expect(await service.claimDelivery('img-otro', 'channel:c1')).toBe(true);
  });
});

describe('ImageGenerationService · estado y generación', () => {
  it('marcar entrega mientras se genera no pierde el deliveredAt al persistir', async () => {
    const outputDir = await tempDir();
    const gate = deferred<Response>();
    const secondFetch = deferred<void>();
    let calls = 0;
    const fetchImpl = (async (): Promise<Response> => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({
          choices: [{ message: { images: [{ image_url: { url: PNG_DATA_URL } }] } }],
        });
      }
      secondFetch.resolve();
      return gate.promise;
    }) as typeof fetch;
    const service = new ImageGenerationService({
      getConfig: () =>
        imageConfig({
          outputDir,
          enabled: true,
          apiKey: 'clave-de-prueba',
        }),
      logger: silentLogger(),
      fetchImpl,
    });

    const first = await service.generate({ prompt: 'una luna', channelId: 'c1', userId: 'u1' });
    const pending = service.generate({ prompt: 'un sol', channelId: 'c1', userId: 'u1' });
    // La segunda generación ya leyó el estado y está esperando al proveedor.
    await secondFetch.promise;
    await service.markDelivered(first.id, 'channel:c1');

    gate.resolve(
      jsonResponse({
        choices: [{ message: { images: [{ image_url: { url: PNG_DATA_URL } }] } }],
      }),
    );
    const second = await pending;

    expect(second.id).not.toBe(first.id);
    const stored = await service.findImage(first.id);
    expect(stored?.deliveredTo).toBe('channel:c1');
    expect(stored?.deliveredAt).toBeTypeOf('number');
    expect(stored?.deliveries?.map((entry) => entry.target)).toContain('channel:c1');
    expect(await service.isDelivered(first.id, 'channel:c1')).toBe(true);
  });
});

describe('ImageGenerationService · idempotencia por pedido', () => {
  it('el mismo requestKey reutiliza el job aunque el prompt cambie', async () => {
    const outputDir = await tempDir();
    const settled = new Set<string>();
    const allSettled = deferred<void>();
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      onJobSettled: (job: ImageJob) => {
        settled.add(job.id);
        if (settled.size >= 3) allSettled.resolve();
      },
    });

    const first = service.startJob({
      prompt: 'un gato azul',
      channelId: 'c1',
      userId: 'u1',
      requestKey: 'draw:c1:m1',
    });
    const repeated = service.startJob({
      prompt: 'un perro rojo distinto',
      channelId: 'c1',
      userId: 'u1',
      requestKey: 'draw:c1:m1',
    });
    const other = service.startJob({
      prompt: 'un ave verde',
      channelId: 'c1',
      userId: 'u1',
      requestKey: 'draw:c1:m2',
    });
    // Sin requestKey se conserva el comportamiento previo (dedupe por similitud).
    const legacy = service.startJob({ prompt: 'una montaña nevada', channelId: 'c9', userId: 'u1' });
    const legacyTwin = service.startJob({
      prompt: 'una montaña nevada',
      channelId: 'c9',
      userId: 'u1',
    });

    expect(repeated.id).toBe(first.id);
    expect(other.id).not.toBe(first.id);
    expect(legacyTwin.id).toBe(legacy.id);

    // Los jobs fallan al instante (generación desactivada); se espera el cierre.
    await allSettled.promise;
  });

  it('un requestKey done se reutiliza aunque el job ya haya terminado', async () => {
    const outputDir = await tempDir();
    const settled = deferred<ImageJob>();
    const fetchImpl = (async () =>
      jsonResponse({
        choices: [{ message: { images: [{ image_url: { url: PNG_DATA_URL } }] } }],
      })) as typeof fetch;
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir, enabled: true, apiKey: 'clave-de-prueba' }),
      logger: silentLogger(),
      fetchImpl,
      onJobSettled: (job: ImageJob) => settled.resolve(job),
    });

    const first = service.startJob({
      prompt: 'un gato azul',
      channelId: 'c1',
      userId: 'u1',
      requestKey: 'draw:c1:m1',
    });
    const finished = await settled.promise;
    expect(finished.status).toBe('done');
    const again = service.startJob({
      prompt: 'un gato azul',
      channelId: 'c1',
      userId: 'u1',
      requestKey: 'draw:c1:m1',
      force: true,
    });
    expect(again.id).toBe(first.id);
    expect(again.result?.id).toBe(finished.result?.id);
    expect(service.listJobs()).toHaveLength(1);
    const state = JSON.parse(
      await readFile(join(outputDir, 'state.json'), 'utf8'),
    ) as { records: Array<Record<string, unknown>> };
    expect(state.records).toHaveLength(1);
    expect(state.records[0]?.requestKey).toBe('draw:c1:m1');
  });

  it('un requestKey en error no se reutiliza: la segunda llamada reintenta', async () => {
    const outputDir = await tempDir();
    const settled = deferred<void>();
    let firstId: string | undefined;
    const service = new ImageGenerationService({
      getConfig: () => imageConfig({ outputDir }),
      logger: silentLogger(),
      onJobSettled: (job: ImageJob) => {
        if (job.id === firstId) settled.resolve();
      },
    });

    const first = service.startJob({
      prompt: 'un gato azul',
      channelId: 'c1',
      userId: 'u1',
      requestKey: 'draw:c1:m1',
    });
    firstId = first.id;
    await settled.promise;
    expect(service.getJob(first.id)?.status).toBe('error');

    const retry = service.startJob({
      prompt: 'un gato azul',
      channelId: 'c1',
      userId: 'u1',
      requestKey: 'draw:c1:m1',
      force: true,
    });
    expect(retry.id).not.toBe(first.id);
  });
});
