import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AppConfig } from '../../src/config.js';
import { Db } from '../../src/memory/db.js';
import { EmbeddingService } from '../../src/memory/embeddings.js';
import { MemoryStore } from '../../src/memory/store.js';
import { SocialMemory } from '../../src/memory/social.js';
import { SettingsService } from '../../src/settings/service.js';

export interface TestEnv {
  dir: string;
  config: AppConfig;
  db: Db;
  memory: MemoryStore;
  social: SocialMemory;
  settings: SettingsService;
  cleanup(): void;
}

export function createTestEnv(overrides: Record<string, string> = {}): TestEnv {
  const dir = mkdtempSync(join(tmpdir(), 'karakord-test-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    DISCORD_TOKEN: 'test-discord-token',
    DISCORD_CLIENT_ID: '123456789012345678',
    KARAKORD_GATEWAY_TOKEN: 'test-gateway-token',
    DASHBOARD_PASSWORD: 'test-password-123',
    KARAKORD_MEMORY_PATH: join(dir, 'karakord.db'),
    KARAKORD_BACKUP_DIR: join(dir, 'backups'),
    KARAKORD_TTS_CACHE_DIR: join(dir, 'tts-cache'),
    KARAKORD_TIMEZONE: 'UTC',
    KARAKORD_DM_POLICY: 'all',
    LOG_LEVEL: 'error',
    LOG_PRETTY: 'false',
    ...overrides,
  });
  const db = new Db(config.memoryPath, { backupDir: config.backupDir });
  const memory = new MemoryStore(
    db,
    new EmbeddingService({ model: 'local-test', dim: 128 }),
    { timezone: config.karakord.timezone },
  );
  const social = new SocialMemory(db, { timezone: config.karakord.timezone });
  const settings = new SettingsService(db, config, memory);
  return {
    dir,
    config,
    db,
    memory,
    social,
    settings,
    cleanup() {
      try {
        db.close();
      } catch {
        // ya cerrada
      }
      // Sin esto cada prueba deja una base en /tmp y el disco se llena.
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
