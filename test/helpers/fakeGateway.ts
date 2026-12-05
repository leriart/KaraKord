import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface GatewayCall {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

export type GatewayHandler = (
  call: GatewayCall,
  response: ServerResponse,
) => Promise<void> | void;

export interface FakeGateway {
  url: string;
  calls: GatewayCall[];
  close(): Promise<void>;
}

/** Gateway HTTP falso con /health y /v1/chat/completions. */
export async function startFakeGateway(handler?: GatewayHandler): Promise<FakeGateway> {
  const calls: GatewayCall[] = [];
  const server: Server = createServer((request, response) => {
    void handleRequest(request, response, calls, handler);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    calls,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  calls: GatewayCall[],
  handler?: GatewayHandler,
): Promise<void> {
  const body = await readBody(request);
  const call: GatewayCall = {
    method: request.method ?? 'GET',
    url: request.url ?? '/',
    headers: request.headers,
    body,
  };
  calls.push(call);
  if (request.url === '/health' || request.url === '/healthz') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  if (request.url === '/v1/chat/completions' || request.url === '/v1/messages') {
    if (handler) {
      await handler(call, response);
      return;
    }
    if (request.url === '/v1/messages') {
      respondJson(response, 404, { error: 'sin handler anthropic' });
      return;
    }
    respondJson(response, 200, {
      model: 'openclaw/karakord',
      choices: [{ message: { role: 'assistant', content: 'Hola desde el gateway falso' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
    return;
  }
  response.writeHead(404, { 'content-type': 'text/plain' });
  response.end('not found');
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text };
  }
}

export function respondJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

export function respondSse(
  response: ServerResponse,
  chunks: string[],
  options: { usage?: boolean; delayMs?: number; broken?: boolean } = {},
): void {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  let index = 0;
  const writeNext = (): void => {
    if (options.broken && index === Math.max(1, Math.floor(chunks.length / 2))) {
      response.destroy();
      return;
    }
    if (index < chunks.length) {
      response.write(
        `data: ${JSON.stringify({
          model: 'openclaw/karakord',
          choices: [{ delta: { content: chunks[index] } }],
        })}\n\n`,
      );
      index += 1;
      if (options.delayMs) setTimeout(writeNext, options.delayMs);
      else writeNext();
      return;
    }
    if (options.usage) {
      response.write(
        `data: ${JSON.stringify({
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: chunks.join('').length, total_tokens: 12 + chunks.join('').length },
        })}\n\n`,
      );
    }
    response.write('data: [DONE]\n\n');
    response.end();
  };
  writeNext();
}

export function respondSseError(response: ServerResponse): void {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write('data: not-json\n\n');
  response.end();
}
