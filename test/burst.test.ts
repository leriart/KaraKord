import { describe, expect, it } from 'vitest';
import { BurstCoordinator } from '../src/handlers/burst.js';
import { createFakeMessage } from './helpers/fakeDiscord.js';

const options = { quietMs: 25, maxWaitMs: 90, typingGraceMs: 15 };

describe('BurstCoordinator', () => {
  it('agrupa mensajes seguidos del mismo autor en un solo turno', async () => {
    const burst = new BurstCoordinator(undefined, options);
    const first = createFakeMessage({ id: 'b-1', authorId: 'u-1', content: 'hola' });
    const second = createFakeMessage({ id: 'b-2', authorId: 'u-1', content: 'sigoo' });
    const third = createFakeMessage({ id: 'b-3', authorId: 'u-1', content: 'y ahora si' });
    const batchPromise = burst.join(first.message);
    expect(await burst.join(second.message)).toBeNull();
    expect(await burst.join(third.message)).toBeNull();
    const batch = await batchPromise;
    expect(batch?.map((message) => message.id)).toEqual(['b-1', 'b-2', 'b-3']);
  });

  it('separa autores distintos', async () => {
    const burst = new BurstCoordinator(undefined, options);
    const one = createFakeMessage({ id: 'b-4', authorId: 'u-1', content: 'hola' });
    const two = createFakeMessage({ id: 'b-5', authorId: 'u-2', content: 'hola' });
    const first = burst.join(one.message);
    const second = burst.join(two.message);
    expect((await first)?.map((message) => message.id)).toEqual(['b-4']);
    expect((await second)?.map((message) => message.id)).toEqual(['b-5']);
  });

  it('cancela la generacion activa si llega otro mensaje', async () => {
    const burst = new BurstCoordinator(undefined, options);
    const controller = new AbortController();
    burst.activate('channel-1:u-1', controller);
    const message = createFakeMessage({ id: 'b-7', authorId: 'u-1', content: 'sigo hablando' });
    const batch = burst.join(message.message);
    expect(controller.signal.aborted).toBe(true);
    await batch;
  });

  it('expone si hay un grupo pendiente', async () => {
    const burst = new BurstCoordinator(undefined, options);
    expect(burst.hasPending()).toBe(false);
    const message = createFakeMessage({ id: 'b-9', authorId: 'u-1', content: 'hola' });
    const batch = burst.join(message.message);
    expect(burst.hasPending()).toBe(true);
    await batch;
    expect(burst.hasPending()).toBe(false);
  });

  it('detecta mensajes nuevos de cualquier autor en el canal', async () => {
    const burst = new BurstCoordinator(undefined, options);
    const before = Date.now() - 5;
    const one = createFakeMessage({ id: 'b-8', authorId: 'u-1', content: 'hola' });
    await burst.join(one.message);
    expect(burst.hasNewerInChannel('channel-1', before)).toBe(true);
    expect(burst.hasNewerInChannel('channel-1', before, 'u-1')).toBe(false);
  });

  it('detecta mensajes nuevos despues del instante dado', async () => {
    const burst = new BurstCoordinator(undefined, options);
    const key = 'channel-1:u-1';
    const before = Date.now() - 5;
    const message = createFakeMessage({ id: 'b-6', authorId: 'u-1', content: 'hola' });
    const batch = burst.join(message.message);
    await batch;
    expect(burst.hasNewerSince(key, before)).toBe(true);
    expect(burst.hasNewerSince(key, Date.now())).toBe(false);
  });
});
