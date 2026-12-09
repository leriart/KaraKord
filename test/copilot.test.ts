import { describe, expect, it } from 'vitest';
import {
  CopilotBrain,
  fetchCopilotUser,
  listCopilotModels,
  pollCopilotDeviceFlow,
  startCopilotDeviceFlow,
} from '../src/brain/copilot.js';

interface FetchCall {
  url: string;
  init: RequestInit;
}

type FetchImpl = typeof fetch;

function urlOf(input: Parameters<FetchImpl>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function fakeFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
  calls: FetchCall[] = [],
): FetchImpl {
  const impl = async (
    input: Parameters<FetchImpl>[0],
    init?: Parameters<FetchImpl>[1],
  ): Promise<Response> => {
    const url = urlOf(input);
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit);
  };
  return impl as FetchImpl;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function headersOf(init: RequestInit): Record<string, string> {
  return (init.headers ?? {}) as Record<string, string>;
}

function bodyOf(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('se esperaba un rechazo');
}

const request = {
  sessionKey: 'karakord:copilot-test',
  messages: [
    { role: 'system' as const, content: 'Eres un bot de prueba.' },
    { role: 'user' as const, content: 'hola' },
  ],
};

function exchangeThenChat(
  calls: FetchCall[],
  chat: (url: string) => Response | Promise<Response>,
  expiresInSeconds = 3_600,
): FetchImpl {
  let exchanges = 0;
  return fakeFetch((url) => {
    if (url === 'https://api.github.com/copilot_internal/v2/token') {
      exchanges += 1;
      return json({
        token: `copilot-token-${exchanges}`,
        expires_at: Math.floor(Date.now() / 1_000) + expiresInSeconds,
      });
    }
    return chat(url);
  }, calls);
}

describe('startCopilotDeviceFlow', () => {
  it('pide el codigo de dispositivo con el client id inyectado', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = fakeFetch(
      () =>
        json({
          device_code: 'device-123',
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://github.com/login/device',
          expires_in: 900,
          interval: 5,
        }),
      calls,
    );

    const flow = await startCopilotDeviceFlow({ fetchImpl, clientId: 'client-test' });

    expect(flow).toEqual({
      deviceCode: 'device-123',
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://github.com/login/device',
      expiresIn: 900,
      interval: 5,
    });
    expect(calls[0]?.url).toBe('https://github.com/login/device/code');
    expect(headersOf(calls[0]!.init).accept).toBe('application/json');
    expect(bodyOf(calls[0]!.init)).toEqual({
      client_id: 'client-test',
      scope: 'read:user',
    });
  });

  it('usa la variable de entorno y, sin ella, el client id de VS Code', async () => {
    const previous = process.env.KARAKORD_COPILOT_CLIENT_ID;
    try {
      delete process.env.KARAKORD_COPILOT_CLIENT_ID;
      const firstCalls: FetchCall[] = [];
      await startCopilotDeviceFlow({
        fetchImpl: fakeFetch(
          () => json({ device_code: 'd', user_code: 'u', verification_uri: 'v' }),
          firstCalls,
        ),
      });
      expect(bodyOf(firstCalls[0]!.init).client_id).toBe('Iv1.b507a08c87ecfe98');

      process.env.KARAKORD_COPILOT_CLIENT_ID = 'env-client';
      const secondCalls: FetchCall[] = [];
      await startCopilotDeviceFlow({
        fetchImpl: fakeFetch(
          () => json({ device_code: 'd', user_code: 'u', verification_uri: 'v' }),
          secondCalls,
        ),
      });
      expect(bodyOf(secondCalls[0]!.init).client_id).toBe('env-client');
    } finally {
      if (previous === undefined) delete process.env.KARAKORD_COPILOT_CLIENT_ID;
      else process.env.KARAKORD_COPILOT_CLIENT_ID = previous;
    }
  });
});

