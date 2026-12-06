import { describe, expect, it } from 'vitest';
import { assertRuntimeConfig, ConfigError, envSchema, loadConfig } from '../src/config.js';

describe('config', () => {
  it('carga defaults sin credenciales para tests', () => {
    const config = loadConfig({});
    expect(config.karakord.gatewayUrl).toBe('http://127.0.0.1:18789');
    expect(config.karakord.gatewayToken).toBeUndefined();
    expect(config.karakord.agentId).toBe('default');
    expect(config.identity.name).toBe('KaraKord');
    expect(config.access.dmPolicy).toBe('whitelist');
    expect(config.access.guildPolicy).toBe('all');
    expect(config.ai.provider).toBe('openclaw');
    expect(config.dashboard.host).toBe('127.0.0.1');
    expect(config.dashboard.port).toBe(8787);
    expect(config.access.ownerIds.size).toBe(0);
    expect(config.voice.streaming).toBe(true);
    expect(config.voice.turnQuietMs).toBe(900);
    expect(config.voice.dmAnnounce).toBe(true);
    expect(config.stt.streamingProvider).toBe('none');
    expect(config.stt.voskUrl).toBe('127.0.0.1:2700');
    expect(config.stt.streamingUrl).toBe('127.0.0.1:2700');
  });

  it('parsea listas, booleanos y numeros', () => {
    const config = loadConfig({
      KARAKORD_SOCIAL_CHANNELS: '1, 2,3',
      KARAKORD_IGNORED_CHANNELS: '9',
      KARAKORD_OWNER_IDS: '10,11',
      KARAKORD_STREAM_REPLIES: 'false',
      KARAKORD_DAILY_BUDGET_CENTS: '42.5',
      KARAKORD_GATEWAY_URL: 'http://127.0.0.1:18789/',
      KARAKORD_TENOR_API_KEY: 'tenor-test',
    });
    expect([...config.karakord.socialChannels]).toEqual(['1', '2', '3']);
    expect([...config.karakord.ignoredChannels]).toEqual(['9']);
    expect([...config.access.ownerIds]).toEqual(['10', '11']);
    expect(config.karakord.streamReplies).toBe(false);
    expect(config.karakord.dailyBudgetCents).toBe(42.5);
    expect(config.karakord.gatewayUrl).toBe('http://127.0.0.1:18789');
    expect(config.karakord.tenorApiKey).toBe('tenor-test');
    expect(loadConfig({ KARAKORD_VOICE_STREAMING: 'false' }).voice.streaming).toBe(false);
    expect(loadConfig({ KARAKORD_VOICE_TURN_QUIET_MS: '1200' }).voice.turnQuietMs).toBe(1200);
    expect(loadConfig({ KARAKORD_VOICE_DM_ANNOUNCE: 'false' }).voice.dmAnnounce).toBe(false);
    expect(
      loadConfig({ KARAKORD_STT_STREAMING_PROVIDER: 'vosk' }).stt.streamingProvider,
    ).toBe('vosk');
    expect(
      loadConfig({ KARAKORD_STT_STREAMING_PROVIDER: 'sherpa' }).stt.streamingProvider,
    ).toBe('sherpa');
  });

  it('rechaza parámetros fuera de rango', () => {
    expect(() => loadConfig({ AI_TEMPERATURE: '3' })).toThrow();
    expect(envSchema.safeParse({ KARAKORD_DAILY_BUDGET_CENTS: '-1' }).success).toBe(false);
  });

  it('permite arrancar el dashboard sin token de Discord', () => {
    const config = loadConfig({
      DASHBOARD_PASSWORD: 'una-clave-larga',
      DASHBOARD_ENABLED: 'true',
    });
    expect(() => assertRuntimeConfig(config, { allowMissingDiscord: true })).not.toThrow();
    expect(() => assertRuntimeConfig(config)).toThrow('DISCORD_TOKEN');
  });

  it('usa la whitelist de guilds si se configura', () => {
    const config = loadConfig({ KARAKORD_GUILD_WHITELIST: 'g1,g2', DISCORD_GUILD_ID: 'g3' });
    expect(config.access.guildPolicy).toBe('whitelist');
    expect([...config.access.guildWhitelist]).toEqual(['g1', 'g2', 'g3']);
  });

  it('exige tokens y contraseña para arrancar de verdad', () => {
    const base = loadConfig({});
    expect(() => assertRuntimeConfig(base)).toThrow(ConfigError);
    expect(() => assertRuntimeConfig(loadConfig({ DISCORD_TOKEN: 'x', KARAKORD_GATEWAY_TOKEN: 'y' }))).toThrow(
      'DASHBOARD_PASSWORD',
    );
    const ok = loadConfig({
      DISCORD_TOKEN: 'x',
      KARAKORD_GATEWAY_TOKEN: 'y',
      DASHBOARD_PASSWORD: 'una-clave-larga',
      DASHBOARD_ENABLED: 'false',
    });
    expect(() => assertRuntimeConfig(ok)).not.toThrow();
  });

  it('activa la búsqueda web solo cuando hay URL y respeta el apagado explícito', () => {
    const off = loadConfig({});
    expect(off.search.enabled).toBe(false);
    expect(off.search.url).toBe('');

    const automatic = loadConfig({ KARAKORD_SEARCH_URL: 'http://127.0.0.1:8888' });
    expect(automatic.search.enabled).toBe(true);
    expect(automatic.search.url).toBe('http://127.0.0.1:8888');

    const explicitOff = loadConfig({
      KARAKORD_SEARCH_URL: 'http://127.0.0.1:8888',
      KARAKORD_SEARCH_ENABLED: 'false',
    });
    expect(explicitOff.search.enabled).toBe(false);

    const emptyOverride = loadConfig({
      KARAKORD_SEARCH_URL: 'http://127.0.0.1:8888',
      KARAKORD_SEARCH_ENABLED: '',
    });
    expect(emptyOverride.search.enabled).toBe(true);

    expect(() => loadConfig({ KARAKORD_SEARCH_URL: 'searxng:8080' })).toThrow(
      'KARAKORD_SEARCH_URL',
    );
  });

  it('exige proveedores de voz si la voz esta activa', () => {
    const config = loadConfig({
      DISCORD_TOKEN: 'x',
      KARAKORD_GATEWAY_TOKEN: 'y',
      DASHBOARD_PASSWORD: 'una-clave-larga',
      KARAKORD_VOICE_ENABLED: 'true',
    });
    expect(() => assertRuntimeConfig(config)).toThrow('TTS');
    expect(() => assertRuntimeConfig(config)).toThrow('STT');
  });
});
