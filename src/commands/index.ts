import {
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type SlashCommandOptionsOnlyBuilder,
  type SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import { buildDiscordMessages } from '../brain/context.js';
import { config } from '../config.js';
import type { HandlerDeps } from '../handlers/messageCreate.js';
import type { HealthService } from '../observability/health.js';
import type { SummaryService } from '../memory/summaries.js';
import type { ReminderService } from '../scheduler/reminders.js';
import type { CapabilityRegistry } from '../capabilities/registry.js';
import type { VoiceManager } from '../voice/manager.js';
import type { TtsService } from '../voice/tts.js';
import { splitMessage, truncate } from '../util/text.js';

export type CommandData =
  | SlashCommandBuilder
  | SlashCommandOptionsOnlyBuilder
  | SlashCommandSubcommandsOnlyBuilder;

export interface CommandDeps extends HandlerDeps {
  reminders?: ReminderService;
  summaries?: SummaryService;
  capabilities?: CapabilityRegistry;
  voice?: VoiceManager;
  tts?: TtsService;
  health?: HealthService;
  startedAt?: number;
}

export interface Command {
  data: CommandData;
  adminOnly?: boolean;
  guildOnly?: boolean;
  execute(interaction: ChatInputCommandInteraction, deps: CommandDeps): Promise<void>;
}

const ping: Command = {
  data: new SlashCommandBuilder().setName('ping').setDescription('Latencia del bot y de la IA'),
  async execute(interaction, deps) {
    const started = Date.now();
    await interaction.reply({ content: 'Midiendo...', ephemeral: true });
    const ai = deps.settings.get().connections.ai;
    const aiOk = await deps.brain.health().catch(() => false);
    await interaction.editReply(
      [
        `Pong. Discord: ${Date.now() - started} ms | WebSocket: ${Math.round(deps.client.ws.ping)} ms`,
        `IA: ${ai.provider} (${aiOk ? 'ok' : 'sin respuesta'})`,
      ].join('\n'),
    );
  },
};

const estado: Command = {
  data: new SlashCommandBuilder().setName('estado').setDescription('Estado del bot y de su conexión de IA'),
  async execute(interaction, deps) {
    const stats = deps.memory.stats();
    const cost = deps.cost.snapshot();
    const settings = deps.settings.get();
    const voice = (deps.voice?.status() ?? []) as Array<{ guildId: string }>;
    const ai = settings.connections.ai;
    await interaction.reply({
      ephemeral: true,
      content: [
        '**KaraKord**',
        `- IA: ${ai.provider} · ${ai.model}`,
        `- Uptime: ${Math.round((Date.now() - (deps.startedAt ?? Date.now())) / 60_000)} min`,
        `- Canales: ${stats.channels} | Mensajes: ${stats.messages} | Hechos: ${stats.facts}`,
        `- Respuestas: ${stats.replies} | Proactivas: ${stats.chimes} | Reacciones: ${stats.reactions}`,
        `- Coste hoy: ${cost.spentCents.toFixed(2)} / ${cost.budgetCents.toFixed(2)} centavos`,
        `- Silencio: ${settings.participation.quietHours.enabled ? `${settings.participation.quietHours.start}-${settings.participation.quietHours.end}` : 'sin horario'} | Contexto sin mención: ${settings.participation.contextualReplies ? 'sí' : 'no'}`,
        `- Voz: ${voice.length > 0 ? `${voice.length} canal(es)` : deps.voice?.available ? 'lista' : 'no configurada'}`,
      ].join('\n'),
    });
  },
};

const hablar: Command = {
  data: new SlashCommandBuilder()
    .setName('hablar')
    .setDescription('Habla directo con el bot')
    .addStringOption((opt) =>
      opt.setName('mensaje').setDescription('Lo que quieres decirle').setRequired(true).setMaxLength(1_500),
    ),
  async execute(interaction, deps) {
    const mensaje = interaction.options.getString('mensaje', true);
    await interaction.deferReply();
    const isDM = !interaction.guildId;
    try {
      const settings = deps.settings.get();
      const recall = await deps.memory.recall({
        query: mensaje,
        topK: settings.memory.recallTopK,
        minConfidence: settings.memory.minConfidence,
        scope: isDM ? 'dm' : 'guild',
        channelId: interaction.channelId,
        guildId: interaction.guildId ?? undefined,
        userId: interaction.user.id,
      });
      const messages = buildDiscordMessages({
        authorId: interaction.user.id,
        authorName: interaction.user.username,
        content: mensaje,
        channelId: interaction.channelId,
        isDM,
        isMentioned: true,
        replyToBot: false,
        recallContext: recall.context,
        persona: settings.identity,
        botName: settings.identity.name,
      });
      const reply = await deps.brain.chat({
        sessionKey: config.karakord.sessionPrefix + ':' + (interaction.guildId ? `guild:${interaction.guildId}` : 'dm') + ':channel:' + interaction.channelId,
        messages,
      });
      deps.cost.record({
        channelId: interaction.channelId,
        kind: 'command.hablar',
        usage: reply.usage,
        promptText: mensaje,
        responseText: reply.text,
      });
      deps.memory.recordMessage({
        id: `cmd:${interaction.id}`,
        channelId: interaction.channelId,
        guildId: interaction.guildId ?? undefined,
        userId: interaction.user.id,
        authorName: interaction.user.username,
        role: 'user',
        content: mensaje,
        isDm: isDM,
      });
      deps.memory.recordMessage({
        id: `cmd:${interaction.id}:reply`,
        channelId: interaction.channelId,
        guildId: interaction.guildId ?? undefined,
        userId: deps.client.user?.id ?? 'bot',
        authorName: settings.identity.name,
        role: 'assistant',
        content: reply.text,
        isDm: isDM,
      });
      const chunks = splitMessage(reply.text, 1_900);
      await interaction.editReply({ content: chunks[0] ?? '...', allowedMentions: { parse: [] } });
      for (const chunk of chunks.slice(1)) {
        await interaction.followUp({ content: chunk, allowedMentions: { parse: [] } });
      }
    } catch (error) {
      deps.logger.error({ err: error }, 'Fallo /hablar');
      await interaction.editReply({
        content: 'No pude alcanzar el modelo. Revisa la conexion de IA en el dashboard.',
      });
    }
  },
};

const recordar: Command = {
  data: new SlashCommandBuilder()
    .setName('recordar')
    .setDescription('Pide al bot que te recuerde algo')
    .addStringOption((opt) =>
      opt.setName('texto').setDescription('Que quieres recordar').setRequired(true).setMaxLength(500),
    )
    .addStringOption((opt) =>
      opt
        .setName('cuando')
        .setDescription('Cuando: "en 10 minutos", "mañana a las 9", "2026-12-04 09:00"')
        .setRequired(true)
        .setMaxLength(80),
    ),
  async execute(interaction, deps) {
    if (!deps.reminders) {
      await interaction.reply({ content: 'Los recordatorios no estan configurados.', ephemeral: true });
      return;
    }
    const texto = interaction.options.getString('texto', true);
    const cuando = interaction.options.getString('cuando', true);
    try {
      const result = deps.reminders.schedule({
        channelId: interaction.channelId,
        userId: interaction.user.id,
        text: texto,
        when: cuando,
        timezone: config.karakord.timezone,
        actor: interaction.user.id,
      });
      await interaction.reply({
        ephemeral: true,
        content: `Listo. Te lo recuerdo ${result.description} (<t:${Math.floor(result.at / 1_000)}:R>).`,
      });
    } catch (error) {
      await interaction.reply({
        ephemeral: true,
        content: error instanceof Error ? error.message : 'No pude programar el recordatorio.',
      });
    }
  },
};

const memoria: Command = {
  data: new SlashCommandBuilder()
    .setName('memoria')
    .setDescription('Busca en la memoria del bot')
    .addStringOption((opt) =>
      opt.setName('consulta').setDescription('Que quieres buscar').setRequired(true).setMaxLength(300),
    ),
  async execute(interaction, deps) {
    const query = interaction.options.getString('consulta', true);
    await interaction.deferReply({ ephemeral: true });
    const settings = deps.settings.get();
    const result = await deps.memory.recall({
      query,
      topK: 5,
      minConfidence: 0.2,
      scope: interaction.guildId ? 'guild' : 'dm',
      channelId: interaction.channelId,
      guildId: interaction.guildId ?? undefined,
      userId: interaction.user.id,
    });
    if (result.hits.length === 0) {
      await interaction.editReply('No encuentro nada relevante en mi memoria.');
      return;
    }
    await interaction.editReply({
      content: truncate(
        result.hits
          .map((hit, index) => `${index + 1}. [${hit.kind}] ${hit.text} (${Math.round(hit.score * 100)}%)`)
          .join('\n'),
        1_900,
      ),
      allowedMentions: { parse: [] },
    });
  },
};

const olvidar: Command = {
  data: new SlashCommandBuilder()
    .setName('olvidar')
    .setDescription('Borra hechos que el bot recuerda de ti')
    .addStringOption((opt) =>
      opt
        .setName('consulta')
        .setDescription('Que borrar; usa "todo" para borrar todos tus hechos')
        .setRequired(true)
        .setMaxLength(200),
    )
    .addUserOption((opt) =>
      opt.setName('usuario').setDescription('Solo admin: borra los hechos de otra persona'),
    ),
  async execute(interaction, deps) {
    const query = interaction.options.getString('consulta', true).toLowerCase();
    const target = interaction.options.getUser('usuario');
    const targetId = target?.id ?? interaction.user.id;
    const isSelf = targetId === interaction.user.id;
    const isAdmin = isAdminUser(interaction, deps);
    if (!isSelf && !isAdmin) {
      await interaction.reply({ content: 'Solo un admin puede borrar la memoria de otra persona.', ephemeral: true });
      return;
    }
    const facts = deps.memory.listFacts({ userId: targetId, limit: 500, includeExpired: true });
    const matches =
      query === 'todo'
        ? facts
        : facts.filter((fact) => `${fact.predicate} ${fact.object}`.toLowerCase().includes(query));
    for (const fact of matches) deps.memory.deleteFact(fact.id);
    deps.memory.audit({
      actor: interaction.user.id,
      action: 'memory.forget',
      target: targetId,
      detail: { query, deleted: matches.length },
    });
    await interaction.reply({
      ephemeral: true,
      content:
        matches.length === 0
          ? 'No encontre hechos que coincidan.'
          : `Borre ${matches.length} hecho(s) de la memoria de ${isSelf ? 'ti' : target?.username ?? targetId}.`,
      allowedMentions: { parse: [] },
    });
  },
};

const voz: Command = {
  data: new SlashCommandBuilder()
    .setName('voz')
    .setDescription('Manda un audio con la voz del bot')
    .addStringOption((opt) =>
      opt.setName('texto').setDescription('Lo que debe decir').setRequired(true).setMaxLength(500),
    ),
  async execute(interaction, deps) {
    if (!deps.tts?.enabled) {
      await interaction.reply({ content: 'TTS no esta configurado.', ephemeral: true });
      return;
    }
    const texto = interaction.options.getString('texto', true);
    await interaction.deferReply();
    try {
      const audio = await deps.tts.synthesize(texto);
      if (deps.voice && interaction.guildId && deps.voice.isConnected(interaction.guildId)) {
        await deps.voice.speakFile(interaction.guildId, audio.path);
        await interaction.editReply({ content: 'Hablando en el canal de voz.' });
        return;
      }
      await interaction.editReply({ content: 'Aquí tienes el audio.' });
      await interaction.followUp({
        files: [{ attachment: audio.path, name: 'audio.ogg' }],
        flags: MessageFlags.IsVoiceMessage,
      });
    } catch (error) {
      deps.logger.warn({ err: error }, 'Fallo /voz');
      await interaction.editReply({
        content: 'No pude generar el audio. Revisa la configuracion de TTS.',
      });
    }
  },
};

const unirse: Command = {
  adminOnly: true,
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('unirse')
    .setDescription('El bot entra a un canal de voz')
    .addChannelOption((opt) =>
      opt.setName('canal').setDescription('Canal de voz (por defecto, el tuyo)'),
    ),
  async execute(interaction, deps) {
    if (!interaction.guild || !deps.voice) {
      await interaction.reply({ content: 'La voz no esta configurada.', ephemeral: true });
      return;
    }
    const selected = interaction.options.getChannel('canal');
    const memberVoice = interaction.member && 'voice' in interaction.member ? interaction.member.voice.channelId : null;
    const channelId = selected?.id ?? memberVoice;
    if (!channelId) {
      await interaction.reply({ content: 'Entra a un canal de voz o indica uno.', ephemeral: true });
      return;
    }
    await interaction.deferReply({ ephemeral: true });
    try {
      await deps.voice.join(interaction.guild, channelId);
      await interaction.editReply({ content: 'Listo, ya estoy en el canal de voz.' });
    } catch (error) {
      await interaction.editReply({
        content: error instanceof Error ? error.message : 'No pude entrar al canal de voz.',
      });
    }
  },
};

const salir: Command = {
  adminOnly: true,
  guildOnly: true,
  data: new SlashCommandBuilder().setName('salir').setDescription('El bot sale del canal de voz'),
  async execute(interaction, deps) {
    if (!interaction.guild || !deps.voice) {
      await interaction.reply({ content: 'La voz no esta configurada.', ephemeral: true });
      return;
    }
    const left = await deps.voice.leave(interaction.guild.id);
    await interaction.reply({ content: left ? 'Sali del canal de voz.' : 'No estaba en un canal de voz.', ephemeral: true });
  },
};

const encuesta: Command = {
  data: new SlashCommandBuilder()
    .setName('encuesta')
    .setDescription('Crea una encuesta con reacciones')
    .addStringOption((opt) =>
      opt.setName('pregunta').setDescription('La pregunta').setRequired(true).setMaxLength(300),
    )
    .addStringOption((opt) =>
      opt
        .setName('opciones')
        .setDescription('Opciones separadas por coma (2 a 5)')
        .setRequired(true)
        .setMaxLength(500),
    ),
  async execute(interaction, deps) {
    const pregunta = interaction.options.getString('pregunta', true);
    const options = interaction.options
      .getString('opciones', true)
      .split(',')
      .map((option) => option.trim())
      .filter(Boolean);
    if (options.length < 2 || options.length > 5) {
      await interaction.reply({ content: 'Necesito entre 2 y 5 opciones separadas por coma.', ephemeral: true });
      return;
    }
    const emojis = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];
    const body = [
      `**${pregunta}**`,
      ...options.map((option, index) => `${emojis[index]} ${option}`),
    ].join('\n');
    await interaction.reply({ content: body, allowedMentions: { parse: [] } });
    const message = await interaction.fetchReply();
    for (let i = 0; i < options.length; i += 1) {
      const emoji = emojis[i];
      if (emoji) await message.react(emoji).catch(() => undefined);
    }
    deps.metrics.counter('karakord_polls_total');
  },
};

