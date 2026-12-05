import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import type { Db } from '../memory/db.js';
import type { MemoryStore } from '../memory/store.js';
import type { SecretStore } from '../security/secrets.js';
import { newId, randomToken } from '../util/ids.js';
import {
  generateTotpSecret,
  otpauthUri,
  verifyTotp,
} from '../security/totp.js';

export type DashboardRole = 'owner' | 'admin' | 'viewer';

export interface DashboardUser {
  id: string;
  username: string;
  role: DashboardRole;
  createdAt: number;
  disabled: boolean;
  totpEnabled: boolean;
}

export interface DashboardSession {
  id: string;
  userId: string;
  csrf: string;
  createdAt: number;
  expiresAt: number;
  lastSeen: number;
  ip?: string;
  user: DashboardUser;
}

export interface SessionSummary {
  id: string;
  createdAt: number;
  lastSeen: number;
  expiresAt: number;
  ip?: string;
}

export class AuthError extends Error {
  readonly status: number;
  readonly totpRequired: boolean;
  constructor(message: string, status = 401, options: { totpRequired?: boolean } = {}) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    this.totpRequired = options.totpRequired ?? false;
  }
}

const SCRYPT_N = 16_384;
const KEY_LEN = 64;

export function hashPassword(password: string): string {
  if (password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres');
  const salt = randomBytes(16).toString('base64url');
  const hash = scryptSync(password, salt, KEY_LEN, { N: SCRYPT_N });
  return `scrypt$${SCRYPT_N}$${salt}$${hash.toString('base64url')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, nRaw, salt, hashRaw] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hashRaw) return false;
  const n = Number(nRaw);
  if (!Number.isFinite(n)) return false;
  try {
    const expected = Buffer.from(hashRaw, 'base64url');
    const actual = scryptSync(password, salt, expected.length, { N: n });
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

interface UserRow {
  id: string;
  username: string;
  password_hash?: string;
  role: string;
  created_at: number;
  disabled: number;
  totp_enabled?: number;
}

export class DashboardAuth {
  constructor(
    private readonly db: Db,
    private readonly memory?: MemoryStore,
    private readonly options: { sessionHours?: number; totpIssuer?: string; secrets?: SecretStore } = {},
  ) {}

  bootstrap(username: string, password: string): DashboardUser | null {
    const count = (this.db.prepare('SELECT COUNT(*) AS count FROM dashboard_users').get() as {
      count: number;
    }).count;
    if (count > 0) return null;
    return this.createUser(username, password, 'owner', 'system');
  }

  createUser(
    username: string,
    password: string,
    role: DashboardRole,
    actor: string,
    ip?: string,
  ): DashboardUser {
    const clean = username.trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(clean)) {
      throw new AuthError('Usuario invalido (3-32 caracteres: letras, numeros, ._-)', 400);
    }
    if (!['owner', 'admin', 'viewer'].includes(role)) throw new AuthError('Rol invalido', 400);
    const user: DashboardUser = {
      id: newId('user'),
      username: clean,
      role,
      createdAt: Date.now(),
      disabled: false,
      totpEnabled: false,
    };
    try {
      this.db
        .prepare(
          'INSERT INTO dashboard_users(id, username, password_hash, role, created_at, disabled) VALUES (?, ?, ?, ?, ?, 0)',
        )
        .run(user.id, user.username, hashPassword(password), user.role, user.createdAt);
    } catch (error) {
      if (String(error).includes('UNIQUE')) throw new AuthError('Ese usuario ya existe', 409);
      throw error;
    }
    this.memory?.audit({ actor, action: 'dashboard.user.create', target: user.username, detail: { role }, ip });
    return user;
  }

  login(
    username: string,
    password: string,
    code: string | undefined,
    ip?: string,
  ): { session: DashboardSession; token: string } {
    const row = this.db
      .prepare('SELECT * FROM dashboard_users WHERE username = ?')
      .get(username.trim().toLowerCase()) as UserRow | undefined;
    if (!row || row.disabled === 1 || !row.password_hash || !verifyPassword(password, row.password_hash)) {
      this.memory?.audit({
        actor: username.slice(0, 64),
        action: 'dashboard.login.failed',
        target: username.slice(0, 64),
        ip,
      });
      throw new AuthError('Usuario o contraseña incorrectos', 401);
    }
    if (row.totp_enabled === 1) {
      const stored = (
        this.db.prepare('SELECT totp_secret FROM dashboard_users WHERE id = ?').get(row.id) as
          | { totp_secret: string | null }
          | undefined
      )?.totp_secret;
      const secret = this.readTotpSecret(row.id, stored);
      if (!secret || !code || !verifyTotp(secret, code)) {
        this.memory?.audit({
          actor: row.username,
          action: 'dashboard.login.2fa_failed',
          target: row.username,
          ip,
        });
        throw new AuthError('Código 2FA requerido o inválido', 401, { totpRequired: true });
      }
    }
    const user = mapUser(row);
    const token = randomToken(32);
    const id = createHash('sha256').update(token).digest('hex');
    const csrf = randomToken(24);
    const now = Date.now();
    const expiresAt = now + (this.options.sessionHours ?? 12) * 3_600_000;
    this.db
      .prepare(
        'INSERT INTO dashboard_sessions(id, user_id, csrf, created_at, expires_at, last_seen, ip) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, user.id, csrf, now, expiresAt, now, ip ?? null);
    this.memory?.audit({ actor: user.username, action: 'dashboard.login', target: user.username, ip });
    return {
      token,
      session: {
        id,
        userId: user.id,
        csrf,
        createdAt: now,
        expiresAt,
        lastSeen: now,
        ip,
        user,
      },
    };
  }

  session(token: string | undefined): DashboardSession | null {
    if (!token) return null;
    const id = createHash('sha256').update(token).digest('hex');
    const row = this.db
      .prepare(
        `SELECT s.*, u.username, u.role, u.created_at AS user_created_at, u.disabled, u.totp_enabled
         FROM dashboard_sessions s JOIN dashboard_users u ON u.id = s.user_id
         WHERE s.id = ?`,
      )
      .get(id) as
      | {
          id: string;
          user_id: string;
          csrf: string;
          created_at: number;
          expires_at: number;
          last_seen: number;
          ip: string | null;
          username: string;
          role: string;
          user_created_at: number;
          disabled: number;
          totp_enabled: number;
        }
      | undefined;
    if (!row) return null;
    if (row.expires_at <= Date.now() || row.disabled === 1) {
      this.db.prepare('DELETE FROM dashboard_sessions WHERE id = ?').run(row.id);
      return null;
    }
    this.db.prepare('UPDATE dashboard_sessions SET last_seen = ? WHERE id = ?').run(Date.now(), row.id);
    return {
      id: row.id,
      userId: row.user_id,
      csrf: row.csrf,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lastSeen: row.last_seen,
      ip: row.ip ?? undefined,
      user: {
        id: row.user_id,
        username: row.username,
        role: normalizeRole(row.role),
        createdAt: row.user_created_at,
        disabled: row.disabled === 1,
        totpEnabled: row.totp_enabled === 1,
      },
    };
  }

  logout(token: string | undefined): void {
    if (!token) return;
    const id = createHash('sha256').update(token).digest('hex');
    this.db.prepare('DELETE FROM dashboard_sessions WHERE id = ?').run(id);
  }

  listUsers(): DashboardUser[] {
    return (
      this.db
        .prepare('SELECT id, username, role, created_at, disabled, totp_enabled FROM dashboard_users ORDER BY created_at')
        .all() as UserRow[]
    ).map(mapUser);
  }

  getUser(userId: string): DashboardUser | null {
    const row = this.db
      .prepare('SELECT id, username, role, created_at, disabled, totp_enabled FROM dashboard_users WHERE id = ?')
      .get(userId) as UserRow | undefined;
    return row ? mapUser(row) : null;
  }

  setDisabled(userId: string, disabled: boolean, actor: string, ip?: string): void {
    const user = this.getUser(userId);
    if (!user) throw new AuthError('Usuario no encontrado', 404);
    if (user.role === 'owner' && disabled) {
      const owners = (
        this.db
          .prepare("SELECT COUNT(*) AS count FROM dashboard_users WHERE role = 'owner' AND disabled = 0")
          .get() as { count: number }
      ).count;
      if (owners <= 1) throw new AuthError('No puedes deshabilitar al ultimo owner', 400);
    }
    this.db.prepare('UPDATE dashboard_users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, userId);
    if (disabled) this.db.prepare('DELETE FROM dashboard_sessions WHERE user_id = ?').run(userId);
    this.memory?.audit({
      actor,
      action: disabled ? 'dashboard.user.disable' : 'dashboard.user.enable',
      target: user.username,
      ip,
    });
  }

  changePassword(userId: string, current: string, next: string): void {
    const row = this.db.prepare('SELECT * FROM dashboard_users WHERE id = ?').get(userId) as
      | UserRow
      | undefined;
    if (!row?.password_hash || !verifyPassword(current, row.password_hash)) {
      throw new AuthError('Contraseña actual incorrecta', 401);
    }
    if (next.length < 12) throw new AuthError('La nueva contraseña debe tener al menos 12 caracteres', 400);
    this.db.prepare('UPDATE dashboard_users SET password_hash = ? WHERE id = ?').run(hashPassword(next), userId);
    this.db.prepare('DELETE FROM dashboard_sessions WHERE user_id = ?').run(userId);
    this.memory?.audit({ actor: row.username, action: 'dashboard.password.change', target: row.username });
  }

  listSessions(userId: string): SessionSummary[] {
    return (
      this.db
        .prepare(
          'SELECT id, created_at, last_seen, expires_at, ip FROM dashboard_sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen DESC',
        )
        .all(userId, Date.now()) as Array<{
        id: string;
        created_at: number;
        last_seen: number;
        expires_at: number;
        ip: string | null;
      }>
    ).map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      lastSeen: row.last_seen,
      expiresAt: row.expires_at,
      ip: row.ip ?? undefined,
    }));
  }

  revokeSession(userId: string, sessionId: string): boolean {
    return (
      this.db
        .prepare('DELETE FROM dashboard_sessions WHERE id = ? AND user_id = ?')
        .run(sessionId, userId).changes > 0
    );
  }

  startTotp(userId: string): { secret: string; uri: string } {
    const user = this.getUser(userId);
    if (!user) throw new AuthError('Usuario no encontrado', 404);
    if (user.totpEnabled) throw new AuthError('2FA ya está activo', 400);
    const secret = generateTotpSecret();
    if (this.options.secrets) {
      this.options.secrets.set(`totp:${userId}`, secret);
      this.db.prepare('UPDATE dashboard_users SET totp_secret = ?, totp_enabled = 0 WHERE id = ?').run('vault', userId);
    } else {
      this.db.prepare('UPDATE dashboard_users SET totp_secret = ?, totp_enabled = 0 WHERE id = ?').run(secret, userId);
    }
    return {
      secret,
      uri: otpauthUri({
        secret,
        account: user.username,
        issuer: this.options.totpIssuer ?? 'KaraKord',
      }),
    };
  }

  enableTotp(userId: string, code: string): void {
    const row = this.db.prepare('SELECT totp_secret FROM dashboard_users WHERE id = ?').get(userId) as
      | { totp_secret: string | null }
      | undefined;
    const secret = this.readTotpSecret(userId, row?.totp_secret);
    if (!secret) throw new AuthError('Primero inicia la configuración de 2FA', 400);
    if (!verifyTotp(secret, code)) throw new AuthError('Código 2FA inválido', 400);
    this.db.prepare('UPDATE dashboard_users SET totp_enabled = 1 WHERE id = ?').run(userId);
    this.memory?.audit({ actor: userId, action: 'dashboard.2fa.enable', target: userId });
  }

  disableTotp(userId: string, password: string): void {
    const row = this.db.prepare('SELECT * FROM dashboard_users WHERE id = ?').get(userId) as
      | UserRow
      | undefined;
    if (!row?.password_hash || !verifyPassword(password, row.password_hash)) {
      throw new AuthError('Contraseña incorrecta', 401);
    }
    this.db.prepare('UPDATE dashboard_users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(userId);
    this.options.secrets?.delete(`totp:${userId}`);
    this.memory?.audit({ actor: row.username, action: 'dashboard.2fa.disable', target: row.username });
  }

  private readTotpSecret(userId: string, stored: string | null | undefined): string | null {
    if (!stored) return null;
    if (stored === 'vault') return this.options.secrets?.get(`totp:${userId}`) ?? null;
    return stored;
  }

  cleanup(): void {
    this.db.prepare('DELETE FROM dashboard_sessions WHERE expires_at < ?').run(Date.now());
  }
}

function mapUser(row: UserRow): DashboardUser {
  return {
    id: row.id,
    username: row.username,
    role: normalizeRole(row.role),
    createdAt: row.created_at,
    disabled: row.disabled === 1,
    totpEnabled: row.totp_enabled === 1,
  };
}

function normalizeRole(value: string): DashboardRole {
  return value === 'owner' || value === 'admin' ? value : 'viewer';
}
