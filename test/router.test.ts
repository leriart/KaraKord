import { afterEach, describe, expect, it } from 'vitest';
import { AnthropicBrain } from '../src/brain/anthropic.js';
import { BrainRouter } from '../src/brain/router.js';
import { SecretStore } from '../src/security/secrets.js';
import { respondJson, respondSse, startFakeGateway, type FakeGateway } from './helpers/fakeGateway.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
let gateway: FakeGateway | undefined;
afterEach(async () => {
  env?.cleanup();
  await gateway?.close();
  gateway = undefined;
});

const request = {
  sessionKey: 'karakord:test',
  messages: [
    { role: 'system' as const, content: 'Eres un bot de prueba.' },
    { role: 'user' as const, content: 'hola' },
  ],
};

describe('BrainRouter', () => {
  it('usa OpenAI-compatible con model y key del dashboard', async () => {
    env = createTestEnv();
    gateway = await startFakeGateway((_call, response) => {
      respondJson(response, 200, {
        model: 'test-model',
        choices: [{ message: { content: 'respuesta generica' } }],
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      });
    });
    const secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
    secrets.set('ai.apiKey', 'sk-test-123');
    env.settings.update({
      connections: {
        ai: {
          provider: 'openai-compatible',
          baseUrl: gateway.url,
          model: 'test-model',
          agentId: 'karakord',
          temperature: 0,
          maxTokens: 64,
          timeoutMs: 2_000,
          maxRetries: 0,
          streaming: false,
        },
      },
    });
    const router = new BrainRouter(env.settings, secrets, env.config);
    const reply = await router.chat(request);
    expect(reply.text).toBe('respuesta generica');
    const call = gateway.calls[0];
    expect(call?.body.model).toBe('test-model');
    expect(call?.headers.authorization).toBe('Bearer sk-test-123');
    expect(call?.headers['x-openclaw-session-key']).toBeUndefined();
    expect(call?.headers['x-openclaw-agent-id']).toBeUndefined();
  });

  it('reconstruye el cliente cuando cambia el modelo', async () => {
    env = createTestEnv();
    gateway = await startFakeGateway((call, response) => {
      respondJson(response, 200, {
        model: String((call.body as { model?: string }).model),
        choices: [{ message: { content: 'ok' } }],
      });
    });
    const secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
    env.settings.update({
      connections: {
        ai: {
          provider: 'openai-compatible',
          baseUrl: gateway.url,
          model: 'model-a',
          agentId: 'karakord',
          temperature: 0,
          maxTokens: 32,
          timeoutMs: 2_000,
          maxRetries: 0,
          streaming: false,
        },
      },
    });
    const router = new BrainRouter(env.settings, secrets, env.config);
    await router.chat(request);
    env.settings.update({ connections: { ai: { model: 'model-b' } } });
    router.invalidate();
    await router.chat(request);
    expect(gateway.calls.map((call) => (call.body as { model: string }).model)).toEqual([
      'model-a',
      'model-b',
    ]);
  });

  it('mantiene las cabeceras de OpenClaw cuando el provider es openclaw', async () => {
    env = createTestEnv();
    gateway = await startFakeGateway((_call, response) => {
      respondJson(response, 200, { choices: [{ message: { content: 'ok' } }] });
    });
    const secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
    secrets.set('ai.apiKey', 'gateway-token');
    env.settings.update({
      connections: {
        ai: {
          provider: 'openclaw',
          baseUrl: gateway.url,
          model: 'openclaw/karakord',
          agentId: 'karakord',
          temperature: 0.7,
          maxTokens: 64,
          timeoutMs: 2_000,
          maxRetries: 0,
          streaming: false,
        },
      },
    });
    const router = new BrainRouter(env.settings, secrets, env.config);
    await router.chat(request);
    const call = gateway.calls[0];
    expect(call?.headers['x-openclaw-session-key']).toBe('karakord:test');
    expect(call?.headers['x-openclaw-agent-id']).toBe('karakord');
    expect(call?.body.model).toBe('openclaw/karakord');
  });

  it('sin useSeparateJudge el juez usa la conexión y key de respuesta', async () => {
    env = createTestEnv();
    gateway = await startFakeGateway((call, response) => {
      respondJson(response, 200, {
        model: String((call.body as { model?: string }).model),
        choices: [{ message: { content: 'ok' } }],
      });
    });
    const secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
    secrets.set('ai.apiKey', 'sk-reply');
    secrets.set('judgeAi.apiKey', 'sk-judge');
    env.settings.update({
      connections: {
        useSeparateJudge: false,
        ai: {
          provider: 'openai-compatible',
          baseUrl: gateway.url,
          model: 'reply-model',
          agentId: 'karakord',
          temperature: 0,
          maxTokens: 64,
          timeoutMs: 2_000,
          maxRetries: 0,
          streaming: false,
        },
        judgeAi: {
          provider: 'openai-compatible',
          baseUrl: gateway.url,
          model: 'judge-model',
          agentId: 'karakord',
          temperature: 0,
          maxTokens: 64,
          timeoutMs: 2_000,
          maxRetries: 0,
          streaming: false,
        },
      },
    });
    const router = new BrainRouter(env.settings, secrets, env.config, 'judge');
    await router.chat(request);
    const call = gateway.calls[0];
    expect(call?.body.model).toBe('reply-model');
    expect(call?.headers.authorization).toBe('Bearer sk-reply');
  });

  it('con useSeparateJudge el juez usa judgeAi y su propia API key', async () => {
    env = createTestEnv();
    gateway = await startFakeGateway((call, response) => {
      respondJson(response, 200, {
        model: String((call.body as { model?: string }).model),
        choices: [{ message: { content: 'ok' } }],
      });
    });
    const secrets = new SecretStore({ db: env.db, file: `${env.dir}/secret.key` });
    secrets.set('ai.apiKey', 'sk-reply');
    secrets.set('judgeAi.apiKey', 'sk-judge');
    env.settings.update({
      connections: {
        useSeparateJudge: true,
        ai: {
          provider: 'openai-compatible',
          baseUrl: gateway.url,
          model: 'reply-model',
          agentId: 'karakord',
          temperature: 0,
          maxTokens: 64,
          timeoutMs: 2_000,
          maxRetries: 0,
          streaming: false,
        },
        judgeAi: {
          provider: 'openai-compatible',
          baseUrl: gateway.url,
          model: 'judge-model',
          agentId: 'karakord',
          temperature: 0,
          maxTokens: 64,
          timeoutMs: 2_000,
          maxRetries: 0,
          streaming: false,
        },
      },
    });
    const replyRouter = new BrainRouter(env.settings, secrets, env.config);
    const judgeRouter = new BrainRouter(env.settings, secrets, env.config, 'judge');
    await judgeRouter.chat(request);
    await replyRouter.chat(request);
    expect(gateway.calls[0]?.body.model).toBe('judge-model');
    expect(gateway.calls[0]?.headers.authorization).toBe('Bearer sk-judge');
    expect(gateway.calls[1]?.body.model).toBe('reply-model');
    expect(gateway.calls[1]?.headers.authorization).toBe('Bearer sk-reply');

    env.settings.update({ connections: { judgeAi: { model: 'judge-model-2' } } });
    judgeRouter.invalidate();
    await judgeRouter.chat(request);
    await replyRouter.chat(request);
    expect(gateway.calls[2]?.body.model).toBe('judge-model-2');
    expect(gateway.calls[3]?.body.model).toBe('reply-model');
  });
});

