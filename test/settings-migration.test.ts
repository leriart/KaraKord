import { afterEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

describe('migración de ajustes de medios', () => {
  it('activa los GIFs una vez en ajustes antiguos y respeta el cambio posterior', () => {
    env = createTestEnv();
    env.db
      .prepare("INSERT INTO settings(key, value, updated_at) VALUES ('runtime', ?, ?)")
      .run(JSON.stringify({ behavior: { gifsEnabled: false } }), Date.now());
    env.settings.invalidate();
    expect(env.settings.get().behavior.gifsEnabled).toBe(true);
    // Los ajustes antiguos heredan el modo de voz incremental por defecto.
    expect(env.settings.get().voice.streaming).toBe(true);
    expect(env.settings.get().voice.turnQuietMs).toBe(900);
    expect(env.settings.get().voice.dmAnnounce).toBe(true);
    // Tras guardar desde el dashboard, un false explícito ya se respeta.
    env.settings.update({ behavior: { gifsEnabled: false } });
    expect(env.settings.get().behavior.gifsEnabled).toBe(false);
  });

  it('rellena la búsqueda web en ajustes antiguos y respeta el apagado posterior', () => {
    env = createTestEnv({ KARAKORD_SEARCH_URL: 'http://searxng:8080' });
    env.db
      .prepare("INSERT INTO settings(key, value, updated_at) VALUES ('runtime', ?, ?)")
      .run(JSON.stringify({ behavior: { gifsEnabled: false } }), Date.now());
    env.settings.invalidate();
    expect(env.settings.get().search).toMatchObject({
      enabled: true,
      url: 'http://searxng:8080',
    });
    env.settings.update({ search: { enabled: false } });
    expect(env.settings.get().search.enabled).toBe(false);
    expect(env.settings.get().search.url).toBe('http://searxng:8080');
  });
});
