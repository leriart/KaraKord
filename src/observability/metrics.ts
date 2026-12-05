/** Metricas en memoria con formato Prometheus y snapshot para el dashboard. */

export type Labels = Record<string, string | number | boolean | undefined>;

function labelKey(labels: Labels): string {
  return Object.entries(labels)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(',');
}

function metricName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_:]/g, '_');
}

export interface HistogramSnapshot {
  count: number;
  sum: number;
  min: number;
  max: number;
  avg: number;
  p50: number;
  p95: number;
  p99: number;
}

export class Metrics {
  private readonly counters = new Map<string, number>();
  private readonly gauges = new Map<string, number>();
  private readonly histograms = new Map<string, number[]>();
  private readonly startedAt = Date.now();

  counter(name: string, labels: Labels = {}, value = 1): void {
    const key = this.key('c', name, labels);
    this.counters.set(key, (this.counters.get(key) ?? 0) + value);
  }

  gauge(name: string, value: number, labels: Labels = {}): void {
    this.gauges.set(this.key('g', name, labels), value);
  }

  observe(name: string, value: number, labels: Labels = {}): void {
    if (!Number.isFinite(value)) return;
    const key = this.key('h', name, labels);
    const values = this.histograms.get(key) ?? [];
    values.push(value);
    if (values.length > 5_000) values.splice(0, values.length - 5_000);
    this.histograms.set(key, values);
  }

  histogram(name: string, labels: Labels = {}): HistogramSnapshot | null {
    return this.summarize(this.histograms.get(this.key('h', name, labels)));
  }

  snapshot(): {
    uptimeSeconds: number;
    counters: Array<{ name: string; labels: Record<string, string>; value: number }>;
    gauges: Array<{ name: string; labels: Record<string, string>; value: number }>;
    histograms: Array<{
      name: string;
      labels: Record<string, string>;
      value: HistogramSnapshot;
    }>;
  } {
    return {
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1_000),
      counters: [...this.counters.entries()].map(([key, value]) => this.parse('c', key, value)),
      gauges: [...this.gauges.entries()].map(([key, value]) => this.parse('g', key, value)),
      histograms: [...this.histograms.entries()]
        .map(([key, values]) => {
          const parsed = this.parse('h', key, 0);
          const summary = this.summarize(values);
          return summary ? { ...parsed, value: summary } : null;
        })
        .filter((item): item is NonNullable<typeof item> => item !== null),
    };
  }

  prometheus(): string {
    const lines: string[] = [];
    for (const [key, value] of this.counters) {
      const { name, labels } = this.parse('c', key, value);
      lines.push(`${metricName(name)}_total${this.formatLabels(labels)} ${value}`);
    }
    for (const [key, value] of this.gauges) {
      const { name, labels } = this.parse('g', key, value);
      lines.push(`${metricName(name)}${this.formatLabels(labels)} ${value}`);
    }
    for (const [key, values] of this.histograms) {
      const { name, labels } = this.parse('h', key, 0);
      const summary = this.summarize(values);
      if (!summary) continue;
      const base = metricName(name);
      lines.push(`${base}_count${this.formatLabels(labels)} ${summary.count}`);
      lines.push(`${base}_sum${this.formatLabels(labels)} ${summary.sum}`);
      lines.push(`${base}${this.formatLabels({ ...labels, quantile: '0.5' })} ${summary.p50}`);
      lines.push(`${base}${this.formatLabels({ ...labels, quantile: '0.95' })} ${summary.p95}`);
    }
    lines.push(`karakord_uptime_seconds ${Math.round((Date.now() - this.startedAt) / 1_000)}`);
    return lines.join('\n') + '\n';
  }

  reset(): void {
    this.counters.clear();
    this.gauges.clear();
    this.histograms.clear();
  }

  private key(type: string, name: string, labels: Labels): string {
    return `${type}|${name}|${labelKey(labels)}`;
  }

  private parse(
    _type: string,
    key: string,
    value: number,
  ): { name: string; labels: Record<string, string>; value: number } {
    const [, name, rawLabels = ''] = key.split('|');
    const labels: Record<string, string> = {};
    for (const pair of rawLabels.split(',').filter(Boolean)) {
      const index = pair.indexOf('=');
      if (index > 0) labels[pair.slice(0, index)] = pair.slice(index + 1);
    }
    return { name: name ?? 'unknown', labels, value };
  }

  private formatLabels(labels: Record<string, string>): string {
    const entries = Object.entries(labels);
    if (entries.length === 0) return '';
    return '{' + entries.map(([key, value]) => `${key}="${value.replace(/"/g, '\\"')}"`).join(',') + '}';
  }

  private summarize(values: number[] | undefined): HistogramSnapshot | null {
    if (!values || values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const pick = (q: number): number => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? 0;
    const sum = sorted.reduce((acc, value) => acc + value, 0);
    return {
      count: sorted.length,
      sum,
      min: sorted[0] ?? 0,
      max: sorted[sorted.length - 1] ?? 0,
      avg: sum / sorted.length,
      p50: pick(0.5),
      p95: pick(0.95),
      p99: pick(0.99),
    };
  }
}

export const metrics = new Metrics();
