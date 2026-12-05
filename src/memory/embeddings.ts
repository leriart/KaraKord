import { createHash } from 'node:crypto';
import { normalize, tokenize } from '../util/text.js';

/**
 * Embeddings sin dependencias pesadas.
 *
 * - Local: hashing trick sobre palabras y trigramas de caracteres. Determinista,
 *   barato y suficiente para busqueda lexico-semantica en espanol.
 * - HTTP: cualquier endpoint compatible con OpenAI /v1/embeddings. Si falla se
 *   degrada al modelo local; la memoria nunca se queda sin recall.
 */

export interface EmbeddingOptions {
  readonly url?: string;
  readonly model: string;
  readonly token?: string;
  readonly dim: number;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly onFallback?: (error: unknown) => void;
}

export interface EmbeddingResult {
  vector: Float32Array;
  model: string;
  dim: number;
  source: 'local' | 'http';
}

const LOCAL_MODEL = 'local-hash-v1';

export function localEmbedding(text: string, dim = 256): Float32Array {
  const vector = new Float32Array(dim);
  const words = tokenize(text);
  const normalized = normalize(text);

  const add = (feature: string, weight: number): void => {
    const hash = fnv1a(feature);
    const index = hash % dim;
    const sign = (hash & 0x80000000) !== 0 ? -1 : 1;
    vector[index] = (vector[index] ?? 0) + sign * weight;
  };

  for (const word of words) {
    add(`w:${word}`, 1);
    if (word.length >= 5) {
      for (let i = 0; i <= word.length - 3; i += 1) add(`c:${word.slice(i, i + 3)}`, 0.25);
    }
  }
  for (let i = 0; i <= normalized.length - 3; i += 3) {
    add(`n:${normalized.slice(i, i + 3)}`, 0.15);
  }

  let norm = 0;
  for (let i = 0; i < dim; i += 1) {
    const value = vector[i] ?? 0;
    norm += value * value;
  }
  if (norm > 0) {
    const divisor = Math.sqrt(norm);
    for (let i = 0; i < dim; i += 1) vector[i] = (vector[i] ?? 0) / divisor;
  }
  return vector;
}

function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  const length = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < length; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function vectorToBlob(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

export function blobToVector(blob: Buffer, dim?: number): Float32Array {
  const copy = new Uint8Array(blob);
  const aligned = new Uint8Array(copy.byteLength);
  aligned.set(copy);
  const vector = new Float32Array(aligned.buffer, 0, Math.floor(aligned.byteLength / 4));
  return dim ? vector.slice(0, dim) : vector;
}

export function hashText(text: string): string {
  return createHash('sha256').update(normalize(text)).digest('hex');
}

export class EmbeddingService {
  private readonly local: (text: string) => Float32Array;
  private failures = 0;
  private lastFailureAt = 0;

  constructor(private readonly options: EmbeddingOptions) {
    this.local = (text) => localEmbedding(text, options.dim);
  }

  get model(): string {
    return this.options.url ? this.options.model : LOCAL_MODEL;
  }

  get dim(): number {
    return this.options.dim;
  }

  async embed(text: string): Promise<EmbeddingResult> {
    const clean = text.trim();
    if (!clean) {
      return { vector: this.local(''), model: LOCAL_MODEL, dim: this.options.dim, source: 'local' };
    }
    if (this.options.url && this.remoteAllowed()) {
      try {
        const vector = await this.remote(clean);
        this.failures = 0;
        return { vector, model: this.options.model, dim: vector.length, source: 'http' };
      } catch (error) {
        this.failures += 1;
        this.lastFailureAt = Date.now();
        this.options.onFallback?.(error);
      }
    }
    return {
      vector: this.local(clean),
      model: LOCAL_MODEL,
      dim: this.options.dim,
      source: 'local',
    };
  }

  /** Se usa en pruebas y para backfill sin red. */
  embedLocal(text: string): EmbeddingResult {
    return {
      vector: this.local(text),
      model: LOCAL_MODEL,
      dim: this.options.dim,
      source: 'local',
    };
  }

  private remoteAllowed(): boolean {
    // Tras 3 fallos seguidos, espera 60 s antes de volver a intentar el servicio.
    return this.failures < 3 || Date.now() - this.lastFailureAt > 60_000;
  }

  private async remote(text: string): Promise<Float32Array> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(this.options.url as string, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.options.token ? { authorization: `Bearer ${this.options.token}` } : {}),
      },
      body: JSON.stringify({ model: this.options.model, input: text }),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 5_000),
    });
    if (!response.ok) throw new Error(`embeddings HTTP ${response.status}`);
    const data = (await response.json()) as unknown;
    const vector = parseEmbeddingResponse(data, this.options.dim);
    if (!vector) throw new Error('respuesta de embeddings sin vector');
    return vector;
  }
}

export function parseEmbeddingResponse(data: unknown, dim: number): Float32Array | null {
  const candidates: unknown[] = [];
  if (Array.isArray(data)) candidates.push(data[0]);
  if (isRecord(data)) {
    if (Array.isArray(data.data)) candidates.push(data.data[0]);
    if (Array.isArray(data.embeddings)) candidates.push(data.embeddings[0]);
    if (Array.isArray(data.embedding)) candidates.push(data.embedding);
  }
  for (const candidate of candidates) {
    const raw = isRecord(candidate) && Array.isArray(candidate.embedding) ? candidate.embedding : candidate;
    if (Array.isArray(raw) && raw.length > 0 && raw.every((value) => typeof value === 'number')) {
      const vector = new Float32Array(Math.min(dim, raw.length));
      for (let i = 0; i < vector.length; i += 1) vector[i] = raw[i] as number;
      let norm = 0;
      for (const value of vector) norm += value * value;
      if (norm > 0) {
        const divisor = Math.sqrt(norm);
        for (let i = 0; i < vector.length; i += 1) vector[i] = (vector[i] ?? 0) / divisor;
      }
      return vector;
    }
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
