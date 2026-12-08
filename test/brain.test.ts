import { afterEach, describe, expect, it } from 'vitest';
import { OpenClawBrain, serializeMessages } from '../src/brain/openclaw.js';
import { BrainError, type ChatTool } from '../src/brain/types.js';
import { respondJson, respondSse, startFakeGateway, type FakeGateway } from './helpers/fakeGateway.js';

const gateways: FakeGateway[] = [];
afterEach(async () => {
  await Promise.all(gateways.splice(0).map((gateway) => gateway.close()));
});

function brainFor(gateway: FakeGateway, overrides: Partial<ConstructorParameters<typeof OpenClawBrain>[0]> = {}): OpenClawBrain {
  return new OpenClawBrain({
    baseUrl: gateway.url,
    token: 'test-token',
    agentId: 'karakord',
    maxRetries: 0,
    retryBaseMs: 5,
    timeoutMs: 2_000,
    ...overrides,
  });
}

const request = {
  sessionKey: 'karakord:guild:g1:channel:c1',
  messages: [{ role: 'user' as const, content: '[Discord] hola' }],
};

describe('OpenClawBrain', () => {
  it('hace chat no-streaming y manda las cabeceras del contrato', async () => {
    const gateway = await startFakeGateway();
    gateways.push(gateway);
    const brain = brainFor(gateway);
    const reply = await brain.chat(request);
    expect(reply.text).toBe('Hola desde el gateway falso');
    expect(reply.usage.totalTokens).toBe(15);
    expect(reply.streamed).toBe(false);
    const call = gateway.calls[0];
    expect(call?.body.model).toBe('openclaw/karakord');
    expect(call?.headers.authorization).toBe('Bearer test-token');
    expect(call?.headers['x-openclaw-session-key']).toBe(request.sessionKey);
    expect(call?.headers['x-openclaw-agent-id']).toBe('karakord');
    expect(call?.headers['x-openclaw-message-channel']).toBe('discord');
  });

  it('hace streaming SSE y acumula tokens', async () => {
    const gateway = await startFakeGateway((_call, response) => {
      respondSse(response, ['Hola', ', ', 'Alex'], { usage: true });
    });
    gateways.push(gateway);
    const tokens: string[] = [];
    const reply = await brainFor(gateway).stream(request, (token) => tokens.push(token));
    expect(reply.text).toBe('Hola, Alex');
    expect(reply.streamed).toBe(true);
    expect(tokens.join('')).toBe('Hola, Alex');
    expect(reply.usage.promptTokens).toBe(12);
  });

  it('acepta JSON aunque se pida streaming', async () => {
    const gateway = await startFakeGateway((_call, response) => {
      respondJson(response, 200, {
        choices: [{ message: { content: 'JSON con stream ignorado' } }],
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
      });
    });
    gateways.push(gateway);
    const reply = await brainFor(gateway).stream(request, () => undefined);
    expect(reply.text).toBe('JSON con stream ignorado');
    expect(reply.streamed).toBe(false);
  });

  it('reintenta 5xx y termina bien', async () => {
    let count = 0;
    const gateway = await startFakeGateway((_call, response) => {
      count += 1;
      if (count === 1) respondJson(response, 500, { error: 'boom' });
      else respondJson(response, 200, { choices: [{ message: { content: 'segundo intento' } }] });
    });
    gateways.push(gateway);
    const reply = await brainFor(gateway, { maxRetries: 1 }).chat(request);
    expect(reply.text).toBe('segundo intento');
    expect(count).toBe(2);
  });

  it('no reintenta 4xx no recuperables', async () => {
    const gateway = await startFakeGateway((_call, response) => {
      respondJson(response, 401, { error: 'sin token' });
    });
    gateways.push(gateway);
    await expect(brainFor(gateway, { maxRetries: 3 }).chat(request)).rejects.toMatchObject({
      name: 'BrainError',
      status: 401,
    });
    expect(gateway.calls).toHaveLength(1);
  });

  it('falla claro si no hay token', async () => {
    const gateway = await startFakeGateway();
    gateways.push(gateway);
    const brain = new OpenClawBrain({ baseUrl: gateway.url, agentId: 'karakord' });
    await expect(brain.chat(request)).rejects.toBeInstanceOf(BrainError);
    expect(gateway.calls).toHaveLength(0);
  });

  it('aplica timeout', async () => {
    const gateway = await startFakeGateway((_call, response) => {
      setTimeout(() => {
        if (!response.writableEnded) {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ choices: [{ message: { content: 'tarde' } }] }));
        }
      }, 150);
    });
    gateways.push(gateway);
    await expect(brainFor(gateway, { timeoutMs: 40 }).chat(request)).rejects.toBeInstanceOf(BrainError);
  });

  it('serializa peticiones de la misma sesion y permite paralelismo entre sesiones', async () => {
    let active = 0;
    let maxActive = 0;
    const gateway = await startFakeGateway(async (_call, response) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 25));
      active -= 1;
      respondJson(response, 200, { choices: [{ message: { content: 'ok' } }] });
    });
    gateways.push(gateway);
    const brain = brainFor(gateway, { maxConcurrent: 4 });
    await Promise.all([brain.chat(request), brain.chat(request)]);
    expect(maxActive).toBe(1);
    await Promise.all([
      brain.chat({ ...request, sessionKey: 'karakord:s1' }),
      brain.chat({ ...request, sessionKey: 'karakord:s2' }),
      brain.chat({ ...request, sessionKey: 'karakord:s3' }),
    ]);
    expect(maxActive).toBeGreaterThan(1);
  });

  it('health responde true si /health esta sano', async () => {
    const gateway = await startFakeGateway();
    gateways.push(gateway);
    expect(await brainFor(gateway).health()).toBe(true);
  });

  it('devuelve contenido parcial si el stream se rompe tras tokens', async () => {
    const gateway = await startFakeGateway((_call, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'parcial' } }] })}\n\n`);
      setTimeout(() => response.destroy(), 10);
    });
    gateways.push(gateway);
    const reply = await brainFor(gateway).stream(request, () => undefined);
    expect(reply.text).toBe('parcial');
    expect(reply.streamed).toBe(true);
  });

  it('manda herramientas nativas y parsea tool_calls', async () => {
    const tools: ChatTool[] = [
      {
        type: 'function',
        function: {
          name: 'web_search',
          description: 'Buscar en internet',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        },
      },
    ];
    const gateway = await startFakeGateway((_call, response) => {
      respondJson(response, 200, {
        model: 'openclaw/karakord',
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'web_search', arguments: '{"query":"node"}' },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    });
    gateways.push(gateway);
    const reply = await brainFor(gateway).chat({ ...request, tools });
    expect(reply.text).toBe('');
    expect(reply.toolCalls).toEqual([
      { id: 'call_1', name: 'web_search', arguments: '{"query":"node"}' },
    ]);
    expect(gateway.calls[0]?.body.tools).toEqual(tools);
    expect(gateway.calls[0]?.body.tool_choice).toBe('auto');
  });

  it('serializa los turnos assistant/tool en el formato de OpenAI', () => {
    const messages = serializeMessages([
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'search_memory', arguments: '{"query":"x"}' }],
      },
      {
        role: 'tool',
        content: '{"ok":true}',
        toolCallId: 'call_1',
        name: 'search_memory',
      },
    ]);
    expect(messages[0]).toMatchObject({
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'search_memory', arguments: '{"query":"x"}' },
        },
      ],
    });
    expect(messages[1]).toMatchObject({
      role: 'tool',
      content: '{"ok":true}',
      tool_call_id: 'call_1',
      name: 'search_memory',
    });
  });

  it('degrada a una petición sin herramientas si el proveedor las rechaza', async () => {
    let count = 0;
    const gateway = await startFakeGateway((call, response) => {
      count += 1;
      if (call.body.tools) {
        respondJson(response, 400, { error: 'tools not supported' });
        return;
      }
      respondJson(response, 200, { choices: [{ message: { content: 'sin herramientas' } }] });
    });
    gateways.push(gateway);
    const reply = await brainFor(gateway).chat({
      ...request,
      tools: [
        {
          type: 'function',
          function: { name: 'demo', description: 'demo', parameters: { type: 'object' } },
        },
      ],
    });
    expect(reply.text).toBe('sin herramientas');
    expect(count).toBe(2);
  });
});