const resumen: Command = {
  adminOnly: true,
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('resumen')
    .setDescription('Resume la conversacion reciente del canal'),
  async execute(interaction, deps) {
    if (!deps.summaries) {
      await interaction.reply({ content: 'Resumenes no configurados.', ephemeral: true });
      return;
    }
    await interaction.deferReply();
    const episode = await deps.summaries.summarizeChannel(interaction.channelId);
    if (!episode) {
      await interaction.editReply('No hay suficientes mensajes recientes para resumir.');
      return;
    }
    await interaction.editReply({ content: truncate(episode.summary, 1_900), allowedMentions: { parse: [] } });
  },
};

const capacidades: Command = {
  adminOnly: true,
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName('capacidades')
    .setDescription('Lista capacidades registradas y propuestas pendientes'),
  async execute(interaction, deps) {
    if (!deps.capabilities) {
      await interaction.reply({ content: 'Registro de capacidades no configurado.', ephemeral: true });
      return;
    }
    const list = deps.capabilities.list();
    const proposals = deps.capabilities.listProposals('proposed');
    const lines = [
      '**Capacidades**',
      ...list.map((cap) => `- ${cap.status === 'enabled' ? '🟢' : '⚪'} \`${cap.id}\` v${cap.version} (${cap.manifest.risk})`),
    ];
    if (proposals.length > 0) {
      lines.push('', `**Pendientes de aprobar:** ${proposals.length}`);
      for (const proposal of proposals) {
        lines.push(`- \`${proposal.capabilityId}\` propuesta por ${proposal.proposedBy ?? 'desconocido'}`);
      }
      lines.push('Apruebalas desde el dashboard.');
    }
    await interaction.reply({ content: truncate(lines.join('\n'), 1_900), ephemeral: true });
  },
};

