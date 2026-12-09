import { afterEach, describe, expect, it } from 'vitest';
import { BrainRouter } from '../src/brain/router.js';
import { providerSecretName, resolveConnection } from '../src/brain/roles.js';
import { SecretStore } from '../src/security/secrets.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { respondJson, startFakeGateway, type FakeGateway } from './helpers/fakeGateway.js';

let env: TestEnv;
let gateway: FakeGateway | undefined;

afterEach(async () => {
  env?.cleanup();
  await gateway?.close();
  gateway = undefined;
});

describe('resolveConnection', () => {
  it('construye el nombre del secreto de un proveedor', () => {
    expect(providerSecretName('deepseek')).toBe('provider.deepseek.apiKey');
  });

  it('hereda la conexion antigua cuando todos los roles estan vacios', () => {
    env = createTestEnv();
    env.settings.update({
      connections: {
        ai: {
          provider: 'openai-compatible',
          baseUrl: 'https://api.example/v1',
          model: 'legacy-model',
          temperature: 0.25,
          timeoutMs: 2_500,
        },
      },
    });
    const settings = env.settings.get();
    const resolved = resolveConnection(settings, 'reply');

    expect(resolved).toMatchObject({
      source: 'legacy',
      providerId: '',
      api: 'openai-compatible',
      baseUrl: 'https://api.example/v1',
      model: 'legacy-model',
      secretName: 'ai.apiKey',
    });
    expect(resolved.params).toEqual(settings.connections.ai);
    expect(resolved.params.temperature).toBe(0.25);
  });

  it('usa el catalogo y hereda los parametros de connections.ai cuando el rol esta asignado', () => {
    env = createTestEnv();
    env.settings.update({
      connections: {
        ai: { temperature: 0.15, timeoutMs: 2_500, model: 'legacy-model' },
        roles: { reply: { provider: 'deepseek', model: 'deepseek-chat' } },
      },
    });
    const resolved = resolveConnection(env.settings.get(), 'reply');

    expect(resolved).toMatchObject({
      source: 'role',
      providerId: 'deepseek',
      api: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      secretName: 'provider.deepseek.apiKey',
    });
    // El modelo resuelto cambia, pero los parametros siguen viniendo de ai.
    expect(resolved.params.model).toBe('legacy-model');
    expect(resolved.params.temperature).toBe(0.15);
    expect(resolved.params.timeoutMs).toBe(2_500);
  });

  it('respeta la baseUrl sobreescrita del operador', () => {
    env = createTestEnv();
    env.settings.update({
      connections: {
        providers: { deepseek: { baseUrl: 'https://proxy.example/v1' } },
        roles: { reply: { provider: 'deepseek', model: 'deepseek-chat' } },
      },
    });

    expect(resolveConnection(env.settings.get(), 'reply').baseUrl).toBe(
      'https://proxy.example/v1',
    );
  });

  it('cae a legacy con un proveedor desconocido, sin lanzar', () => {
    env = createTestEnv();
    env.settings.update({
      connections: { roles: { reply: { provider: 'proveedor-fantasma', model: 'x' } } },
    });

    expect(() => resolveConnection(env.settings.get(), 'reply')).not.toThrow();
    expect(resolveConnection(env.settings.get(), 'reply')).toMatchObject({
      source: 'legacy',
      providerId: '',
      secretName: 'ai.apiKey',
    });
  });

  it('cae a legacy cuando el rol no tiene modelo', () => {
    env = createTestEnv();
    env.settings.update({
      connections: { roles: { reply: { provider: 'deepseek', model: '' } } },
    });

    expect(resolveConnection(env.settings.get(), 'reply')).toMatchObject({
      source: 'legacy',
      providerId: '',
    });
  });

  it('el juez separado usa judgeAi y su secreto', () => {
    env = createTestEnv();
    env.settings.update({
      connections: {
        useSeparateJudge: true,
        ai: { temperature: 0.1 },
        judgeAi: { model: 'judge-legacy', temperature: 0.9 },
      },
    });
    const resolved = resolveConnection(env.settings.get(), 'judge');

    expect(resolved).toMatchObject({
      source: 'legacy',
      api: 'openclaw',
      model: 'judge-legacy',
      secretName: 'judgeAi.apiKey',
    });
    expect(resolved.params.temperature).toBe(0.9);
  });

  it('un rol de juez asignado ignora judgeAi y hereda parametros de ai', () => {
    env = createTestEnv();
    env.settings.update({
      connections: {
        useSeparateJudge: true,
        ai: { temperature: 0.2 },
        judgeAi: { model: 'judge-legacy', temperature: 0.9 },
        roles: { judge: { provider: 'deepseek', model: 'deepseek-chat' } },
      },
    });
    const resolved = resolveConnection(env.settings.get(), 'judge');

    expect(resolved).toMatchObject({
      source: 'role',
      providerId: 'deepseek',
      model: 'deepseek-chat',
      secretName: 'provider.deepseek.apiKey',
    });
    expect(resolved.params.temperature).toBe(0.2);
  });

  it('resuelve tambien el rol image aunque no lo use BrainRouter', () => {
    env = createTestEnv();
    env.settings.update({
      connections: { roles: { image: { provider: 'openai', model: 'gpt-4o' } } },
    });

    expect(resolveConnection(env.settings.get(), 'image')).toMatchObject({
      source: 'role',
      providerId: 'openai',
      model: 'gpt-4o',
      secretName: 'provider.openai.apiKey',
    });
  });
});

