import { describe, expect, it } from 'vitest';
import { DashboardAuth, hashPassword, verifyPassword } from '../src/dashboard/auth.js';
import { createTestEnv } from './helpers/env.js';

describe('contraseñas', () => {
  it('hashea y verifica con scrypt', () => {
    const hash = hashPassword('una-clave-larga');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(verifyPassword('una-clave-larga', hash)).toBe(true);
    expect(verifyPassword('otra', hash)).toBe(false);
  });

  it('rechaza contraseñas cortas', () => {
    expect(() => hashPassword('corta')).toThrow('8');
  });

  it('rechaza hashes corruptos', () => {
    expect(verifyPassword('x', 'basura')).toBe(false);
  });
});

describe('DashboardAuth', () => {
  it('hashea el token de sesion en la base y permite logout', () => {
    const env = createTestEnv();
    try {
      const auth = new DashboardAuth(env.db, env.memory, { sessionHours: 1 });
      const owner = auth.bootstrap('owner', 'test-password-123');
      expect(owner?.role).toBe('owner');
      const { token, session } = auth.login('owner', 'test-password-123', undefined, '127.0.0.1');
      const row = env.db
        .prepare('SELECT id FROM dashboard_sessions WHERE user_id = ?')
        .get(owner?.id) as { id: string };
      expect(row.id).not.toBe(token);
      expect(row.id).toHaveLength(64);
      expect(auth.session(token)?.user.username).toBe('owner');
      expect(auth.session('token-falso')).toBeNull();
      auth.logout(token);
      expect(auth.session(token)).toBeNull();
      expect(session.csrf.length).toBeGreaterThan(20);
    } finally {
      env.cleanup();
    }
  });

  it('no permite deshabilitar al ultimo owner', () => {
    const env = createTestEnv();
    try {
      const auth = new DashboardAuth(env.db, env.memory);
      const owner = auth.bootstrap('owner', 'test-password-123');
      expect(() => auth.setDisabled(owner!.id, true, 'owner')).toThrow('ultimo owner');
    } finally {
      env.cleanup();
    }
  });

  it('crea usuarios con roles y rechaza duplicados', () => {
    const env = createTestEnv();
    try {
      const auth = new DashboardAuth(env.db, env.memory);
      auth.bootstrap('owner', 'test-password-123');
      const viewer = auth.createUser('Viewer', 'viewer-password', 'viewer', 'owner');
      expect(viewer.username).toBe('viewer');
      expect(viewer.role).toBe('viewer');
      expect(() => auth.createUser('viewer', 'otra-password', 'viewer', 'owner')).toThrow('existe');
      expect(() => auth.createUser('x', 'otra-password', 'viewer', 'owner')).toThrow('invalido');
    } finally {
      env.cleanup();
    }
  });
});
