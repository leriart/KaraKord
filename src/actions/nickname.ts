import type { Client } from 'discord.js';

export interface NicknameResult {
  guildId: string;
  ok: boolean;
  error?: string;
}

/** Aplica el apodo del bot en los guilds indicados (requiere Change Nickname). */
export async function applyNickname(
  client: Client,
  guildIds: string[],
  nickname: string,
): Promise<NicknameResult[]> {
  const results: NicknameResult[] = [];
  for (const guildId of guildIds) {
    try {
      const guild = client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId));
      const me = guild.members.me ?? (await guild.members.fetchMe());
      await me.setNickname(nickname || null, 'Apodo configurado desde el panel');
      results.push({ guildId, ok: true });
    } catch (error) {
      results.push({
        guildId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}
