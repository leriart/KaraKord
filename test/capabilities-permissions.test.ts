import { afterEach, describe, expect, it } from 'vitest';
import { createBuiltinCapabilities } from '../src/capabilities/builtin.js';
import {
  CapabilityRegistry,
  type CapabilityRegistryOptions,
} from '../src/capabilities/registry.js';
import { logger } from '../src/logger.js';
import { Metrics } from '../src/observability/metrics.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { createFakeMessage } from './helpers/fakeDiscord.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

const owner = { actor: 'owner', role: 'owner' as const };
const admin = { actor: 'admin', role: 'admin' as const };

function buildRegistry(options: CapabilityRegistryOptions = {}) {
  env = createTestEnv();
  const registry = new CapabilityRegistry(env.db, env.memory, logger, new Metrics(), options);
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
    id: 'test.permission',
    name: 'Capacidad con permisos',
    description: 'Prueba el filtrado de permisos del sandbox.',
    permissions: [],
    inputs: { x: { type: 'number', required: true } },
    outputs: { value: { type: 'number', required: true } },
    cost: 'low',
    risk: 'read-only',
    tests: ['test/capabilities-permissions.test.ts'],
    code: 'return { value: input.x };',
    ...overrides,
  };
}

describe('permisos de capacidades', () => {
  it.each([
    'network:local',
    'network:external',
    'filesystem:read',
    'filesystem:write',
    'env:read',
    'process:spawn',
    'exec:shell',
    'exec:amp',
  ])('rechaza %s al aprobar si el registro no lo autoriza', (permission) => {
    const registry = buildRegistry();
    const id = `test.deny-${permission.replace(':', '-')}`;
    const proposal = registry.propose(manifest({ id, permissions: [permission] }), admin);
    expect(proposal.status).toBe('proposed');
    expect(() => registry.approve(proposal.id, owner)).toThrow(/Permisos no autorizados/);
  });

  it('mantiene el codigo en la propuesta para revisarlo antes de aprobar', () => {
    const registry = buildRegistry();
    const code = 'return { value: input.x + 1 };';
    const proposal = registry.propose(
      manifest({ id: 'test.review', permissions: ['network:external'], code }),
      admin,
    );
    expect(registry.getProposal(proposal.id)?.code).toBe(code);
    expect(registry.listProposals('proposed').find((item) => item.id === proposal.id)?.code).toBe(code);
  });

  it('no ejecuta una capacidad habilitada si el registro no autoriza sus permisos', async () => {
    const permissive = buildRegistry({ sandboxPermissions: ['network:external'] });
    const proposal = permissive.propose(
      manifest({ id: 'test.network', permissions: ['network:external'] }),
      admin,
    );
    permissive.approve(proposal.id, owner);

    const strict = new CapabilityRegistry(env.db, env.memory, logger, new Metrics());
    const result = await strict.invoke('test.network', { x: 1 }, owner);
    expect(result.ok).toBe(false);
    expect(result.output).toBeUndefined();
    expect(result.error).toMatch(/Permisos no autorizados/);
    expect(strict.listRuns('test.network').some((run) => !run.ok && /Permisos/.test(run.error ?? ''))).toBe(
      true,
    );
  });

  it('permite aprobar y ejecutar cuando la configuracion autoriza el permiso', async () => {
    const registry = buildRegistry({ sandboxPermissions: ['network:local'] });
    const proposal = registry.propose(
      manifest({ id: 'test.allowed', permissions: ['network:local'] }),
      admin,
    );
    expect(() => registry.approve(proposal.id, owner)).not.toThrow();
    const result = await registry.invoke('test.allowed', { x: 7 }, owner);
    expect(result.ok).toBe(true);
    expect(result.output).toEqual({ value: 7 });
  });

  it('un permiso autorizado no concede red por si mismo', async () => {
    const registry = buildRegistry({ sandboxPermissions: ['network:external'] });
    const proposal = registry.propose(
      manifest({
        id: 'test.netcode',
        permissions: ['network:external'],
        code: 'return fetch("http://127.0.0.1:9/");',
      }),
      admin,
    );
    registry.approve(proposal.id, owner);
    const result = await registry.invoke('test.netcode', { x: 1 }, owner);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/fetch|undefined|not a function/i);
  });

  it('no permite rehabilitar una capacidad con permisos no autorizados', () => {
    const permissive = buildRegistry({ sandboxPermissions: ['env:read'] });
    const proposal = permissive.propose(
      manifest({ id: 'test.env', permissions: ['env:read'] }),
      admin,
    );
    permissive.approve(proposal.id, owner);
    permissive.setEnabled('test.env', false, owner);

    const strict = new CapabilityRegistry(env.db, env.memory, logger, new Metrics());
    expect(() => strict.setEnabled('test.env', true, owner)).toThrow(/Permisos no autorizados/);
  });

  it('sigue rechazando secrets:read en la propuesta', () => {
    const registry = buildRegistry({ sandboxPermissions: ['secrets:read'] });
    expect(() =>
      registry.propose(manifest({ id: 'test.secrets', permissions: ['secrets:read'] }), admin),
    ).toThrow(/secrets/);
  });
});
