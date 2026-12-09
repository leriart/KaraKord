import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import type { Db } from '../memory/db.js';

/**
 * Secretos en reposo con AES-256-GCM.
 *
 * La clave sale de KARAKORD_SECRET_KEY (passphrase) o de un archivo local
 * generado con permisos 0600. El dashboard nunca devuelve el valor: solo si
 * esta configurado.
 */

export class SecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretError';
  }
}

export interface SecretStoreOptions {
  db: Db;
  key?: string;
  file?: string;
}

export class SecretStore {
  private readonly key: Buffer;
  private readonly db: Db;

  constructor(options: SecretStoreOptions) {
    this.db = options.db;
    this.key = deriveKey(options.key, options.file);
  }

  set(name: string, value: string): void {
    if (!name || value.length === 0) throw new SecretError('Secreto vacio');
    const envelope = encrypt(value, this.key, name);
    this.db
      .prepare(
        `INSERT INTO secrets(key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(name, envelope, Date.now());
  }

  get(name: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM secrets WHERE key = ?').get(name) as
      | { value: string }
      | undefined;
    if (!row) return undefined;
    try {
      return decrypt(row.value, this.key, name);
    } catch {
      throw new SecretError(`No se pudo descifrar el secreto "${name}" (clave distinta o dato corrupto)`);
    }
  }

  has(name: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 AS ok FROM secrets WHERE key = ?').get(name));
  }

  delete(name: string): boolean {
    return this.db.prepare('DELETE FROM secrets WHERE key = ?').run(name).changes > 0;
  }

  configured(): string[] {
    return (
      this.db.prepare('SELECT key FROM secrets ORDER BY key').all() as Array<{ key: string }>
    ).map((row) => row.key);
  }
}

export function deriveKey(passphrase?: string, file?: string): Buffer {
  if (passphrase && passphrase.trim().length > 0) {
    return scryptSync(passphrase, 'karakord-secret-v1', 32);
  }
  const path = file ?? './data/secret.key';
  if (existsSync(path)) {
    const raw = readFileSync(path);
    if (raw.length !== 32) throw new SecretError(`La clave ${path} debe tener 32 bytes`);
    // Si el archivo ya existía con permisos laxos (por ejemplo, copiado desde
    // otro equipo), se corrige a 0600 sin cambiar la clave.
    try {
      if ((statSync(path).mode & 0o077) !== 0) chmodSync(path, 0o600);
    } catch {
      // filesystem sin permisos POSIX
    }
    return raw;
  }
  mkdirSync(dirname(path), { recursive: true });
  const key = randomBytes(32);
  writeFileSync(path, key, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // filesystem sin permisos POSIX
  }
  return key;
}

export function encrypt(plaintext: string, key: Buffer, aad = ''): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(':');
}

export function decrypt(envelope: string, key: Buffer, aad = ''): string {
  const [version, ivRaw, tagRaw, dataRaw] = envelope.split(':');
  if (version !== 'v1' || !ivRaw || !tagRaw || dataRaw === undefined) {
    throw new SecretError('Formato de secreto invalido');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivRaw, 'base64url'));
  if (aad) decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataRaw, 'base64url')), decipher.final()]).toString(
    'utf8',
  );
}
