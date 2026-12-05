import { config } from '../src/config.js';
import { Db } from '../src/memory/db.js';
import { DashboardAuth, hashPassword } from '../src/dashboard/auth.js';

/**
 * Recuperación de acceso al dashboard desde la consola del VPS.
 * Uso:
 *   NEW_DASHBOARD_PASSWORD='...' npm run reset-password -- --username owner
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const index = args.indexOf('--username');
  const username = (index >= 0 ? args[index + 1] : process.env.DASHBOARD_USER) ?? 'owner';
  const password = process.env.NEW_DASHBOARD_PASSWORD;
  if (!password || password.length < 12) {
    throw new Error('Define NEW_DASHBOARD_PASSWORD con al menos 12 caracteres');
  }
  const db = new Db(config.memoryPath, { backupDir: config.backupDir });
  try {
    const auth = new DashboardAuth(db);
    const existing = db
      .prepare('SELECT id, username FROM dashboard_users WHERE username = ?')
      .get(username.toLowerCase()) as { id: string; username: string } | undefined;
    if (existing) {
      db.prepare('UPDATE dashboard_users SET password_hash = ?, disabled = 0 WHERE id = ?').run(
        hashPassword(password),
        existing.id,
      );
      db.prepare('DELETE FROM dashboard_sessions WHERE user_id = ?').run(existing.id);
      db.prepare(
        'INSERT INTO audit_log(actor, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run('cli', 'dashboard.password.reset', existing.username, '{"via":"reset-password"}', Date.now());
      console.log(`Contraseña actualizada para ${existing.username}; sesiones cerradas.`);
    } else {
      const user = auth.createUser(username, password, 'owner', 'cli');
      console.log(`Owner ${user.username} creado.`);
    }
  } finally {
    db.close();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
