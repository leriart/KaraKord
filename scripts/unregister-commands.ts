import 'dotenv/config';
import { REST, Routes } from 'discord.js';
import { config } from '../src/config.js';
import { Db } from '../src/memory/db.js';
import { SecretStore } from '../src/security/secrets.js';
import { SettingsService } from '../src/settings/service.js';

/**
 * Elimina los slash commands registrados en Discord.
 *
 * KaraKord ya no usa comandos de aplicación. Este script existe solo para
 * limpiar los que hayan quedado registrados por versiones anteriores.
 */
async function main(): Promise<void> {
  const db = new Db(config.memoryPath, { backupDir: config.backupDir });
  try {
    const secrets = new SecretStore({ db, key: config.secrets.key, file: config.secrets.file });
    const settings = new SettingsService(db, config);
    let token: string | undefined;
    try {
      token = secrets.get('discord.token') ?? config.discord.token;
    } catch {
      token = config.discord.token;
    }
    const clientId = settings.get().connections.discord.clientId || config.discord.clientId;
    if (!clientId) throw new Error('Falta DISCORD_CLIENT_ID en .env o en Conexiones del dashboard');
    if (!token) throw new Error('Falta el token de Discord en .env o en Conexiones del dashboard');

    const rest = new REST({ version: '10' }).setToken(token);
    await rest.put(Routes.applicationCommands(clientId), { body: [] });
    console.log('Slash commands globales eliminados');

    // KaraKord no usa comandos: limpia también los que hayan quedado
    // registrados en cualquier guild de la whitelist, no solo en la principal.
    const guildIds = new Set<string>();
    const configuredGuild = settings.get().connections.discord.guildId || config.discord.guildId;
    if (configuredGuild) guildIds.add(configuredGuild);
    for (const id of settings.get().access.guildWhitelist) {
      if (id) guildIds.add(id);
    }
    for (const guildId of guildIds) {
      try {
        await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: [] });
        console.log(`Slash commands del guild ${guildId} eliminados`);
      } catch (error) {
        console.warn(
          `No se pudieron limpiar los comandos del guild ${guildId}:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
