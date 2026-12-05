import { afterEach, describe, expect, it } from 'vitest';
import { CapabilityRegistry } from '../src/capabilities/registry.js';
import { createBuiltinCapabilities } from '../src/capabilities/builtin.js';
import { extractCapabilityProposals } from '../src/capabilities/proposal.js';
import { logger } from '../src/logger.js';
import { Metrics } from '../src/observability/metrics.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { createFakeMessage } from './helpers/fakeDiscord.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

const owner = { actor: 'owner', role: 'owner' as const };
const admin = { actor: 'admin', role: 'admin' as const };

function buildRegistry() {
  env = createTestEnv();
  const registry = new CapabilityRegistry(env.db, env.memory, logger, new Metrics());
  const fake = createFakeMessage();
  for (const builtin of createBuiltinCapabilities({
    memory: env.memory,
    client: fake.client as never,
    startedAt: Date.now(),
  })) {
    registry.registerBuiltin(builtin);
  }
  return registry;
}

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    id: 'test.double',
    name: 'Doble de prueba',
    description: 'Duplica un numero de entrada.',
    permissions: [],
    inputs: { x: { type: 'number', required: true } },
    outputs: { double: { type: 'number', required: true } },
    cost: 'low',
    risk: 'read-only',
    tests: ['test/capabilities.test.ts'],
    code: 'return { double: input.x * 2 };',
    ...overrides,
  };
}

describe('CapabilityRegistry', () => {
  it('registra builtins y los ejecuta', async () => {
    const registry = buildRegistry();
    const result = await registry.invoke('karakord.status', {}, owner);
    expect(result.ok).toBe(true);
    expect(result.output).toMatchObject({ messages: expect.any(Number), channels: expect.any(Number) });
    expect(registry.list().some((cap) => cap.id === 'karakord.status')).toBe(true);
  });

  it('propone, aprueba, ejecuta, deshabilita y revierte sin tocar el nucleo', async () => {
    const registry = buildRegistry();
    const proposal = registry.propose(manifest(), admin);
    expect(proposal.status).toBe('proposed');
    const approved = registry.approve(proposal.id, owner);
    expect(approved.status).toBe('enabled');
    expect(approved.version).toBe(1);
    const run = await registry.invoke('test.double', { x: 21 }, owner);
    expect(run.ok).toBe(true);
    expect(run.output).toEqual({ double: 42 });

    const v2 = registry.propose(manifest({ code: 'return { double: input.x * 3 };' }), admin);
    const approvedV2 = registry.approve(v2.id, owner);
    expect(approvedV2.version).toBe(2);
    expect((await registry.invoke('test.double', { x: 2 }, owner)).output).toEqual({ double: 6 });

    const rolled = registry.rollback('test.double', owner);
    expect(rolled.version).toBe(1);
    expect((await registry.invoke('test.double', { x: 2 }, owner)).output).toEqual({ double: 4 });

    registry.setEnabled('test.double', false, owner);
    await expect(registry.invoke('test.double', { x: 1 }, owner)).rejects.toThrow('deshabilitada');
    expect(registry.listProposals()).toHaveLength(2);
    expect(registry.listRuns('test.double').length).toBeGreaterThanOrEqual(3);
  });

  it('valida la entrada y la salida del manifiesto', async () => {
    const registry = buildRegistry();
    const proposal = registry.propose(
      manifest({ id: 'test.output', outputs: { required: { type: 'string', required: true } }, code: 'return {};' }),
      admin,
    );
    registry.approve(proposal.id, owner);
    const missingInput = await registry.invoke('test.output', {}, owner);
    expect(missingInput.ok).toBe(false);
    const missingOutput = await registry.invoke('test.output', { x: 1 }, owner);
    // x no declarado en este manifiesto, pero el sandbox devuelve {} y falla la salida.
    expect(missingOutput.ok).toBe(false);
    expect(missingOutput.error).toContain('salida');
  });

  it('solo el owner aprueba capacidades peligrosas', async () => {
    const registry = buildRegistry();
    const proposal = registry.propose(
      manifest({ id: 'test.danger', risk: 'dangerous', code: 'return { double: 1 };' }),
      admin,
    );
    expect(() => registry.approve(proposal.id, admin)).toThrow('owner');
    const approved = registry.approve(proposal.id, owner);
    expect(approved.manifest.risk).toBe('dangerous');
    await expect(registry.invoke('test.danger', { x: 1 }, admin)).rejects.toThrow('owner');
    expect((await registry.invoke('test.danger', { x: 1 }, owner)).ok).toBe(true);
  });

  it('rechaza propuestas invalidas y builtins desde el bot', () => {
    const registry = buildRegistry();
    expect(() => registry.propose({ id: 'mal' }, admin)).toThrow();
    expect(() =>
      registry.propose(
        manifest({ id: 'test.builtin', runtime: 'builtin' }),
        admin,
      ),
    ).toThrow('builtin');
    expect(registry.proposeFromBot({ id: 'mal' }, { userId: 'u1', channelId: 'c1' })).toBeNull();
    expect(
      registry.proposeFromBot(manifest({ id: 'test.bot' }), { userId: 'u1', channelId: 'c1' }),
    ).not.toBeNull();
  });

  it('rechaza proposals peligrosas con secrets:read', () => {
    const registry = buildRegistry();
    expect(() =>
      registry.propose(manifest({ id: 'test.secrets', permissions: ['secrets:read'] }), admin),
    ).toThrow('secrets');
  });

  it('corta el codigo del sandbox por timeout', async () => {
    const registry = buildRegistry();
    const proposal = registry.propose(
      manifest({ id: 'test.loop', code: 'while (true) {}' }),
      admin,
    );
    registry.approve(proposal.id, owner);
    const result = await registry.invoke('test.loop', { x: 1 }, owner);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Timeout|tiempo|termin|timed/i);
  });
});

describe('propuestas en texto', () => {
  it('extrae bloques de capacidad y limpia el texto', () => {
    const payload = manifest();
    const result = extractCapabilityProposals(
      `Antes [[CAPABILITY_PROPOSAL]]${JSON.stringify(payload)}[[/CAPABILITY_PROPOSAL]] despues`,
    );
    expect(result.proposals).toHaveLength(1);
    expect(result.text).toBe('Antes  despues');
  });

  it('ignora JSON invalido', () => {
    const result = extractCapabilityProposals('[[CAPABILITY_PROPOSAL]]no-json[[/CAPABILITY_PROPOSAL]]');
    expect(result.proposals).toHaveLength(0);
  });
});