describe('pollCopilotDeviceFlow', () => {
  it('traduce los estados de GitHub y devuelve el token al autorizar', async () => {
    const responses = [
      { error: 'authorization_pending' },
      { error: 'slow_down' },
      { error: 'expired_token' },
      { error: 'access_denied' },
      { access_token: 'gho-device-token' },
    ];
    let index = 0;
    const calls: FetchCall[] = [];
    const fetchImpl = fakeFetch(() => json(responses[index++]!), calls);

    expect(await pollCopilotDeviceFlow('device-123', { fetchImpl })).toEqual({
      status: 'pending',
    });
    expect(await pollCopilotDeviceFlow('device-123', { fetchImpl })).toEqual({
      status: 'slow_down',
    });
    expect(await pollCopilotDeviceFlow('device-123', { fetchImpl })).toEqual({
      status: 'expired',
    });
    expect(await pollCopilotDeviceFlow('device-123', { fetchImpl })).toEqual({
      status: 'denied',
    });
    expect(await pollCopilotDeviceFlow('device-123', { fetchImpl })).toEqual({
      status: 'ok',
      token: 'gho-device-token',
    });
    expect(calls[0]?.url).toBe('https://github.com/login/oauth/access_token');
    expect(bodyOf(calls[0]!.init)).toMatchObject({
      device_code: 'device-123',
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
  });
});

describe('fetchCopilotUser', () => {
  it('devuelve el login y usa el token OAuth', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = fakeFetch(() => json({ login: 'octocat' }), calls);

    expect(await fetchCopilotUser('gho-oauth', { fetchImpl })).toEqual({ login: 'octocat' });
    expect(calls[0]?.url).toBe('https://api.github.com/user');
    expect(headersOf(calls[0]!.init).authorization).toBe('token gho-oauth');
  });

  it('devuelve null si GitHub rechaza el token', async () => {
    const fetchImpl = fakeFetch(() => new Response('no', { status: 401 }));
    expect(await fetchCopilotUser('gho-oauth', { fetchImpl })).toBeNull();
  });
});

describe('listCopilotModels', () => {
  it('filtra a modelos de chat habilitados y marca vision', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = fakeFetch((url) => {
      if (url === 'https://api.github.com/copilot_internal/v2/token') {
        return json({ token: 'copilot-token', expires_at: Math.floor(Date.now() / 1_000) + 600 });
      }
      return json({
        data: [
          {
            id: 'gpt-4o',
            name: 'GPT-4o',
            capabilities: { type: 'chat', supports: { vision: true } },
            policy: { state: 'enabled' },
          },
          {
            id: 'text-embedding-3-small',
            name: 'Embeddings',
            capabilities: { type: 'embeddings' },
          },
          {
            id: 'disabled-chat',
            name: 'Disabled',
            capabilities: { type: 'chat' },
            policy: { state: 'disabled' },
          },
          { id: 'claude-sonnet', capabilities: { type: 'chat' } },
        ],
      });
    }, calls);

    const models = await listCopilotModels('gho-oauth', { fetchImpl });

    expect(models).toEqual([
      { id: 'gpt-4o', name: 'GPT-4o', vision: true },
      { id: 'claude-sonnet', name: 'claude-sonnet', vision: false },
    ]);
    const modelsCall = calls.find((call) => call.url.endsWith('/models'));
    expect(modelsCall?.url).toBe('https://api.githubcopilot.com/models');
    expect(headersOf(modelsCall!.init).authorization).toBe('Bearer copilot-token');
  });
});