describe('SettingsService conexiones', () => {
  it('rellena judgeAi y useSeparateJudge en settings antiguos', () => {
    env = createTestEnv();
    const current = env.settings.get();
    const legacy = JSON.parse(JSON.stringify(current)) as {
      connections: Record<string, unknown>;
    };
    delete legacy.connections.judgeAi;
    delete legacy.connections.useSeparateJudge;
    const legacyAi = legacy.connections.ai as { model: string };
    legacyAi.model = 'legacy-model';
    env.db
      .prepare(
        `INSERT INTO settings(key, value, updated_at) VALUES ('runtime', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(legacy), Date.now());
    env.settings.invalidate();

    const loaded = env.settings.get();
    expect(loaded.connections.useSeparateJudge).toBe(false);
    expect(loaded.connections.judgeAi).toMatchObject({
      provider: current.connections.ai.provider,
      baseUrl: current.connections.ai.baseUrl,
      model: 'legacy-model',
    });
  });

  it('por defecto el juez clona la conexión de IA, incluido el modelo', () => {
    env = createTestEnv();
    const connections = env.settings.get().connections;
    expect(connections.useSeparateJudge).toBe(false);
    expect(connections.judgeAi).toEqual(connections.ai);
  });
});

describe('AnthropicBrain', () => {
  it('hace chat no-streaming con system separado', async () => {
    gateway = await startFakeGateway((call, response) => {
      const body = call.body as { system?: string; messages?: Array<{ role: string }> };
      expect(body.system).toContain('bot de prueba');
      expect(body.messages?.[0]?.role).toBe('user');
      respondJson(response, 200, {
        model: 'claude-test',
        content: [{ type: 'text', text: 'hola desde anthropic' }],
        usage: { input_tokens: 3, output_tokens: 4 },
      });
    });
    const brain = new AnthropicBrain({
      baseUrl: gateway.url,
      apiKey: 'anthropic-key',
      model: 'claude-test',
      maxRetries: 0,
      streamEnabled: false,
      maxTokens: 64,
    });
    const reply = await brain.chat(request);
    expect(reply.text).toBe('hola desde anthropic');
    expect(reply.usage).toEqual({ promptTokens: 3, completionTokens: 4, totalTokens: 7 });
    expect(gateway.calls[0]?.headers['x-api-key']).toBe('anthropic-key');
    expect(gateway.calls[0]?.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('hace streaming SSE', async () => {
    gateway = await startFakeGateway((_call, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { model: 'claude-test', usage: { input_tokens: 5 } } })}\n\n`);
      response.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hola ' } })}\n\n`);
      response.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'mundo' } })}\n\n`);
      response.write(`event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 2 } })}\n\n`);
      response.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      response.end();
    });
    const tokens: string[] = [];
    const brain = new AnthropicBrain({
      baseUrl: gateway.url,
      apiKey: 'anthropic-key',
      model: 'claude-test',
      maxRetries: 0,
      streamEnabled: true,
    });
    const reply = await brain.stream(request, (token) => tokens.push(token));
    expect(reply.text).toBe('Hola mundo');
    expect(tokens.join('')).toBe('Hola mundo');
    expect(reply.usage.promptTokens).toBe(5);
    expect(reply.usage.completionTokens).toBe(2);
  });

  it('propaga la señal del llamador: un abort no espera al timeout ni reintenta', async () => {
    let callCount = 0;
    gateway = await startFakeGateway((_call, response) => {
      callCount += 1;
      // Deja la respuesta abierta: solo el abort del llamador puede cerrarla.
      response.writeHead(200, { 'content-type': 'application/json' });
    });
    const brain = new AnthropicBrain({
      baseUrl: gateway.url,
      apiKey: 'anthropic-key',
      model: 'claude-test',
      maxRetries: 2,
      timeoutMs: 10_000,
    });
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(), 50);
    await expect(brain.chat({ ...request, signal: controller.signal })).rejects.toThrow();
    expect(callCount).toBe(1);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('un abort a mitad de stream no devuelve el texto parcial', async () => {
    gateway = await startFakeGateway((_call, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(
        `data: ${JSON.stringify({
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'a medias' },
        })}\n\n`,
      );
    });
    const brain = new AnthropicBrain({
      baseUrl: gateway.url,
      apiKey: 'anthropic-key',
      model: 'claude-test',
      maxRetries: 2,
      streamEnabled: true,
      timeoutMs: 10_000,
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 80);
    await expect(
      brain.stream({ ...request, signal: controller.signal }, () => undefined),
    ).rejects.toThrow();
  });

  it('manda herramientas, parsea tool_use y serializa tool_result', async () => {
    let callCount = 0;
    gateway = await startFakeGateway((call, response) => {
      callCount += 1;
      const body = call.body as { messages?: Array<{ role: string; content: unknown }> };
      if (callCount === 1) {
        expect(call.body.tools).toHaveLength(1);
        respondJson(response, 200, {
          model: 'claude-test',
          content: [
            {
              type: 'tool_use',
              id: 'tool_1',
              name: 'web_search',
              input: { query: 'node' },
            },
          ],
          usage: { input_tokens: 3, output_tokens: 4 },
        });
        return;
      }
      const serialized = JSON.stringify(body.messages);
      expect(serialized).toContain('"type":"tool_use"');
      expect(serialized).toContain('"type":"tool_result"');
      expect(serialized).toContain('"tool_use_id":"tool_1"');
      respondJson(response, 200, {
        model: 'claude-test',
        content: [{ type: 'text', text: 'listo' }],
        usage: { input_tokens: 3, output_tokens: 1 },
      });
    });
    const brain = new AnthropicBrain({
      baseUrl: gateway.url,
      apiKey: 'anthropic-key',
      model: 'claude-test',
      maxRetries: 0,
      streamEnabled: false,
    });
    const tools = [
      {
        type: 'function' as const,
        function: {
          name: 'web_search',
          description: 'Buscar',
          parameters: { type: 'object', properties: { query: { type: 'string' } } },
        },
      },
    ];
    const first = await brain.chat({ ...request, tools });
    expect(first.toolCalls).toEqual([
      { id: 'tool_1', name: 'web_search', arguments: '{"query":"node"}' },
    ]);
    const second = await brain.chat({
      ...request,
      tools,
      messages: [
        ...request.messages,
        { role: 'assistant', content: '', toolCalls: first.toolCalls },
        {
          role: 'tool',
          content: '{"ok":true}',
          toolCallId: 'tool_1',
          name: 'web_search',
        },
      ],
    });
    expect(second.text).toBe('listo');
    expect(callCount).toBe(2);
  });
});
