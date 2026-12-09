import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecretStore, decrypt, encrypt } from '../src/security/secrets.js';
import { base32Decode, base32Encode, generateTotpSecret, hotp, totp, verifyTotp } from '../src/security/totp.js';
import { checkAccess, isAdmin, isDmAllowed, isGuildAllowed } from '../src/security/access.js';
import { HumanStateService } from '../src/human/state.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

describe('SecretStore', () => {
  it('cifra, descifra y no guarda el valor en claro', () => {
    env = createTestEnv();
    const store = new SecretStore({ db: env.db, file: join(env.dir, 'secret.key') });
    store.set('ai.apiKey', 'sk-super-secreto');
    expect(store.get('ai.apiKey')).toBe('sk-super-secreto');
    expect(store.has('ai.apiKey')).toBe(true);
    expect(store.configured()).toContain('ai.apiKey');
    const row = env.db.prepare('SELECT value FROM secrets WHERE key = ?').get('ai.apiKey') as {
      value: string;
    };
    expect(row.value).not.toContain('sk-super-secreto');
    expect(row.value.startsWith('v1:')).toBe(true);
    expect(readFileSync(join(env.dir, 'secret.key')).length).toBe(32);
    store.delete('ai.apiKey');
    expect(store.has('ai.apiKey')).toBe(false);
  });

  it('falla al descifrar con otra clave o dato manipulado', () => {
    const key = Buffer.alloc(32, 7);
    const envelope = encrypt('hola', key, 'x');
    expect(decrypt(envelope, key, 'x')).toBe('hola');
    expect(() => decrypt(envelope, Buffer.alloc(32, 8), 'x')).toThrow();
    expect(() => decrypt(envelope.replace(/v1:/, 'v2:'), key, 'x')).toThrow();
  });

  it('acepta una passphrase como clave', () => {
    env = createTestEnv();
    const store = new SecretStore({ db: env.db, key: 'mi-passphrase-larga' });
    store.set('discord.token', 'token-de-prueba');
    expect(store.get('discord.token')).toBe('token-de-prueba');
  });
});

describe('TOTP', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));

  it('cumple vectores RFC 6238', () => {
    expect(hotp(secret, Math.floor(59 / 30))).toBe('287082');
    expect(totp(secret, 59_000)).toBe('287082');
    expect(totp(secret, 1_111_111_109_000)).toBe('081804');
    expect(totp(secret, 1_234_567_890_000)).toBe('005924');
  });

  it('verifica con ventana y rechaza codigos erroneos', () => {
    const now = 1_234_567_890_000;
    const code = totp(secret, now);
    expect(verifyTotp(secret, code, now)).toBe(true);
    expect(verifyTotp(secret, '000000', now)).toBe(false);
    expect(verifyTotp(secret, 'abc', now)).toBe(false);
  });

  it('genera secretos base32 y decodifica', () => {
    const generated = generateTotpSecret();
    expect(generated).toMatch(/^[A-Z2-7]+$/);
    expect(base32Decode(generated).length).toBe(20);
  });
});

describe('whitelists y acceso', () => {
  it('aplica politicas de guild y DM', () => {
    env = createTestEnv();
    env.settings.update({
      access: {
        guildPolicy: 'whitelist',
        guildWhitelist: ['g1'],
        dmPolicy: 'whitelist',
        dmWhitelist: ['u1'],
        adminUsers: ['admin1'],
        ownerUsers: ['owner1'],
      },
    });
    const settings = env.settings.get();
    expect(checkAccess(settings, { isDM: false, guildId: 'g1', userId: 'u1' }).allowed).toBe(true);
    expect(checkAccess(settings, { isDM: false, guildId: 'g2', userId: 'u1' }).allowed).toBe(false);
    expect(checkAccess(settings, { isDM: true, userId: 'u1' }).allowed).toBe(true);
    expect(checkAccess(settings, { isDM: true, userId: 'u2' }).allowed).toBe(false);
    expect(isAdmin(settings.access, 'admin1')).toBe(true);
    expect(isAdmin(settings.access, 'owner1')).toBe(true);
    expect(isAdmin(settings.access, 'u1')).toBe(false);
    expect(isDmAllowed(settings.access, 'owner1')).toBe(true);
    expect(isGuildAllowed(settings.access, 'g2')).toBe(false);
  });

  it('permite desactivar DMs salvo admins', () => {
    env = createTestEnv();
    env.settings.update({
      access: { dmPolicy: 'off', dmWhitelist: [], adminUsers: ['a'], ownerUsers: ['o'] },
    });
    const access = env.settings.get().access;
    expect(isDmAllowed(access, 'a')).toBe(true);
    expect(isDmAllowed(access, 'o')).toBe(true);
    expect(isDmAllowed(access, 'x')).toBe(false);
  });
});