const request = {
  sessionKey: 'karakord:roles-test',
  messages: [
    { role: 'system' as const, content: 'Eres un bot de prueba.' },
    { role: 'user' as const, content: 'hola' },
  ],
};

describe('BrainRouter por roles', () => {
  it('cambia de cliente al cambiar el rol en ajustes, sin reiniciar', async () => {
    env = createTestEnv();
    gateway = await startFakeGateway((call, response) => {
      respondJson(response, 200, {
        model: String((call.body as { model?: string }).model),
        choices: [{ message: { content: 'ok' } }],
      });
    });
    const secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
    secrets.set('ai.apiKey', 'sk-legacy');
    secrets.set('provider.deepseek.apiKey', 'sk-deepseek');
    secrets.set('provider.openai.apiKey', 'sk-openai');

    env.settings.update({
      connections: {
        ai: {
          provider: 'openai-compatible',
          baseUrl: gateway.url,
          model: 'legacy-model',
          agentId: 'karakord',
          temperature: 0,
          maxTokens: 32,
          timeoutMs: 2_000,
          maxRetries: 0,
          streaming: false,
        },
        providers: {
          deepseek: { baseUrl: gateway.url },
          openai: { baseUrl: gateway.url },
        },
        roles: { reply: { provider: 'deepseek', model: 'deepseek-role-model' } },
      },
    });
    const router = new BrainRouter(env.settings, secrets, env.config);

    expect(router.describe()).toEqual({
      role: 'reply',
      source: 'role',
      providerId: 'deepseek',
      model: 'deepseek-role-model',
    });
    await router.chat(request);

    env.settings.update({
      connections: { roles: { reply: { provider: 'openai', model: 'openai-role-model' } } },
    });
    await router.chat(request);

    expect(gateway.calls.map((call) => (call.body as { model: string }).model)).toEqual([
      'deepseek-role-model',
      'openai-role-model',
    ]);
    expect(gateway.calls[0]?.headers.authorization).toBe('Bearer sk-deepseek');
    expect(gateway.calls[1]?.headers.authorization).toBe('Bearer sk-openai');
    expect(router.describe()).toMatchObject({
      source: 'role',
      providerId: 'openai',
      model: 'openai-role-model',
    });
  });

  it('vuelve a la conexion heredada si se limpia el rol', async () => {
    env = createTestEnv();
    gateway = await startFakeGateway((call, response) => {
      respondJson(response, 200, {
        model: String((call.body as { model?: string }).model),
        choices: [{ message: { content: 'ok' } }],
      });
    });
    const secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
    secrets.set('ai.apiKey', 'sk-legacy');
    secrets.set('provider.deepseek.apiKey', 'sk-deepseek');
    env.settings.update({
      connections: {
        ai: {
          provider: 'openai-compatible',
          baseUrl: gateway.url,
          model: 'legacy-model',
          agentId: 'karakord',
          temperature: 0,
          maxTokens: 32,
          timeoutMs: 2_000,
          maxRetries: 0,
          streaming: false,
        },
        providers: { deepseek: { baseUrl: gateway.url } },
        roles: { reply: { provider: 'deepseek', model: 'deepseek-role-model' } },
      },
    });
    const router = new BrainRouter(env.settings, secrets, env.config);
    await router.chat(request);

    env.settings.update({ connections: { roles: { reply: { provider: '', model: '' } } } });
    await router.chat(request);

    expect(gateway.calls[1]?.body.model).toBe('legacy-model');
    expect(gateway.calls[1]?.headers.authorization).toBe('Bearer sk-legacy');
    expect(router.describe()).toMatchObject({ source: 'legacy', providerId: '' });
  });
});
