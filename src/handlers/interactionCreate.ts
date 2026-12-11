import type { Interaction } from 'discord.js';
import { logger } from '../logger.js';
import { commandMap, isAdminUser, type CommandDeps } from '../commands/index.js';
import { checkAccess } from '../security/access.js';

const cooldowns = new Map<string, number>();
const COOLDOWN_MS = 2_500;

export async function handleInteraction(interaction: Interaction, deps: CommandDeps): Promise<void> {
  if (!interaction.isChatInputCommand()) return;

  const access = checkAccess(deps.settings.get(), {
    isDM: !interaction.guildId,
    guildId: interaction.guildId ?? undefined,
    userId: interaction.user.id,
  });
  if (!access.allowed) {
    logger.debug(
      { command: interaction.commandName, userId: interaction.user.id, reason: access.reason },
      'Comando ignorado por whitelist',
    );
    return;
  }

  const command = commandMap.get(interaction.commandName);
  if (!command) {
    logger.warn({ name: interaction.commandName }, 'Comando desconocido');
    return;
  }

  if (command.guildOnly && !interaction.guildId) {
    await interaction.reply({ content: 'Este comando solo funciona en un servidor.', ephemeral: true });
    return;
  }
  if (command.adminOnly && !isAdminUser(interaction, deps)) {
    await interaction.reply({ content: 'Necesitas permisos de administrador.', ephemeral: true });
    return;
  }

  const key = `${interaction.commandName}:${interaction.user.id}`;
  const now = Date.now();
  const last = cooldowns.get(key) ?? 0;
  if (now - last < COOLDOWN_MS) {
    await interaction.reply({
      content: `Espera ${Math.ceil((COOLDOWN_MS - (now - last)) / 1_000)} s antes de repetir el comando.`,
      ephemeral: true,
    });
    return;
  }
  cooldowns.set(key, now);
  if (cooldowns.size > 1_000) {
    const oldest = cooldowns.keys().next().value;
    if (oldest !== undefined) cooldowns.delete(oldest);
  }

  try {
    await command.execute(interaction, deps);
    deps.metrics.counter('karakord_commands_total', { name: interaction.commandName, status: 'ok' });
  } catch (error) {
    deps.metrics.counter('karakord_commands_total', { name: interaction.commandName, status: 'error' });
    logger.error({ err: error, name: interaction.commandName }, 'Fallo el comando');
    const content = 'Algo salio mal. Mira los logs.';
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ content, ephemeral: true });
      } else {
        await interaction.reply({ content, ephemeral: true });
      }
    } catch {
      // la interaccion ya expiro
    }
  }
}