const presupuesto: Command = {
  adminOnly: true,
  data: new SlashCommandBuilder().setName('presupuesto').setDescription('Coste y presupuesto del dia'),
  async execute(interaction, deps) {
    const cost = deps.cost.snapshot();
    const lines = [
      `Dia ${cost.day}: ${cost.spentCents.toFixed(2)} / ${cost.budgetCents.toFixed(2)} centavos`,
      `Restante: ${Number.isFinite(cost.remainingCents) ? cost.remainingCents.toFixed(2) : 'sin limite'}`,
      ...cost.byChannel.slice(0, 10).map((row) => `- ${row.channelId}: ${row.costCents.toFixed(2)}`),
    ];
    await interaction.reply({ content: truncate(lines.join('\n'), 1_900), ephemeral: true });
  },
};

const salud: Command = {
  adminOnly: true,
  data: new SlashCommandBuilder().setName('salud').setDescription('Healthcheck interno'),
  async execute(interaction, deps) {
    if (!deps.health) {
      await interaction.reply({ content: 'Healthcheck no configurado.', ephemeral: true });
      return;
    }
    await interaction.deferReply({ ephemeral: true });
    const snapshot = await deps.health.check();
    const lines = [
      `${snapshot.ok ? '✅' : '❌'} KaraKord (${snapshot.uptimeSeconds}s)`,
      ...snapshot.checks.map((check) => `${check.ok ? '✅' : '❌'} ${check.name}: ${check.detail ?? ''}`),
    ];
    await interaction.editReply({ content: truncate(lines.join('\n'), 1_900) });
  },
};

