import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  fetchPublicResource,
  type SafeConnect,
  type SafeConnectTarget,
} from '../src/actions/links.js';

const PUBLIC_IP = '93.184.216.34';
const OTHER_PUBLIC_IP = '1.1.1.1';
const PRIVATE_IP = '10.0.0.9';

/**
 * Las pruebas inyectan `connect`: la validacion decide la IP publica (lookup
 * falso) y el conector reescribe la peticion al servidor local para poder
 * observar con que direccion se habria conectado. Es la opcion mas simple sin
 * abrir un bypass de loopback en produccion.
 */
function localConnect(port: number, calls: SafeConnectTarget[]): SafeConnect {
  return async (target) => {
    calls.push(target);
    const local = new URL(
      target.url.pathname + target.url.search,
      `http://127.0.0.1:${port}`,
    );
    return fetch(local, { signal: target.signal, redirect: 'manual' });
  };
}

function fakeLookup(addresses: readonly string[]) {
  let index = 0;
  return vi.fn(async (_hostname: string) => {
    const address = addresses[Math.min(index, addresses.length - 1)] ?? PRIVATE_IP;
    index += 1;
    return [{ address, family: 4 as const }];
  });
}

describe('fetchPublicResource: fijado de IP (anti DNS rebinding)', () => {
  let server: Server;
  let port = 0;

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === '/salto') {
        response.writeHead(302, { location: '/final' });
        response.end();
        return;
      }
      if (request.url === '/final') {
        response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('destino');
        return;
      }
      if (request.url === '/grande') {
        response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('x'.repeat(200));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('hola');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it('conecta a la IP validada aunque un segundo lookup devuelva una privada', async () => {
    const calls: SafeConnectTarget[] = [];
    // Primer lookup publico (validacion); cualquier resolucion posterior
    // devolveria una IP privada.
    const lookup = fakeLookup([PUBLIC_IP, PRIVATE_IP]);

    const result = await fetchPublicResource('https://ejemplo.test/recurso', {
      lookup,
      connect: localConnect(port, calls),
      protocols: ['https:'],
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.address).toBe(PUBLIC_IP);
    expect(calls[0]?.family).toBe(4);
    expect(calls[0]?.url.toString()).toBe('https://ejemplo.test/recurso');
  });

  it('no conecta si el lookup devuelve una IP privada', async () => {
    const calls: SafeConnectTarget[] = [];
    const result = await fetchPublicResource('https://interno.test/recurso', {
      lookup: fakeLookup([PRIVATE_IP]),
      connect: localConnect(port, calls),
      protocols: ['https:'],
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('no permitida');
    expect(calls).toHaveLength(0);
  });

  it('revalida cada redireccion y fija de nuevo su IP', async () => {
    const calls: SafeConnectTarget[] = [];
    const lookup = fakeLookup([PUBLIC_IP, OTHER_PUBLIC_IP]);

    const result = await fetchPublicResource('https://objetivo.test/salto', {
      lookup,
      connect: localConnect(port, calls),
      protocols: ['https:'],
    });

    expect(result.ok).toBe(true);
    expect(result.redirected).toBe(true);
    expect(result.url).toBe('https://objetivo.test/final');
    expect(new TextDecoder().decode(result.body)).toBe('destino');
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(calls.map((call) => call.address)).toEqual([PUBLIC_IP, OTHER_PUBLIC_IP]);
    expect(calls.map((call) => call.url.pathname)).toEqual(['/salto', '/final']);
  });

  it('corta una redireccion hacia una IP privada sin conectarse a ella', async () => {
    const calls: SafeConnectTarget[] = [];
    const lookup = vi.fn(async (hostname: string) =>
      hostname === 'interno.test'
        ? [{ address: PRIVATE_IP, family: 4 }]
        : [{ address: PUBLIC_IP, family: 4 }],
    );
    const serverWithRedirect = createServer((_request, response) => {
      response.writeHead(302, { location: 'https://interno.test/secreto' });
      response.end();
    });
    await new Promise<void>((resolve) =>
      serverWithRedirect.listen(0, '127.0.0.1', resolve),
    );
    const localPort = (serverWithRedirect.address() as AddressInfo).port;

    try {
      const result = await fetchPublicResource('https://publico.test/inicio', {
        lookup,
        connect: localConnect(localPort, calls),
        protocols: ['https:'],
      });

      expect(result.ok).toBe(false);
      expect(result.error).toContain('no permitida');
      expect(calls).toHaveLength(1);
      expect(calls[0]?.address).toBe(PUBLIC_IP);
    } finally {
      await new Promise<void>((resolve, reject) => {
        serverWithRedirect.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it('respeta maxBytes sobre la conexion fijada', async () => {
    const calls: SafeConnectTarget[] = [];
    const result = await fetchPublicResource('https://limite.test/grande', {
      lookup: fakeLookup([PUBLIC_IP]),
      connect: localConnect(port, calls),
      protocols: ['https:'],
      maxBytes: 20,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('demasiado grande');
    expect(calls).toHaveLength(1);
  });

  it('aplica timeout aunque el conector ignore la senal', async () => {
    const calls: SafeConnectTarget[] = [];
    const started = Date.now();
    const result = await fetchPublicResource('https://lento.test/lento', {
      lookup: fakeLookup([PUBLIC_IP]),
      connect: async (target) => {
        calls.push(target);
        return new Promise<Response>(() => undefined);
      },
      protocols: ['https:'],
      timeoutMs: 25,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.address).toBe(PUBLIC_IP);
  });
});
