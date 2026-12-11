/**
 * Scorer semantico opcional. Apunta a cualquier servicio que devuelva
 * { score: 0..1 } o { verdict: "reply"|... }. Si no esta configurado o falla,
 * el filtro usa sus heuristicas locales.
 */
export interface SemanticScorerOptions {
  url?: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
}

interface CacheEntry {
  score: number | null;
  at: number;
}

export class SemanticScorer {
  private readonly cache = new Map<string, CacheEntry>();
  private failures = 0;
  private lastFailureAt = 0;

  constructor(private readonly options: SemanticScorerOptions = {}) {}

  get enabled(): boolean {
    return Boolean(this.options.url);
  }

  async score(text: string, context?: { channelId?: string; userId?: string }): Promise<number | null> {
    if (!this.options.url || text.trim().length === 0) return null;
    if (this.failures >= 3 && Date.now() - this.lastFailureAt < 60_000) return null;

    const key = `${text.slice(0, 300)}|${context?.channelId ?? ''}|${context?.userId ?? ''}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < (this.options.cacheTtlMs ?? 300_000)) {
      return cached.score;
    }

    try {
      const fetchImpl = this.options.fetchImpl ?? fetch;
      const response = await fetchImpl(this.options.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.options.token ? { authorization: `Bearer ${this.options.token}` } : {}),
        },
        body: JSON.stringify({ text, ...context }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 1_500),
      });
      if (!response.ok) throw new Error(`semantic HTTP ${response.status}`);
      const data = (await response.json()) as unknown;
      const score = parseScore(data);
      this.failures = 0;
      this.remember(key, score);
      return score;
    } catch {
      this.failures += 1;
      this.lastFailureAt = Date.now();
      this.remember(key, null);
      return null;
    }
  }

  private remember(key: string, score: number | null): void {
    this.cache.set(key, { score, at: Date.now() });
    if (this.cache.size > 500) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }
}

export function parseScore(data: unknown): number | null {
  if (typeof data === 'number' && Number.isFinite(data)) return clamp(data);
  if (!isRecord(data)) return null;
  const candidates = [data.score, data.semanticScore, data.semantic_score, data.probability];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return clamp(candidate);
  }
  if (typeof data.verdict === 'string') {
    if (data.verdict === 'reply') return 1;
    if (data.verdict === 'chime') return 0.75;
    if (data.verdict === 'react') return 0.55;
    if (data.verdict === 'silent') return 0;
  }
  if (isRecord(data.result)) return parseScore(data.result);
  return null;
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