const ayuda: Command = {
  data: new SlashCommandBuilder().setName('ayuda').setDescription('Que puede hacer KaraKord'),
  async execute(interaction) {
    await interaction.reply({
      ephemeral: true,
      content: [
        '**KaraKord**',
        '/hablar — hablar directo con el bot',
        '/memoria — buscar recuerdos',
        '/olvidar — borrar hechos tuyos',
        '/recordar — programar un aviso',
        '/voz — nota de voz',
        '/encuesta — encuesta con reacciones',
        '/estado — estado y coste',
        '/ping — latencia',
        '/ayuda — esta lista',
        '',
        'Administracion: /unirse /salir /resumen /capacidades /presupuesto /salud',
      ].join('\n'),
    });
  },
};

export const commands: Command[] = [
  ping,
  estado,
  hablar,
  recordar,
  memoria,
  olvidar,
  voz,
  unirse,
  salir,
  encuesta,
  resumen,
  capacidades,
  presupuesto,
  salud,
  ayuda,
];

export const commandMap = new Map(commands.map((command) => [command.data.name, command]));

export function isAdminUser(interaction: ChatInputCommandInteraction, deps: CommandDeps): boolean {
  const access = deps.settings.get().access;
  return access.ownerUsers.includes(interaction.user.id) || access.adminUsers.includes(interaction.user.id);
}
