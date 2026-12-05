import { afterEach, describe, expect, it } from 'vitest';
import { LogBuffer } from '../src/logger.js';
import { Metrics } from '../src/observability/metrics.js';
import { CostService } from '../src/observability/cost.js';
import { HealthService } from '../src/observability/health.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

describe('Metrics', () => {
  it('acumula contadores, gauges e histogramas', () => {
    const metrics = new Metrics();
    metrics.counter('requests', { route: '/a' });
    metrics.counter('requests', { route: '/a' }, 2);
    metrics.gauge('connections', 3);
    for (const value of [10, 20, 30, 40, 100]) metrics.observe('latency', value, { route: '/a' });
    const snapshot = metrics.snapshot();
    expect(snapshot.counters.find((entry) => entry.name === 'requests')?.value).toBe(3);
    expect(snapshot.gauges.find((entry) => entry.name === 'connections')?.value).toBe(3);
    const histogram = metrics.histogram('latency', { route: '/a' });
    expect(histogram?.count).toBe(5);
    expect(histogram?.p50).toBe(30);
    expect(histogram?.p95).toBe(100);
    expect(metrics.prometheus()).toContain('requests_total');
    expect(metrics.prometheus()).toContain('latency');
  });

  it('ignora valores no finitos', () => {
    const metrics = new Metrics();
    metrics.observe('x', Number.NaN);
    metrics.observe('x', Number.POSITIVE_INFINITY);
    expect(metrics.histogram('x')).toBeNull();
  });
});

describe('CostService', () => {
  it('calcula coste desde tokens y respeta el presupuesto', () => {
    env = createTestEnv();
    env.settings.update({ budget: { dailyCents: 100, costInputPerMTok: 0.14, costOutputPerMTok: 0.28 } });
    const cost = new CostService(env.memory, env.settings);
    const cents = cost.record({
      channelId: 'c1',
      kind: 'test',
      usage: { promptTokens: 1_000_000, completionTokens: 1_000_000, totalTokens: 2_000_000 },
    });
    expect(cents).toBeCloseTo(42, 2);
    expect(cost.spentToday()).toBeCloseTo(42, 2);
    expect(cost.budgetExceeded()).toBe(false);
    env.settings.update({ budget: { dailyCents: 40 } });
    expect(cost.budgetExceeded()).toBe(true);
    expect(cost.remainingCents()).toBe(0);
    expect(cost.snapshot().byChannel[0]?.channelId).toBe('c1');
  });

  it('estima tokens cuando el gateway no manda usage', () => {
    env = createTestEnv();
    const cost = new CostService(env.memory, env.settings);
    expect(cost.estimateTokens('12345678')).toBe(2);
    expect(cost.costCents({ promptTokens: 0, completionTokens: 0, totalTokens: 0 })).toBe(0);
  });
});

describe('HealthService', () => {
  it('marca ok cuando base y gateway responden', async () => {
    env = createTestEnv();
    const metrics = new Metrics();
    const cost = new CostService(env.memory, env.settings, metrics);
    const health = new HealthService(new FakeBrain(), env.memory, cost, metrics, console as never, {});
    const snapshot = await health.check();
    expect(snapshot.ok).toBe(true);
    expect(snapshot.checks.map((check) => check.name)).toEqual(expect.arrayContaining(['database', 'gateway', 'budget']));
  });

  it('dispara webhook cuando el gateway falla', async () => {
    env = createTestEnv();
    const metrics = new Metrics();
    const cost = new CostService(env.memory, env.settings, metrics);
    const brain = new FakeBrain();
    brain.healthy = false;
    const calls: unknown[] = [];
    const health = new HealthService(brain, env.memory, cost, metrics, console as never, {
      webhook: 'http://alerts.local/hook',
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push({ url, body: init.body });
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
    });
    const snapshot = await health.check();
    expect(snapshot.ok).toBe(false);
    expect(calls).toHaveLength(1);
  });
});

describe('LogBuffer', () => {
  it('guarda un buffer circular', () => {
    const buffer = new LogBuffer(2);
    buffer.push({ time: 1, level: 30, levelName: 'info', message: 'a', fields: {} });
    buffer.push({ time: 2, level: 30, levelName: 'info', message: 'b', fields: {} });
    buffer.push({ time: 3, level: 40, levelName: 'warn', message: 'c', fields: {} });
    expect(buffer.recent().map((entry) => entry.message)).toEqual(['b', 'c']);
    expect(buffer.recent(10, 40).map((entry) => entry.message)).toEqual(['c']);
    buffer.clear();
    expect(buffer.recent()).toEqual([]);
  });
});
