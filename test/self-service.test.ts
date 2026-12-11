import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

/**
 * El borrado por ámbito se invoca desde el dashboard (`DELETE
 * /api/memory/users/:id`). Aquí se comprueba que las llamadas de voz entran en
 * ese olvido por participación real y sin tocar otros servidores.
 */
describe('borrado por ámbito de llamadas de voz', () => {
  function seedCalls(): void {
    env.memory.upsertVoiceCall({
      id: 'g1-u1',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 1_000,
      participants: [{ id: 'u1', name: 'Alex' }, { id: 'u2', name: 'Bea' }],
      summary: 'Hablamos de anime',
      topics: ['anime'],
    });
    env.memory.upsertVoiceCall({
      id: 'g1-u2',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 2_000,
      participants: [{ id: 'u2', name: 'Bea' }],
      summary: 'Hablamos de Alex',
      topics: ['charla'],
    });
    env.memory.upsertVoiceCall({
      id: 'g2-u1',
      guildId: 'g2',
      channelId: 'vc2',
      startedAt: 3_000,
      participants: [{ id: 'u1', name: 'Alex' }],
      summary: 'Otra llamada',
      topics: [],
    });
  }

  it('el olvido de servidor borra solo las llamadas de ese guild donde participó', () => {
    env = createTestEnv();
    seedCalls();

    const result = env.memory.deleteUserData('u1', { guildId: 'g1' });
    expect(result.voiceCalls).toBe(1);
    expect(env.memory.getVoiceCall('g1-u1')).toBeNull();
    expect(env.memory.getVoiceCall('g1-u2')).not.toBeNull();
    expect(env.memory.getVoiceCall('g2-u1')).not.toBeNull();
  });

  it('no borra llamadas ajenas aunque el resumen mencione su nombre', () => {
    env = createTestEnv();
    env.memory.ensureUser('u1', 'Alex');
    seedCalls();

    const result = env.memory.deleteUserData('u1', { guildId: 'g1' });
    expect(result.voiceCalls).toBe(1);
    // `g1-u2` menciona "Alex" en el resumen, pero u1 no estuvo en la llamada.
    expect(env.memory.getVoiceCall('g1-u2')?.summary).toBe('Hablamos de Alex');
  });

  it('el olvido global borra todas las llamadas donde participó', () => {
    env = createTestEnv();
    seedCalls();

    const result = env.memory.deleteUserData('u1');
    expect(result.voiceCalls).toBe(2);
    expect(env.memory.getVoiceCall('g1-u1')).toBeNull();
    expect(env.memory.getVoiceCall('g2-u1')).toBeNull();
    expect(env.memory.getVoiceCall('g1-u2')).not.toBeNull();
  });
});