describe('identidad configurable', () => {
  it('no filtra API keys en audit_log', () => {
    env = createTestEnv();
    env.settings.update({
      connections: {
        ai: { apiKey: 'sk-no-debe-aparecer', token: 'tampoco' },
      },
    });
    const audit = env.memory.listAudit(1)[0];
    expect(JSON.stringify(audit)).not.toContain('sk-no-debe-aparecer');
    expect(JSON.stringify(audit)).not.toContain('tampoco');
  });
});

describe('borrado de perfil social', () => {
  it('deleteProfile limpia eventos, iniciativa, aprobaciones DM y estado humano', () => {
    env = createTestEnv();
    const social = env.social;
    const count = (sql: string, ...params: unknown[]): number =>
      (env.db.prepare(sql).get(...params) as { count: number }).count;

    social.upsertProfile({ userId: 'u1', guildId: 'g1', notes: 'privado' });
    social.recordEvent('evento-actor', { guildId: 'g1', actorId: 'u1' });
    social.recordEvent('evento-target', { guildId: 'g1', targetId: 'u1' });
    social.recordEvent('evento-otro', { guildId: 'g1', actorId: 'u2' });
    social.logInitiative({ kind: 'follow_up', userId: 'u1', guildId: 'g1' });
    env.memory.createDmApproval({
      targetUserId: 'u1',
      sourceGuildId: 'g1',
      content: 'hola',
    });
    const human = new HumanStateService(env.db);
    human.rememberMoment({ userId: 'u1', guildId: 'g1', text: 'un momento' });
    human.noteThought({ userId: 'u1', guildId: 'g1', text: 'una idea' });
    human.setFocus('c1', 'g1', {
      topic: 'charla',
      participants: [{ userId: 'u1' }, { userId: 'u2' }],
    });

    expect(social.deleteProfile('u1')).toBe(true);
    expect(
      count('SELECT COUNT(*) AS count FROM social_events WHERE actor_id = ? OR target_id = ?', 'u1', 'u1'),
    ).toBe(0);
    expect(count('SELECT COUNT(*) AS count FROM social_events')).toBe(1);
    expect(
      count('SELECT COUNT(*) AS count FROM initiative_log WHERE user_id = ?', 'u1'),
    ).toBe(0);
    expect(
      count('SELECT COUNT(*) AS count FROM dm_approvals WHERE target_user_id = ?', 'u1'),
    ).toBe(0);
    expect(
      count('SELECT COUNT(*) AS count FROM human_memories WHERE user_id = ?', 'u1'),
    ).toBe(0);
    expect(
      count('SELECT COUNT(*) AS count FROM human_thoughts WHERE user_id = ?', 'u1'),
    ).toBe(0);
    expect(human.getFocus('c1')?.participants.map((entry) => entry.userId)).toEqual(['u2']);
  });

  it('deleteProfile con guildId solo borra ese servidor', () => {
    env = createTestEnv();
    const social = env.social;
    const count = (sql: string, ...params: unknown[]): number =>
      (env.db.prepare(sql).get(...params) as { count: number }).count;

    social.upsertProfile({ userId: 'u1', guildId: 'g1' });
    social.upsertProfile({ userId: 'u1', guildId: 'g2' });
    social.recordEvent('evento-g1', { guildId: 'g1', actorId: 'u1' });
    social.recordEvent('evento-g2', { guildId: 'g2', actorId: 'u1' });

    expect(social.deleteProfile('u1', 'g1')).toBe(true);
    expect(social.getProfile('u1', 'g1')).toBeNull();
    expect(social.getProfile('u1', 'g2')).not.toBeNull();
    expect(
      count("SELECT COUNT(*) AS count FROM social_events WHERE guild_id = 'g1'"),
    ).toBe(0);
    expect(
      count("SELECT COUNT(*) AS count FROM social_events WHERE guild_id = 'g2'"),
    ).toBe(1);
  });
});