describe('CopilotBrain', () => {
  it('cachea el token corto y lo manda en las cabeceras de Copilot', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = exchangeThenChat(calls, () =>
      json({
        model: 'gpt-4o',
        choices: [{ message: { content: 'hola desde copilot' } }],
        usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
      }),
    );
    const brain = new CopilotBrain({
      githubToken: 'gho-oauth-secret',
      model: 'gpt-4o',
      fetchImpl,
      streamEnabled: false,
      maxRetries: 0,
    });

    const reply = await brain.chat(request);
    await brain.chat(request);

    expect(reply.text).toBe('hola desde copilot');
    expect(reply.usage).toEqual({ promptTokens: 2, completionTokens: 3, totalTokens: 5 });
    const exchange = calls.filter((call) => call.url.includes('copilot_internal'));
    expect(exchange).toHaveLength(1);
    expect(headersOf(exchange[0]!.init).authorization).toBe('token gho-oauth-secret');

    const chats = calls.filter((call) => call.url.endsWith('/chat/completions'));
    expect(chats).toHaveLength(2);
    const headers = headersOf(chats[0]!.init);
    expect(headers.authorization).toBe('Bearer copilot-token-1');
    expect(headers['copilot-integration-id']).toBe('vscode-chat');
    expect(headers['editor-version']).toBe('vscode/1.105.1');
    expect(headers['editor-plugin-version']).toBe('copilot-chat/0.32.4');
    expect(headers['user-agent']).toBe('GitHubCopilotChat/0.32.4');
    expect(headers['openai-intent']).toBe('conversation-edits');
    expect(headers['x-initiator']).toBe('user');
    expect(headers['copilot-vision-request']).toBeUndefined();
    expect(calls.some((call) => JSON.stringify(call.init).includes('gho-oauth-secret') && call.url.endsWith('/chat/completions'))).toBe(false);
  });

  it('renueva el token dos minutos antes de caducar', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = exchangeThenChat(
      calls,
      () => json({ model: 'gpt-4o', choices: [{ message: { content: 'ok' } }] }),
      60,
    );
    const brain = new CopilotBrain({
      githubToken: 'gho-oauth',
      model: 'gpt-4o',
      fetchImpl,
      streamEnabled: false,
      maxRetries: 0,
    });

    await brain.chat(request);
    await brain.chat(request);

    const exchanges = calls.filter((call) => call.url.includes('copilot_internal'));
    const chats = calls.filter((call) => call.url.endsWith('/chat/completions'));
    expect(exchanges).toHaveLength(2);
    expect(headersOf(chats[1]!.init).authorization).toBe('Bearer copilot-token-2');
  });

  it('marca x-initiator agent y vision cuando hay turnos e imagenes', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = exchangeThenChat(calls, () =>
      json({ model: 'gpt-4o', choices: [{ message: { content: 'ok' } }] }),
    );
    const brain = new CopilotBrain({
      githubToken: 'gho-oauth',
      model: 'gpt-4o',
      fetchImpl,
      streamEnabled: false,
      maxRetries: 0,
    });
    await brain.chat({
      sessionKey: 'karakord:vision',
      messages: [
        {
          role: 'user',
          content: 'mira',
          parts: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }],
        },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'sigue' },
      ],
    });

    const chat = calls.find((call) => call.url.endsWith('/chat/completions'));
    const headers = headersOf(chat!.init);
    expect(headers['x-initiator']).toBe('agent');
    expect(headers['copilot-vision-request']).toBe('true');
    expect(JSON.stringify(chat!.init.body)).toContain('image_url');
  });

  it('hace streaming SSE con usage', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = exchangeThenChat(calls, () => {
      const chunks = [
        `data: ${JSON.stringify({ model: 'gpt-4o', choices: [{ delta: { content: 'Hola ' } }] })}\n\n`,
        `data: ${JSON.stringify({ model: 'gpt-4o', choices: [{ delta: { content: 'mundo' } }] })}\n\n`,
        `data: ${JSON.stringify({
          model: 'gpt-4o',
          choices: [],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        })}\n\n`,
        'data: [DONE]\n\n',
      ];
      return new Response(chunks.join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const brain = new CopilotBrain({
      githubToken: 'gho-oauth',
      model: 'gpt-4o',
      fetchImpl,
      streamEnabled: true,
      maxRetries: 0,
    });

    const tokens: string[] = [];
    const reply = await brain.stream(request, (token) => tokens.push(token));

    expect(reply.text).toBe('Hola mundo');
    expect(tokens.join('')).toBe('Hola mundo');
    expect(reply.streamed).toBe(true);
    expect(reply.usage).toEqual({ promptTokens: 3, completionTokens: 2, totalTokens: 5 });
    const chat = calls.find((call) => call.url.endsWith('/chat/completions'));
    expect(bodyOf(chat!.init).stream).toBe(true);
  });

  it('no filtra tokens en el error HTTP del chat', async () => {
    const fetchImpl = exchangeThenChat([], () => new Response('denied', { status: 401 }));
    const brain = new CopilotBrain({
      githubToken: 'gho-oauth-secret',
      model: 'gpt-4o',
      fetchImpl,
      maxRetries: 0,
    });

    const error = await rejection(brain.chat(request));
    expect(error.message).toBe('Copilot HTTP 401');
    expect(error.message).not.toContain('gho-oauth-secret');
    expect(error.message).not.toContain('copilot-token');
  });

  it('no filtra tokens si falla el canje del token', async () => {
    const fetchImpl = fakeFetch(() => new Response('not found', { status: 404 }));
    const brain = new CopilotBrain({
      githubToken: 'gho-oauth-secret',
      model: 'gpt-4o',
      fetchImpl,
      maxRetries: 0,
    });

    const error = await rejection(brain.chat(request));
    expect(error.message).toBe('GitHub devolvio HTTP 404 al pedir el token de Copilot');
    expect(error.message).not.toContain('gho-oauth-secret');
  });
});
