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
  /** Series vistas por `tipo|métrica`, para acotar la cardinalidad. */
  private readonly series = new Map<string, number>();
  private readonly maxSeriesPerMetric: number;

  constructor(options: { maxSeriesPerMetric?: number } = {}) {
    this.maxSeriesPerMetric = Math.max(1, options.maxSeriesPerMetric ?? 100);
  }

  counter(name: string, labels: Labels = {}, value = 1): void {
    const key = this.keyForWrite('c', name, labels);
    this.counters.set(key, (this.counters.get(key) ?? 0) + value);
  }

  gauge(name: string, value: number, labels: Labels = {}): void {
    this.gauges.set(this.keyForWrite('g', name, labels), value);
  }

  observe(name: string, value: number, labels: Labels = {}): void {
    if (!Number.isFinite(value)) return;
    const key = this.keyForWrite('h', name, labels);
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
      const base = metricName(name);
      // Un contador ya puede llamarse `*_total`; no dupliques el sufijo.
      const series = base.endsWith('_total') ? base : `${base}_total`;
      lines.push(`${series}${this.formatLabels(labels)} ${value}`);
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
    this.series.clear();
  }

  private key(type: string, name: string, labels: Labels): string {
    return `${type}|${name}|${labelKey(labels)}`;
  }

  /**
   * Clave de escritura con tope de series por métrica. Al superar el límite,
   * las etiquetas nuevas se agrupan en `other="true"` en vez de crear series
   * sin fin (p. ej. una ruta o un id inesperados).
   */
  private keyForWrite(type: string, name: string, labels: Labels): string {
    const full = this.key(type, name, labels);
    const group = `${type}|${name}`;
    if (this.series.has(full)) return full;
    const count = this.series.get(group) ?? 0;
    if (count >= this.maxSeriesPerMetric) {
      return this.key(type, name, { other: 'true' });
    }
    this.series.set(full, 1);
    this.series.set(group, count + 1);
    return full;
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
