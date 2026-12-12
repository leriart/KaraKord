import { statSync } from 'node:fs';
import { nsfwDeliveryIssue } from './security/nsfwDelivery.js';
import { Client, GatewayIntentBits, Partials } from 'discord.js';
import { assertRuntimeConfig, config } from './config.js';
import { logger } from './logger.js';
import { Db } from './memory/db.js';
import { EmbeddingService } from './memory/embeddings.js';
import { MemoryStore } from './memory/store.js';
import { KnowledgeService } from './memory/knowledge.js';
import { consolidateMemory } from './memory/dreaming.js';
import { SocialMemory } from './memory/social.js';
import { describeOwnActions } from './human/ownActions.js';
import { pickPendingChat } from './filter/pendingChats.js';
import { isAdmin } from './security/access.js';
import { SettingsService } from './settings/service.js';
import { SecretStore } from './security/secrets.js';
import { metrics } from './observability/metrics.js';
import { CostService } from './observability/cost.js';
import { HealthService } from './observability/health.js';
import { backupDatabase } from './observability/backup.js';
import { BrainRouter } from './brain/router.js';
import { VisionSwitchBrain } from './brain/visionSwitch.js';
import { providerSecretName } from './brain/roles.js';
import { CopilotAuth } from './brain/copilot.js';
import { providerFor } from './brain/catalog.js';
import { EmotionService, detectEmotionSignals } from './human/emotions.js';
import { OpinionStore } from './human/opinions.js';
import { LifeJournal } from './human/life.js';
import { buildLifeContext } from './human/lifeContext.js';
import { BondMemory } from './memory/bonds.js';
import { PersonaVoice, mentionsDeliveryFailure } from './human/personaVoice.js';
import { SelfMemory } from './human/selfMemory.js';
import { analyzeChatStyle, describeChatStyle, replyLengthBudget } from './human/mirror.js';
import { detectHumor, humorLicense } from './human/humor.js';
import { curiosityPromptBlock, decideCuriosity } from './human/curiosity.js';
import { ActivityService } from './community/activities.js';
import { ResponseService, type ResponseOptions } from './actions/responder.js';
import { stripResidualDirectives } from './actions/toolDirectives.js';
import { GifService } from './actions/gifs.js';
import { MemeService } from './actions/memes.js';
import { WebSearchService } from './actions/webSearch.js';
import type { CloudImageTarget } from './actions/imageProviders.js';
import {
  ImageGenerationService,
  imageJobNotice,
  type ImageJob,
} from './actions/imageGeneration.js';
import { composeImagePrompt, describeReferenceAppearance } from './actions/imagePrompt.js';
import {
  AgentService,
  looksLikeConversationClosure,
  shouldRunConversationCheck,
} from './agent/service.js';
import { handleMessageCreate, type HandlerDeps } from './handlers/messageCreate.js';
import { handleDmApprovalButton } from './handlers/dmApproval.js';
import { BurstCoordinator } from './handlers/burst.js';
import { createSocialRuntime } from './handlers/socialRuntime.js';
import { CatchUpService } from './human/catchUp.js';
import { createInitiativeRuntime } from './human/initiativeRuntime.js';
import { HumanStateService } from './human/state.js';
import { JobsRepo } from './scheduler/jobs.js';
import { Scheduler } from './scheduler/scheduler.js';
import { ReminderService } from './scheduler/reminders.js';
import { PresenceService } from './scheduler/presence.js';
import { SelfPresentation } from './human/selfPresentation.js';
import { scheduleDailyAdaptive, scheduleInterval, type Stoppable } from './scheduler/recurring.js';
import { inflightCount } from './util/inflight.js';
import { SummaryService } from './memory/summaries.js';
import { CapabilityRegistry } from './capabilities/registry.js';
import { createBuiltinCapabilities } from './capabilities/builtin.js';
import { TtsService } from './voice/tts.js';
import { SttService } from './voice/stt.js';
import { VoiceManager } from './voice/manager.js';
import { warmupSileroVad } from './voice/sileroVad.js';
import { warmupSmartTurn } from './voice/smartTurn.js';
import { createDashboard } from './dashboard/server.js';
import { applyNickname } from './actions/nickname.js';
import { checkAccess, isDmAllowed, isGuildAllowed } from './security/access.js';
import { isQuietNow } from './util/ids.js';

const VERSION = '0.3.0';

async function main(): Promise<void> {
  const startedAt = Date.now();
  const db = new Db(config.memoryPath, { backupDir: config.backupDir });
  const secrets = new SecretStore({ db, key: config.secrets.key, file: config.secrets.file });
  const embeddings = new EmbeddingService({
    url: config.embeddings.url,
    model: config.embeddings.model,
    token: config.embeddings.token,
    dim: config.embeddings.dim,
    onFallback: (error) => logger.warn({ err: error }, 'Embeddings HTTP fallaron; uso local'),
  });
  const knowledge = new KnowledgeService(db, embeddings);
  const memory = new MemoryStore(db, embeddings, {
    socialChannels: config.karakord.socialChannels,
    ignoredChannels: config.karakord.ignoredChannels,
    timezone: config.karakord.timezone,
  });
  const social = new SocialMemory(db, { timezone: config.karakord.timezone });
  const humanState = new HumanStateService(db, config.karakord.timezone);
  const emotions = new EmotionService(db);
  const opinions = new OpinionStore(db);
  const journal = new LifeJournal(db, config.karakord.timezone);
  const bonds = new BondMemory(db, social);
  const selfMemory = new SelfMemory(db);
  /** Ámbito de la memoria propia: el servidor, o el canal del MD. */
  const selfScopeOf = (input: { guildId?: string; channelId: string; isDm?: boolean }): string =>
    input.isDm || !input.guildId ? `dm:${input.channelId}` : input.guildId;
  // Todo lo que el bot envía pasa por `recordMessage`: es el único punto donde
  // se puede anotar lo que dijo de sí mismo sin tocar cada camino de envío.
  const recordMessage = memory.recordMessage.bind(memory);
  memory.recordMessage = (input) => {
    const result = recordMessage(input);
    try {
      const life = settings.get().humanity.life;
      if (
        input.role === 'assistant' &&
        life.enabled &&
        life.opinions &&
        input.content &&
        !input.content.startsWith('[')
      ) {
        selfMemory.record({
          scope: selfScopeOf({
            guildId: input.guildId,
            channelId: input.channelId,
            isDm: input.isDm,
          }),
          text: input.content,
          sourceMessageId: input.id,
        });
      }
    } catch (error) {
      logger.debug({ err: error }, 'No se pudo anotar la memoria propia');
    }
    return result;
  };
  const activities = new ActivityService(db);
  const gifs = new GifService({
    localDir: './data/gifs',
    cacheDir: './data/gifs-cache',
  });
  const memes = new MemeService({
    localDir: './data/memes/templates',
    cacheDir: './data/memes/cache',
    ffmpeg: config.voice.ffmpeg,
    downloadRemote: true,
    fetchImpl: fetch,
  });
  const settings = new SettingsService(db, config, memory);
  const webSearch = new WebSearchService({ getConfig: () => settings.get().search });
  // Hooks que se conectan más abajo, cuando ya existen presencia y cola de jobs.
  const imageHooks: {
    onBusyChange?: (busy: boolean, label?: string) => void;
    onJobSettled?: (job: ImageJob) => void;
    composePrompt?: (
      request: string,
      references: Array<{ mime: string; base64: string }>,
      options: { subjectReference: boolean; styleOnly?: boolean },
    ) => Promise<string | null>;
    describeReferences?: (
      references: Array<{ mime: string; base64: string }>,
      options: { omitClothing: boolean; includeScene: boolean },
    ) => Promise<string | null>;
    resolveCloudTarget?: () => CloudImageTarget | null;
  } = {};
  // Siempre existe: el modelo de imagen también se puede elegir en el panel.
  // Cerebro de visión solo para clasificar referencias. Se reutiliza entre
  // llamadas, así no construye un cliente nuevo cada vez.
  const nsfwScreenBrain = new BrainRouter(settings, secrets, config, 'vision');
  const imageGeneration = new ImageGenerationService({
        getConfig: () => config.image,
        resolveCloudTarget: () => imageHooks.resolveCloudTarget?.() ?? null,
        logger,
        onBusyChange: (busy, label) => imageHooks.onBusyChange?.(busy, label),
        onJobSettled: (job) => imageHooks.onJobSettled?.(job),
        isNsfwAuthorized: (userId, guildId) => {
          const access = settings.get().access;
          if (access.ownerUsers.includes(userId) || access.adminUsers.includes(userId)) return true;
          const guild = guildId ? client.guilds.cache.get(guildId) : null;
          return Boolean(guild && guild.ownerId === userId);
        },
        screenNsfw: async (references) => {
          try {
            const parts = [
              {
                type: 'text' as const,
                text: 'Mira estas imagenes. Responde SOLO JSON: {"nsfw":true} si alguna muestra desnudo, genitales o sexo explicito; {"nsfw":false} en cualquier otro caso.',
              },
              ...references.slice(0, 3).map((reference) => ({
                type: 'image' as const,
                mimeType: reference.mime,
                data: reference.base64,
              })),
            ];
            const reply = await nsfwScreenBrain.chat({
              sessionKey: 'karakord:nsfw-screen',
              messages: [{ role: 'user', content: 'clasifica', parts }],
              maxTokens: 40,
              temperature: 0,
              maxRetries: 0,
              timeoutMs: 15_000,
            });
            return /"nsfw"\s*:\s*true/i.test(reply.text);
          } catch {
            return false;
          }
        },
        verifyImage: async ({ request, image }) => {
          try {
            const reply = await nsfwScreenBrain.chat({
              sessionKey: 'karakord:image-check',
              messages: [
                {
                  role: 'user',
                  content: 'revisa el dibujo',
                  parts: [
                    {
                      type: 'text' as const,
                      text:
                        'Mira este dibujo. Debe cumplir este encargo: ' +
                        request +
                        '. Revisa sobre todo: cuántas personas hay, quién aparece, ' +
                        'qué ropa llevan, la pose y la escena (por ejemplo, quién se ve en el espejo). ' +
                        'Responde SOLO JSON: {"ok":true} si cumple, o ' +
                        '{"ok":false,"problems":"qué está mal, en una frase"} si no.',
                    },
                    { type: 'image' as const, mimeType: image.mime, data: image.base64 },
                  ],
                },
              ],
              maxTokens: 160,
              temperature: 0,
              maxRetries: 0,
              timeoutMs: 20_000,
            });
            const text = reply.text;
            if (/"ok"\s*:\s*true/i.test(text)) return { ok: true };
            const problems = /"problems"\s*:\s*"([^"]+)"/i.exec(text)?.[1];
            if (problems) return { ok: false, problems };
            return null;
          } catch {
            return null;
          }
        },
        isOwner: (userId) => settings.get().access.ownerUsers.includes(userId),
        composePrompt: (request, references, options) =>
          imageHooks.composePrompt
            ? imageHooks.composePrompt(request, references, options)
            : Promise.resolve(null),
        describeReferences: (references, options) =>
          imageHooks.describeReferences
            ? imageHooks.describeReferences(references, options)
            : Promise.resolve(null),
      });
  const cost = new CostService(memory, settings, metrics);
  // Un modelo para cada tarea: cada rol resuelve su proveedor en vivo y, si
  // no tiene uno asignado, hereda la conexión principal.
  const replyRouter = new BrainRouter(settings, secrets, config);
  const judgeBrain = new BrainRouter(settings, secrets, config, 'judge');
  const agentRouter = new BrainRouter(settings, secrets, config, 'agent');
  const visionRouter = new BrainRouter(settings, secrets, config, 'vision');
  const voiceRouter = new BrainRouter(settings, secrets, config, 'voice');
  const summaryBrain = new BrainRouter(settings, secrets, config, 'summary');
  const extractionBrain = new BrainRouter(settings, secrets, config, 'extraction');
  const roleRouters = [
    replyRouter,
    judgeBrain,
    agentRouter,
    visionRouter,
    voiceRouter,
    summaryBrain,
    extractionBrain,
  ];
  const visionAssigned = (): boolean => {
    const role = settings.get().connections.roles.vision;
    return Boolean(role.provider && role.model);
  };
  // Los turnos con imágenes van al modelo de visión cuando hay uno asignado.
  const brain = new VisionSwitchBrain(replyRouter, visionRouter, visionAssigned);
  // Los avisos del sistema salen con la voz de la persona, no de frases fijas.
  const personaVoice = new PersonaVoice({
    brain: replyRouter,
    logger,
    persona: (guildId) => {
      const identity = settings.get().identity;
      const override = guildId ? memory.getGuildPersona(guildId) : null;
      return {
        name: override?.name ?? identity.name,
        tone: override?.tone ?? identity.tone,
        systemPrompt: override?.systemPrompt ?? identity.systemPrompt,
      };
    },
    recent: (channelId, limit) =>
      memory.recentMessages(channelId, limit).map((entry) => ({
        role: entry.role,
        ...(entry.authorName ? { authorName: entry.authorName } : {}),
        content: entry.content,
      })),
    enabled: () => {
      const life = settings.get().humanity.life;
      return life.enabled && life.ownVoice && !settings.get().behavior.paused;
    },
  });
  const agentBrain = new VisionSwitchBrain(agentRouter, visionRouter, visionAssigned);
  const voiceBrain = new VisionSwitchBrain(voiceRouter, visionRouter, visionAssigned);
  let copilotImageAuth: { key: string; auth: CopilotAuth } | null = null;
  imageHooks.resolveCloudTarget = (nsfw = false) => {
    const connections = settings.get().connections;
    const role = connections.roles.image;
    if (!role.provider || !role.model) return null;
    // El adulto puede ir a otro modelo (menos filtro); el resto al de siempre.
    const model = nsfw ? config.image.nsfwModel ?? role.model : role.model;
    const provider = providerFor(role.provider);
    if (!provider || !provider.kinds.includes('image')) return null;
    let apiKey: string | undefined;
    try {
      apiKey = secrets.get(providerSecretName(provider.id));
    } catch {
      apiKey = undefined;
    }
    if (!apiKey && provider.auth !== 'none') return null;
    if (provider.api === 'copilot' && apiKey) {
      // Copilot usa un token corto que se renueva: se reutiliza el mismo
      // canjeador mientras no cambie la cuenta conectada.
      if (copilotImageAuth?.key !== apiKey) {
        copilotImageAuth = { key: apiKey, auth: new CopilotAuth(apiKey) };
      }
      const auth = copilotImageAuth.auth;
      return {
        providerId: provider.id,
        baseUrl: connections.providers[provider.id]?.baseUrl || provider.baseUrl,
        apiKey,
        model: role.model,
        resolveAuth: () => auth.request(),
        // Una imagen puede tardar varios minutos; `fetch` corta a los 5.
        timeoutMs: 290_000,
      };
    }
    return {
      providerId: provider.id,
      baseUrl: connections.providers[provider.id]?.baseUrl || provider.baseUrl,
      ...(apiKey ? { apiKey } : {}),
      model,
      // AI Horde encola: una imagen puede tardar varios minutos.
      ...(provider.id === 'aihorde' ? { timeoutMs: 590_000 } : {}),
    };
  };
  let storedDiscordToken: string | undefined;
  try {
    storedDiscordToken = secrets.get('discord.token');
  } catch (error) {
    logger.error(
      { err: error },
      'No se pudo descifrar el token de Discord; se usará DISCORD_TOKEN del entorno',
    );
  }
  const discordToken = storedDiscordToken ?? config.discord.token;
  const dashboardUsers = (
    db.prepare('SELECT COUNT(*) AS count FROM dashboard_users').get() as { count: number }
  ).count;
  assertRuntimeConfig(config, {
    discordToken,
    hasDashboardUsers: dashboardUsers > 0,
    allowMissingDiscord: config.dashboard.enabled,
  });
  if (!discordToken) {
    logger.warn(
      'Sin token de Discord: el dashboard arranca en modo configuracion. Guarda el token y reinicia el servicio.',
    );
  }

  const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.DirectMessageReactions,
    GatewayIntentBits.DirectMessageTyping,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildMessageTyping,
    GatewayIntentBits.GuildScheduledEvents,
  ];
  if (config.discord.memberEvents) intents.push(GatewayIntentBits.GuildMembers);
  if (config.discord.presenceEvents) intents.push(GatewayIntentBits.GuildPresences);
  const client = new Client({
    intents,
    partials: [
      Partials.Channel,
      Partials.Message,
      Partials.User,
      Partials.GuildMember,
      Partials.Reaction,
      Partials.ThreadMember,
      Partials.GuildScheduledEvent,
    ],
  });

  // La clave de ElevenLabs puede venir del dashboard (Modelos) o del .env.
  const elevenLabsKey = (): string | undefined => {
    // Durante el apagado la conexión SQLite ya puede estar cerrada.
    try {
      return secrets.get('provider.elevenlabs.apiKey') ?? config.tts.elevenLabsApiKey;
    } catch {
      return config.tts.elevenLabsApiKey;
    }
  };
  const tts = new TtsService({
    getConfig: () => ({
      ...config.tts,
      elevenLabsApiKey: elevenLabsKey(),
      maxChars: settings.get().voice.maxChars,
    }),
    logger,
  });
  const stt = new SttService({
    getConfig: () => ({ ...config.stt, elevenLabsApiKey: elevenLabsKey() }),
    logger,
    ffmpegBin: config.voice.ffmpeg,
  });
  const ownActions = async ({ userId }: { userId: string }): Promise<string> => {
    const nowMs = Date.now();
    const since = nowMs - 24 * 3_600_000;
    const gallery = isAdmin(settings.get().access, userId)
      ? await imageGeneration.gallery(15).catch(() => [])
      : [];
    return describeOwnActions({
      now: nowMs,
      drawings: gallery.map((record) => ({
        prompt: record.prompt,
        deliveries: record.deliveries ?? [],
      })),
      requesterIsAdmin: isAdmin(settings.get().access, userId),
      dms: memory.recentBotDms(since, 50).reverse(),
      actions: social
        .initiativesSince(since)
        .filter((entry) => entry.kind.startsWith('agent.'))
        .map((entry) => ({
          kind: entry.kind,
          status: entry.status,
          reason: entry.reason,
          createdAt: entry.createdAt,
        })),
    });
  };

  const voice = new VoiceManager({
    client,
    brain: voiceBrain,
    judgeBrain,
    humanState,
    memory,
    settings,
    cost,
    metrics,
    logger,
    social,
    ownActions,
    stt,
    tts,
    config,
    mediaDir: './data/voice',
  });
  if (config.voice.enabled || settings.get().voice.enabled) {
    const sodiumModule = await import('libsodium-wrappers');
    const sodium =
      (sodiumModule as unknown as { default?: { ready: Promise<void> } }).default ??
      (sodiumModule as unknown as { ready: Promise<void> });
    await sodium.ready;
  }

  const jobs = new JobsRepo(db);
  // Los jobs actuales (recordatorios, intents, respuestas tardías) necesitan
  // Discord. Si el cliente no está listo se quedan `pending`: no se marcan
  // fallidos ni se pierden mientras el proceso sigue vivo.
  const scheduler = new Scheduler(jobs, logger, metrics, {
    // En pausa global los recordatorios y las intenciones del agente esperan
    // pendientes y salen al reanudar; las respuestas en curso no se retienen.
    canRun: (job) =>
      client.isReady() &&
      !(
        settings.get().behavior.paused &&
        (job.type === 'reminder' || job.type === 'agent.intent')
      ),
  });
  const reminders = new ReminderService(jobs, client, memory, logger, metrics);
  // Un recordatorio persistido es seguro de reencolar: lleva `deliveredAt` en el
  // payload y no se reenvía si ya salió.
  scheduler.register('reminder', (job, signal) => reminders.deliver(job, signal), {
    onInterrupted: 'retry',
  });

  const summaries = new SummaryService(summaryBrain, memory, settings, cost, metrics);
  const capabilities = new CapabilityRegistry(db, memory, logger, metrics);
  for (const builtin of createBuiltinCapabilities({ memory, client, reminders, startedAt })) {
    capabilities.registerBuiltin(builtin);
  }

  // La presencia se crea más abajo; el servicio la refresca cuando exista.
  let presenceRef: PresenceService | undefined;
  const selfPresentation = new SelfPresentation({
    client,
    settings,
    memory,
    logger,
    metrics,
    image: imageGeneration,
    getDir: () => config.image.outputDir,
    refreshPresence: () => presenceRef?.refresh(),
    vision: visionRouter,
    ffmpeg: config.voice.ffmpeg,
  });

  const agent = new AgentService({
    selfPresentation,
    knowledge,
    voiceLine: personaVoice,
    client,
    brain: agentBrain,
    memory,
    social,
    settings,
    cost,
    metrics,
    logger,
    reminders,
    bonds,
    activities,
    opinions,
    emotions,
    life: journal,
    gifs,
    memes,
    voice,
    tts,
    humanState,
    webSearch,
    ...(imageGeneration ? { image: imageGeneration } : {}),
    tenorApiKey: config.karakord.tenorApiKey,
    ignoredChannels: config.karakord.ignoredChannels,
    scheduleIntent: (input) => {
      const job = jobs.add({
        type: 'agent.intent',
        runAt: input.at,
        payload: {
          guildId: input.guildId,
          channelId: input.channelId,
          userId: input.userId,
          goal: input.goal,
          reason: input.reason,
        },
        key: `agent-intent:${input.guildId ?? ''}:${input.channelId ?? ''}:${input.at}:${input.goal.slice(0, 60)}`,
      });
      return { id: job.id, at: job.runAt };
    },
  });
  voice.setAgent(agent);

  let responder: ResponseService;
  responder = new ResponseService({
    brain,
    ownActions,
    lifeContext: (input) => {
      const life = settings.get().humanity.life;
      if (!life.enabled) return '';
      const scope = input.isDm ? '' : (input.guildId ?? '');
      if (life.emotions && input.text) {
        const signals = detectEmotionSignals(input.text);
        if (signals.length > 0) emotions.applySignals(signals, scope);
      }
      const blocks = [
        buildLifeContext(
          { emotions, opinions, journal, timeZone: config.karakord.timezone },
          { guildId: input.guildId, isDm: input.isDm, text: input.text, flags: life },
        ),
      ];
      if (settings.get().presence.selfExpression.enabled) blocks.push(selfPresentation.describeSelf());
      const recent = memory.recentMessages(input.channelId, 20);
      const lastBotMessage = [...recent].reverse().find((entry) => entry.role === 'assistant');
      const relationship = social.getRelationshipForContext(input.userId, scope);
      // Humor: leer si se está bromeando y si esta respuesta se presta.
      if (life.humor) {
        const humanTurns = lastBotMessage
          ? recent
              .slice(recent.indexOf(lastBotMessage) + 1)
              .filter((entry) => entry.role === 'user').length
          : recent.filter((entry) => entry.role === 'user').length;
        const mood = emotions.get(scope);
        const license = humorLicense({
          incoming: input.text,
          direct: input.direct,
          warmth: relationship?.warmth ?? null,
          familiarity: relationship?.familiarity ?? null,
          moodValence: mood.valence,
          moodArousal: mood.arousal,
          humanTurns,
          botJustJoked: Boolean(lastBotMessage && detectHumor(lastBotMessage.content).joking),
        });
        if (license.instruction) blocks.push(license.instruction);
      }
      // Curiosidad: preguntar de vuelta sin interrogar.
      if (life.curiosity) {
        const botAskedLast = Boolean(lastBotMessage && /[?¿]/.test(lastBotMessage.content));
        let turnsSinceBotQuestion: number | undefined;
        let turns = 0;
        for (let index = recent.length - 1; index >= 0; index -= 1) {
          const entry = recent[index];
          if (!entry || entry.role !== 'assistant') continue;
          if (/[?¿]/.test(entry.content)) {
            turnsSinceBotQuestion = turns;
            break;
          }
          turns += 1;
        }
        const profile = social.getProfileForContext(input.userId, scope);
        // Personas distintas hablando en el canal en la última media hora.
        const humans = input.isDm
          ? 1
          : new Set(
              recent
                .filter(
                  (entry) => entry.role === 'user' && Date.now() - entry.createdAt < 30 * 60_000,
                )
                .map((entry) => entry.userId),
            ).size;
        // Temas ya preguntados por el bot en las últimas dos semanas.
        const askedBefore = memory
          .recentMessages(input.channelId, 200)
          .filter(
            (entry) =>
              entry.role === 'assistant' &&
              /[?¿]/.test(entry.content) &&
              Date.now() - entry.createdAt < 14 * 24 * 3_600_000,
          )
          .map((entry) => entry.content.toLowerCase());
        const decision = decideCuriosity({
          incoming: input.text,
          direct: input.direct,
          askedBot: input.direct && /[?¿]/.test(input.text),
          botAskedLast,
          ...(turnsSinceBotQuestion !== undefined ? { turnsSinceBotQuestion } : {}),
          knownInterests: profile?.interests ?? [],
          exhaustedTopics: (profile?.interests ?? []).filter((interest) =>
            askedBefore.some((question) => question.includes(interest.toLowerCase())),
          ),
          warmth: relationship?.warmth ?? null,
          familiarity: relationship?.familiarity ?? null,
          humans,
        });
        const block = curiosityPromptBlock(decision);
        if (block) blocks.push(block);
      }
      if (life.bonds) {
        const query = { guildId: scope, userId: input.userId, text: input.text };
        const block = bonds.describe(query);
        if (block) {
          blocks.push(block);
          // Marca los vínculos mostrados para no repetirlos enseguida.
          for (const bond of bonds.relevant(query)) bonds.touch(bond.id);
        }
      }
      if (life.activities && input.guildId && !input.isDm) {
        blocks.push(activities.describe({ guildId: input.guildId, channelId: input.channelId }));
      }
      if (life.opinions) {
        blocks.push(
          selfMemory.describe(
            selfScopeOf({ guildId: input.guildId, channelId: input.channelId, isDm: input.isDm }),
            input.text,
          ),
        );
      }
      // Espejo de estilo: escribir con la forma del canal, no como un informe.
      const style = analyzeChatStyle(
        memory.recentMessages(input.channelId, 40).map((entry) => ({
          role: entry.role === 'assistant' ? ('assistant' as const) : ('user' as const),
          content: entry.content,
          userId: entry.userId,
        })),
        { authorId: input.userId },
      );
      const styleBlock = describeChatStyle(style);
      if (styleBlock) {
        const words = input.text.trim().split(/\s+/).filter(Boolean).length;
        const budget = replyLengthBudget(style, words);
        blocks.push(
          `${styleBlock}\nPara este mensaje, apunta a unas ${Math.max(budget.targetWords, 8)} palabras y no pases de ${Math.max(budget.maxWords, 40)} salvo que te pidan una explicación o el tema lo merezca.`,
        );
      }
      return blocks.filter(Boolean).join('\n\n');
    },
    memory,
    social,
    settings,
    cost,
    metrics,
    logger,
    tts,
    stt,
    ffmpeg: config.voice.ffmpeg,
    voice,
    webSearch,
    tools: agent,
    humanState,
    sessionPrefix: config.karakord.sessionPrefix,
    onProposal: (manifest, source) => {
      const proposal = capabilities.proposeFromBot(manifest, {
        userId: source.userId,
        channelId: source.channelId,
      });
      if (proposal) {
        logger.info(
          { proposalId: proposal.id, channel: source.channelId },
          'El bot propuso una capacidad',
        );
      }
    },
  });

  const health = new HealthService(brain, memory, cost, metrics, logger, {
    webhook: config.alerts.webhook,
    version: VERSION,
    discord: () => ({ configured: Boolean(discordToken), ready: client.isReady() }),
  });

  // Precalienta los modelos de audio fuera del primer turno de voz.
  void warmupSileroVad().catch((error) =>
    logger.warn({ err: error }, 'No se pudo precalentar Silero VAD'),
  );
  void warmupSmartTurn(config.stt.smartTurnModel).catch((error) =>
    logger.warn({ err: error }, 'No se pudo precalentar Smart Turn'),
  );

  scheduler.register('agent.intent', async (job, signal) => {
    const channelId = typeof job.payload.channelId === 'string' ? job.payload.channelId : undefined;
    if (job.payload.conversationCheck === true && channelId) {
      const history = memory.recentMessages(channelId, 40);
      const recent = history.slice(-6);
      const last = recent[recent.length - 1];
      // Si la persona respondió, el turno normal ya se encarga; si el bot
      // mandó otro mensaje, ya insistió. En ambos casos no se repite.
      if (last && last.role === 'user') {
        logger.debug({ channelId }, 'Chequeo de conversación: la persona ya respondió');
        return;
      }
      const replyMessageId =
        typeof job.payload.replyMessageId === 'string' ? job.payload.replyMessageId : undefined;
      if (last && replyMessageId && last.role === 'assistant' && last.id !== replyMessageId) {
        logger.debug({ channelId }, 'Chequeo de conversación: ya hubo otro mensaje del bot');
        return;
      }
      const sourceMessageId =
        typeof job.payload.sourceMessageId === 'string' ? job.payload.sourceMessageId : undefined;
      if (sourceMessageId) {
        const latestHuman = [...recent].reverse().find((entry) => entry.role === 'user');
        if (latestHuman && latestHuman.id !== sourceMessageId) {
          logger.debug({ channelId }, 'Chequeo de conversación: hay un mensaje humano nuevo');
          return;
        }
      }
      const checkSettings = settings.get();
      const quiet = checkSettings.participation.quietHours;
      const lastHumanEntry = [...history].reverse().find((entry) => entry.role === 'user');
      const followUp = shouldRunConversationCheck(history, {
        isDM: typeof job.payload.guildId !== 'string' || job.payload.guildId.length === 0,
        quietHours:
          quiet.enabled &&
          isQuietNow(`${quiet.start}-${quiet.end}`, new Date(), quiet.timezone),
        closed: lastHumanEntry ? looksLikeConversationClosure(lastHumanEntry.content) : false,
        ...(typeof job.payload.pressure === 'number' ? { pressure: job.payload.pressure } : {}),
        ...(typeof job.payload.engagement === 'number'
          ? { engagement: job.payload.engagement }
          : {}),
      });
      if (!followUp.allowed) {
        metrics.counter('karakord_follow_up_blocked_total', {
          reason: followUp.reason,
          tool: 'conversation_check',
        });
        logger.debug(
          { channelId, reason: followUp.reason, notes: followUp.notes },
          'Chequeo de conversación: no se lanza el turno',
        );
        // Un chequeo demasiado pronto se reprograma una sola vez.
        if (
          followUp.reason === 'too_soon' &&
          followUp.earliestAt &&
          job.payload.followUpRescheduled !== true
        ) {
          jobs.add({
            type: 'agent.intent',
            runAt: followUp.earliestAt,
            payload: { ...job.payload, followUpRescheduled: true },
            key: `conversation-check-retry:${channelId}:${sourceMessageId ?? ''}`,
          });
        }
        return;
      }
      if (last && Date.now() - last.createdAt < 6 * 60_000) {
        logger.debug({ channelId }, 'Chequeo de conversación: todavía es muy pronto');
        return;
      }
    }
    const imageId =
      job.payload.imageReady === true && typeof job.payload.imageId === 'string'
        ? job.payload.imageId
        : undefined;
    if (imageId) {
      const delivered = await imageGeneration?.isDelivered(imageId).catch(() => false);
      if (delivered) {
        logger.debug({ imageId, jobId: job.id }, 'Aviso de dibujo omitido: ya se entregó');
        return;
      }
    }
    // `agent.run` no acepta señal: si el operador cancela, no se inicia un turno
    // nuevo, pero uno ya iniciado termina por su cuenta.
    if (signal.aborted) {
      logger.debug({ jobId: job.id }, 'Intento cancelado antes de llamar al agente');
      return;
    }
    try {
      await agent.run({
        type: 'scheduled',
        guildId: typeof job.payload.guildId === 'string' ? job.payload.guildId : undefined,
        channelId,
        userId: typeof job.payload.userId === 'string' ? job.payload.userId : undefined,
        goal: typeof job.payload.goal === 'string' ? job.payload.goal : 'retomar la conversación',
        reason: typeof job.payload.reason === 'string' ? job.payload.reason : undefined,
        ...(imageId ? { imageId } : {}),
      });
    } catch (error) {
      if (!imageId) throw error;
      logger.warn({ err: error, jobId: job.id, imageId }, 'Aviso de dibujo falló');
      // Un aviso de imagen puede fallar o expirar sin entregar. Se permite UN
      // reintento acotado, y solo si la imagen sigue sin entregarse. El error
      // se absorbe para que el scheduler no sume sus propios reintentos.
      const delivered = await imageGeneration?.isDelivered(imageId).catch(() => false);
      if (!delivered && job.payload.imageRetry !== true) {
        jobs.add({
          type: 'agent.intent',
          runAt: Date.now() + 120_000,
          payload: { ...job.payload, imageRetry: true },
          key: `image-ready-retry:${job.id}`,
        });
        metrics.counter('karakord_image_retry_total', { reason: 'intent_failed' });
        logger.info({ jobId: job.id, imageId }, 'Aviso de dibujo reprogramado una vez');
      }
    }
  }, {
    // Un intento normal puede enviar mensajes: si el proceso muere después de
    // enviar y antes de completar, no se repite. El aviso de imagen es seguro
    // de reintentar porque comprueba `isDelivered`.
    onInterrupted: (job) => (job.payload.imageReady === true ? 'retry' : 'fail'),
    // Más que el turno del agente (180 s) para no marcarlo `failed` mientras
    // el handler aún puede enviar.
    timeoutMs: 200_000,
  });

  const deps: HandlerDeps = {
    voiceLine: personaVoice,
    client,
    brain,
    judgeBrain,
    extractionBrain,
    bonds,
    memory,
    social,
    settings,
    cost,
    metrics,
    responder,
    agent,
    gifs,
    memes,
    reminders,
    logger,
    config,
    voice,
    stt,
    ffmpeg: config.voice.ffmpeg,
    scheduleReply: (input) => {
      jobs.add({
        type: 'human.reply',
        runAt: Date.now() + Math.max(0, input.delayMs),
        payload: {
          messageId: input.messageId,
          channelId: input.channelId,
          guildId: input.guildId,
          authorId: input.authorId,
          createdAt: input.createdAt,
          options: input.options,
          proactive: input.proactive === true,
        },
        key: `human-reply:${input.messageId}`,
      });
    },
    scheduleConversationCheck: (input) => {
      if (!settings.get().agent.followUps) return;
      jobs.add({
        type: 'agent.intent',
        runAt: input.at,
        payload: {
          guildId: input.guildId,
          channelId: input.channelId,
          userId: input.userId,
          goal:
            'Revisa la conversación: si la persona no respondió a tu último mensaje y la charla te interesa, decide ahora si insistir una vez con un mensaje breve que retome el tema o pregunte algo concreto. Si vas a insistir, manda el mensaje en este turno con send_message o reply_message; no programes otro chequeo ni otro schedule_intent. Un cierre juguetón o un cumplido no es un final definitivo: si la charla fue cálida, retómala por defecto. Si ya respondió, si hay un cierre claro o si ya insististe, no_action.',
          reason: 'chequeo de conversación',
          conversationCheck: true,
          replyMessageId: input.replyMessageId,
          sourceMessageId: input.messageId,
        },
        key: `conversation-check:${input.channelId}:${input.messageId}`,
      });
    },
  };

  scheduler.register('human.reply', async (job, signal) => {
    const messageId = String(job.payload.messageId ?? '');
    const channelId = String(job.payload.channelId ?? '');
    const createdAt = Number(job.payload.createdAt ?? 0);
    const options =
      job.payload.options && typeof job.payload.options === 'object'
        ? (job.payload.options as ResponseOptions)
        : {};
    if (!messageId || !channelId) return;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || !('messages' in channel)) return;
    const authorId = typeof job.payload.authorId === 'string' ? job.payload.authorId : '';
    if (!authorId) return;
    const guildId =
      typeof job.payload.guildId === 'string'
        ? job.payload.guildId
        : 'guildId' in channel && typeof channel.guildId === 'string'
          ? channel.guildId
          : undefined;
    const isDM = !guildId;
    const runtime = settings.get();
    const access = checkAccess(runtime, { isDM, guildId, userId: authorId });
    if (!access.allowed) {
      logger.debug({ messageId, reason: access.reason }, 'Respuesta tardía cancelada: sin acceso');
      memory.releaseClaim(messageId);
      return;
    }
    if (memory.getChannel(channelId)?.policy === 'off') {
      logger.debug({ messageId }, 'Respuesta tardía cancelada: canal desactivado');
      memory.releaseClaim(messageId);
      return;
    }
    if (
      runtime.participation.quietHours.enabled &&
      isQuietNow(
        `${runtime.participation.quietHours.start}-${runtime.participation.quietHours.end}`,
        new Date(),
        runtime.participation.quietHours.timezone,
      )
    ) {
      logger.debug({ messageId }, 'Respuesta tardía cancelada: horario silencioso');
      memory.releaseClaim(messageId);
      return;
    }
    if (cost.budgetExceeded()) {
      logger.debug({ messageId }, 'Respuesta tardía cancelada: presupuesto agotado');
      memory.releaseClaim(messageId);
      return;
    }
    const sinceCreated = memory.recentMessages(channelId, 8);
    if (sinceCreated.some((entry) => entry.role === 'user' && entry.createdAt > createdAt)) {
      logger.debug({ messageId }, 'Respuesta tardía cancelada: el usuario volvió a escribir');
      memory.releaseClaim(messageId);
      return;
    }
    const message = await channel.messages.fetch(messageId).catch(() => null);
    if (!message) {
      memory.releaseClaim(messageId);
      return;
    }
    // Última comprobación antes del efecto visible: si el operador canceló, no
    // se responde. La señal se revisa lo más tarde posible para no enviar.
    if (signal.aborted) {
      logger.debug({ messageId }, 'Respuesta tardía cancelada antes de responder');
      memory.releaseClaim(messageId);
      return;
    }
    const outcome = await responder.respond(message, 'reply', options);
    if (!outcome.sent) memory.releaseClaim(messageId);
    if (outcome.sent && job.payload.proactive === true) {
      memory.markChime(channelId);
    }
    if (outcome.sent && runtime.agent.enabled) {
      void agent
        .run({
          type: 'after_reply',
          guildId,
          channelId,
          userId: authorId,
          messageId,
          actions: outcome.toolsUsed,
        })
        .catch((error: unknown) => {
          logger.debug({ err: error, messageId }, 'Agente: turno tras respuesta tardía falló');
        });
    }
  }, {
    // La respuesta tardía envía un mensaje: repetirla tras una interrupción
    // podría duplicarlo. Queda `failed` y el operador decide.
    onInterrupted: 'fail',
  });

  const initiative = createInitiativeRuntime({
    client,
    social,
    memory,
    settings,
    brain,
    cost,
    logger,
    metrics,
  });

  const socialRuntime = createSocialRuntime({
    client,
    memory,
    social,
    settings,
    logger,
    metrics,
    botId: config.discord.clientId,
    onEditedMessage: async (message) => {
      await handleMessageCreate(message, deps, { force: true });
    },
    onMemberJoin: async (event) => {
      await initiative.welcome(event).catch((error: unknown) => {
        logger.warn({ err: error, userId: event.userId }, 'No se pudo dar la bienvenida');
      });
    },
  });

  const catchUp = new CatchUpService({
    client,
    social,
    settings,
    logger,
    metrics,
    // Si el env falta o viene vacío, CatchUpService usa client.user.id en
    // tiempo de ejecución (ya logueado), no un string vacío que lo desactiva.
    botId: config.discord.clientId?.trim() || undefined,
    botNames: [settings.get().identity.name, settings.get().identity.nickname].filter(
      (name): name is string => Boolean(name),
    ),
    processMessage: async (message) => {
      await handleMessageCreate(message, deps, { force: true });
    },
  });
  deps.typingTracker = socialRuntime.typing;
  deps.bursts = new BurstCoordinator((key) => {
    const separator = key.lastIndexOf(':');
    const channelId = key.slice(0, separator);
    const userId = key.slice(separator + 1);
    return socialRuntime.typing.isTyping(userId, channelId);
  });

  const dashboard = config.dashboard.enabled
    ? await createDashboard({
        config,
        db,
        memory,
        settings,
        brain,
        judgeBrain,
        cost,
        metrics,
        logger,
        health,
        capabilities,
        selfPresentation,
        summaries,
        tts,
        voice,
        secrets,
        client,
        scheduler,
        ...(imageGeneration ? { image: imageGeneration } : {}),
        knowledge,
        invalidateBrain: () => {
          for (const router of roleRouters) router.invalidate();
        },
        startedAt,
        version: VERSION,
      })
    : null;
  if (dashboard) {
    await dashboard.start();
  }

  // El prompt del dibujo lo escribe el modelo con visión, mirando las
  // referencias reales del estilo.
  imageHooks.composePrompt = (request, references, options) =>
    composeImagePrompt({
      brain,
      logger,
      request,
      references,
      styleHint: config.image.stylePrompt,
      subjectReference: options.subjectReference,
      styleOnly: options.styleOnly,
    });
  // Solo se usa si el proveedor rechaza la foto de la persona: la describe y
  // el dibujo se rehace solo con texto, conservando su apariencia y su pose.
  imageHooks.describeReferences = (references, options) =>
    describeReferenceAppearance({
      brain,
      logger,
      references,
      omitClothing: options.omitClothing,
      includeScene: options.includeScene,
    });

  const presence = new PresenceService(client, settings, logger, metrics, () => {
    const guildId = client.guilds.cache.first()?.id;
    return guildId ? memory.getMood(guildId) : null;
  });
  presenceRef = presence;

  // Presencia «trabajando en algo» mientras la GPU dibuja, y aviso al agente
  // cuando un dibujo termina para que decida cuándo entregarlo.
  imageHooks.onBusyChange = (busy, label) => presence.setBusy(busy, label);
  imageHooks.onJobSettled = (job) => {
    // Diario propio: solo lo que pasó en un servidor, nunca lo de un MD.
    const life = settings.get().humanity.life;
    if (job.status === 'done' && job.guildId && life.enabled && life.routine) {
      journal.record({
        kind: 'drawing',
        summary: `Hice un dibujo: ${job.prompt.slice(0, 100)}`,
        guildId: job.guildId,
      });
    }
    // Los encargos autoentregables del owner se entregan solos: no
    // dependemos de que el modelo de texto decida enviarlos.
    if (job.autoDeliver && job.status === 'done' && job.result) {
      const result = job.result;
      const target = job.guildId ? `channel:${job.channelId}` : `dm:${job.requestedBy}`;
      // Si su propia revisión dice que no coincide con lo que pidió, no se
      // entrega a ciegas: se le avisa para que lo mire y ofrezca corregirlo.
      if (result.verification && result.verification.ok === false) {
        logger.warn(
          { jobId: job.id, imageId: result.id, problems: result.verification.problems },
          'Dibujo retenido: no coincide con el encargo',
        );
        imageGeneration?.releaseDelivery(result.id, target);
        jobs.add({
          type: 'agent.intent',
          runAt: Date.now(),
          payload: {
            imageReady: true,
            imageId: result.id,
            channelId: job.channelId,
            ...(job.guildId ? { guildId: job.guildId } : {}),
            userId: job.requestedBy,
            goal:
              'El dibujo que acabas de hacer no coincide con lo que pidieron: ' +
              (result.verification.problems ?? 'revisa la escena y los personajes') +
              '. Míralo, dile qué salió distinto y ofrécele corregirlo.',
            reason: 'revisar el dibujo antes de entregarlo',
          },
        });
        return;
      }
      // Un dibujo plano (negro/blanco) suele ser un placeholder censurado.
      try {
        if (statSync(result.path).size < 12_000) {
          logger.warn(
            { jobId: job.id, imageId: result.id, bytes: statSync(result.path).size },
            'Dibujo descartado: imagen vacía o censurada',
          );
          imageGeneration?.releaseDelivery(result.id, target);
          return;
        }
      } catch {
        // si no se puede leer el archivo, se deja que el envío falle con su error
      }
      void (async () => {
        try {
          if (job.guildId && settings.get().access.mediaBlockedGuilds.includes(job.guildId)) {
            logger.info({ jobId: job.id }, 'Dibujo automático omitido: servidor sin medios');
            return;
          }
          // Reserva atómica: si otro camino (o un reintento) ya lo entregó o
          // lo está entregando al mismo destino, no se publica dos veces.
          const claimed = (await imageGeneration?.claimDelivery(result.id, target)) ?? true;
          if (!claimed) {
            logger.debug({ jobId: job.id, imageId: result.id }, 'Dibujo ya entregado o en curso');
            return;
          }
          // La entrega es directa (sin turno de modelo): el aviso lo escribe la
          // persona con su voz. Una corrección recién pedida conserva el texto.
          const recentRequest = memory
            .recentMessages(job.channelId, 6)
            .some(
              (entry) =>
                entry.role === 'user' && Date.now() - entry.createdAt < 30 * 60_000,
            );
          // Siempre en su voz: el texto fijo delataba que no era ella.
          void recentRequest;
          const captionFallback = result.corrections > 0 ? 'Corregí el dibujo.' : 'Te hice un dibujo.';
          // En un canal NSFW la imagen va sola, sin pie de texto.
          const deliveryChannel = job.guildId
            ? await client.channels.fetch(job.channelId).catch(() => null)
            : null;
          const silentNsfw =
            Boolean(job.guildId) &&
            typeof (deliveryChannel as { nsfw?: boolean } | null)?.nsfw === 'boolean' &&
            (deliveryChannel as { nsfw?: boolean }).nsfw === true;
          const spoken = silentNsfw ? null : await personaVoice.say({
                situation:
                  result.corrections > 0
                    ? 'Acabas de terminar de corregir un dibujo; el resultado salió bien y lo entregas ahora. No hubo error.'
                    : 'Acabas de terminar un dibujo; el resultado salió bien y lo entregas ahora. No hubo error.',
                facts: {
                  dibujo: result.prompt.slice(0, 200),
                  estado: 'listo y entregado',
                  ...(job.guildId ? {} : { por_privado: 'sí' }),
                },
                fallback: captionFallback,
                channelId: job.channelId,
                ...(job.guildId ? { guildId: job.guildId } : {}),
              });
          // Nada de directivas internas visibles en la entrega automática.
          const rawCaption = stripResidualDirectives(spoken ?? '') || captionFallback;
          // El historial puede empujar al modelo a repetir un fallo anterior.
          // Si pasa, el pie neutro evita decir «el filtro la tumbó» junto a una
          // imagen que sí se generó y se está entregando.
          const caption = mentionsDeliveryFailure(rawCaption)
            ? captionFallback
            : rawCaption;
          if (caption !== rawCaption) {
            logger.debug(
              { jobId: job.id, imageId: result.id },
              'Aviso de entrega reemplazado: hablaba de filtros o fallos',
            );
          }
          const payload = silentNsfw
            ? { files: [result.path] }
            : { content: caption, files: [result.path] };
          let sent: { id: string } | null = null;
          try {
            if (job.guildId) {
              const channel = deliveryChannel;
              // Un dibujo adulto solo se publica en un canal autorizado y 18+.
              if (channel && 'send' in channel && result.nsfw) {
                const issue = nsfwDeliveryIssue({
                  isDm: false,
                  channelId: channel.id,
                  channelIsNsfw:
                    typeof (channel as { nsfw?: boolean }).nsfw === 'boolean'
                      ? (channel as { nsfw?: boolean }).nsfw
                      : undefined,
                  nsfwChannels: settings.get().access.nsfwChannels ?? [],
                });
                if (issue) {
                  logger.warn(
                    { jobId: job.id, imageId: result.id, channelId: channel.id, issue },
                    'Dibujo adulto no entregado: canal no autorizado',
                  );
                  imageGeneration?.releaseDelivery(result.id, target);
                  return;
                }
              }
              if (channel && 'send' in channel) {
                // El aviso también se siente escrito: typing y una pausa.
                if ('sendTyping' in channel) await channel.sendTyping().catch(() => {});
                await new Promise((resolve) =>
                  setTimeout(resolve, 500 + Math.min(1400, caption.length * 25)),
                );
                sent = await channel.send(payload).catch(() => null);
              }
            } else {
              const user = await client.users.fetch(job.requestedBy).catch(() => null);
              if (user) sent = await user.send(payload).catch(() => null);
            }
          } catch (error) {
            imageGeneration?.releaseDelivery(result.id, target);
            throw error;
          }
          if (!sent) {
            imageGeneration?.releaseDelivery(result.id, target);
            logger.warn({ jobId: job.id }, 'No se pudo entregar el dibujo automático');
            return;
          }
          await imageGeneration?.markDelivered(result.id, target);
          // Queda en el historial: así recuerda qué te dibujó.
          memory.recordMessage({
            id: sent.id,
            channelId: job.channelId,
            ...(job.guildId ? { guildId: job.guildId } : {}),
            userId: client.user?.id ?? 'bot',
            ...(client.user?.username ? { authorName: client.user.username } : {}),
            role: 'assistant',
            content: `[Te envié un dibujo: ${result.prompt.slice(0, 160)}]`,
            isDm: !job.guildId,
            surface: job.guildId ? 'text' : 'dm',
          });
          logger.info({ jobId: job.id, imageId: result.id }, 'Dibujo entregado automáticamente');
        } catch (error) {
          imageGeneration?.releaseDelivery(result.id, target);
          logger.warn({ err: error, jobId: job.id }, 'Fallo la entrega automática del dibujo');
        }
      })();
      return;
    }
    const result = job.status === 'done' ? job.result : undefined;
    // El error crudo del proveedor no se le pasa al agente: lo usaría para
    // narrar filtros, reintentos y «grietas» en vez de cerrar la conversación.
    const notice = imageJobNotice(job);
    void (async () => {
      // Si otro camino ya entregó la imagen, el aviso sobra (y provocaría un
      // segundo envío). Solo se consulta cuando hay imagen.
      if (result && (await imageGeneration?.isDelivered(result.id).catch(() => false))) {
        logger.debug({ jobId: job.id, imageId: result.id }, 'Dibujo ya entregado; no se avisa');
        return;
      }
      jobs.add({
        type: 'agent.intent',
        runAt: Date.now() + 1_000,
        payload: {
          ...(job.guildId ? { guildId: job.guildId } : {}),
          channelId: job.channelId,
          userId: job.requestedBy,
          ...(result ? { imageId: result.id, imageReady: true } : {}),
          goal: notice.goal,
          reason: notice.reason,
        },
        key: `image-ready:${job.id}`,
      });
    })();
  };
  const timers: Stoppable[] = [];

  // El scheduler, los backups y el mantenimiento no dependen de que Discord
  // conecte: en modo configuración el operador necesita que la base, los
  // backups y el health sigan vivos. Los jobs que sí requieren Discord quedan
  // pending gracias al gate `canRun`.
  scheduler.start();
  timers.push(
    scheduleDailyAdaptive(
      () => settings.get().summary.hour,
      memory.timezone,
      async () => {
        const episodes = await summaries.runDaily();
        logger.info({ episodes: episodes.length }, 'Resumen diario completado');
        // Consolidación: lo que no se refuerza pierde fuerza y lo que queda
        // sin sustancia se archiva. Nunca toca lo que dijo el usuario.
        const consolidated = consolidateMemory(db);
        logger.info(consolidated, 'Consolidación de memoria');
      },
    ),
    // Hilos propios: si a Neisa le quedó algo pendiente con alguien, la
    // iniciativa lo retoma cuando vence, sin que nadie se lo pida.
    scheduleInterval(30 * 60_000, async () => {
      try {
        for (const thread of memory.dueThreads(Date.now(), 3)) {
          memory.closeThread(thread.id);
          if (!thread.channelId) continue;
          jobs.add({
            type: 'agent.intent',
            runAt: Date.now() + 1_000,
            payload: {
              guildId: thread.guildId,
              channelId: thread.channelId,
              ...(thread.userId ? { userId: thread.userId } : {}),
              goal: `Tienes un hilo pendiente que apuntaste tú: "${thread.text}". Si es buen momento, retómalo con naturalidad; si no viene al caso, no fuerces nada.`,
              reason: 'hilo pendiente',
            },
            key: `thread:${thread.id}`,
          });
        }
      } catch (error) {
        logger.debug({ err: error }, 'Fallo al retomar hilos pendientes');
      }
    }),
    // Resumen rodante: mantiene fresco el contexto de los canales con actividad
    // sin esperar al resumen diario, para no perder nada de lo hablado.
    scheduleInterval(15 * 60_000, async () => {
      try {
        const updated = await summaries.rollupRecent();
        if (updated > 0) logger.debug({ updated }, 'Resúmenes rodantes actualizados');
      } catch (error) {
        logger.debug({ err: error }, 'Fallo el resumen rodante');
      }
    }),
    scheduleDailyAdaptive(
      () => 4,
      memory.timezone,
      async () => {
        bonds.decay(1);
        activities.closeExpired();
        journal.prune(60);
        selfMemory.prune();
        const facts = memory.consolidateFacts();
        const pruned = memory.prune(settings.get().memory.retentionDays);
        const cached = await tts.cleanup();
        const voiceFiles = await voice.cleanupMedia();
        const relationships = social.decayRelationships(1);
        dashboard?.auth.cleanup();
        logger.info({ facts, pruned, cached, voiceFiles, relationships }, 'Mantenimiento diario');
      },
    ),
    scheduleDailyAdaptive(
      () => 3,
      memory.timezone,
      async () => {
        const path = await backupDatabase(db, config.backupDir, config.backupKeep);
        logger.info({ path }, 'Backup diario completado');
      },
    ),
    scheduleInterval(5 * 60_000, async () => {
      const snapshot = await health.check();
      if (!snapshot.ok) logger.warn({ checks: snapshot.checks }, 'Healthcheck degradado');
    }),
  );

  let proactiveGuildIndex = 0;

  client.once('ready', (readyClient) => {
    logger.info(
      { user: readyClient.user.tag, guilds: readyClient.guilds.cache.size, version: VERSION },
      'KaraKord conectado',
    );
    presence.start();
    const catchUpTimer = setTimeout(() => {
      void catchUp
        .run()
        .catch((error: unknown) => logger.warn({ err: error }, 'Fallo el catch-up inicial'));
    }, 10_000);
    catchUpTimer.unref?.();
    for (const guild of readyClient.guilds.cache.values()) {
      memory.upsertGuild(guild.id, guild.name, guild.iconURL({ size: 128 }), guild.memberCount);
    }
    // El apodo se restaura por servidor: si ella eligió uno en un guild, ese
    // manda sobre el global. Antes se aplicaba el global en todos y el
    // reinicio le borraba lo que había elegido.
    const identity = settings.get().identity;
    const access = settings.get().access;
    const nickIds =
      access.guildPolicy === 'whitelist'
        ? access.guildWhitelist
        : [...readyClient.guilds.cache.keys()];
    const nickGroups = new Map<string, string[]>();
    for (const id of nickIds) {
      const nick = memory.getGuildPersona(id)?.nickname ?? identity.nickname ?? '';
      if (!nick) continue;
      const list = nickGroups.get(nick) ?? [];
      list.push(id);
      nickGroups.set(nick, list);
    }
    if (nickGroups.size > 0) {
      void Promise.all(
        [...nickGroups].map(([nick, list]) => applyNickname(client, list, nick)),
      ).then((grouped) => {
        const failed = grouped.flat().filter((result) => !result.ok);
        if (failed.length > 0) logger.warn({ failed }, 'No se pudo aplicar el apodo en algunos guilds');
      });
    }
    let lastDmPulseAt = 0;
    let dmTick = 0;

    /** Pulso de iniciativa en un MD ya abierto con alguien autorizado. */
    const runDmPulse = async (runtime: ReturnType<typeof settings.get>): Promise<boolean> => {
      if (!runtime.humanity.enabled || runtime.behavior.paused) return false;
      if (!runtime.humanity.initiative.enabled || !runtime.humanity.initiative.dmEnabled) return false;
      const nowMs = Date.now();
      if (nowMs - lastDmPulseAt < 45 * 60_000) return false;
      const botId = readyClient.user?.id;
      if (!botId) return false;
      // No insistas con quien ya recibió una iniciativa en las últimas 12 h.
      const blocked = new Set(
        social
          .initiativesSince(nowMs - 12 * 3_600_000)
          .filter((entry) => entry.status === 'sent' && entry.userId && entry.kind.startsWith('agent.'))
          .map((entry) => entry.userId as string),
      );
      const candidate = memory.listDmConversations(botId, 25).find((conversation) => {
        if (!conversation.partnerId) return false;
        if (!isDmAllowed(runtime.access, conversation.partnerId)) return false;
        if (!social.canProactive(conversation.partnerId, '')) return false;
        const age = nowMs - conversation.lastAt;
        if (age < 90 * 60_000) return false; // charla reciente: no interrumpas
        if (age > 5 * 86_400_000) return false; // demasiado frío para retomar
        if (blocked.has(conversation.partnerId)) return false;
        // Si la última palabra fue suya, deja pasar más tiempo antes de insistir.
        return conversation.lastRole === 'user' || age > 20 * 3_600_000;
      });
      if (!candidate) return false;
      lastDmPulseAt = nowMs;
      const who = candidate.partnerName
        ? `${candidate.partnerName} (${candidate.partnerId})`
        : candidate.partnerId;
      await agent
        .run({
          type: 'scheduled',
          channelId: candidate.channelId,
          userId: candidate.partnerId,
          autonomous: true,
          goal:
            `Estás en un MD con ${who}. Tienes la oportunidad de retomar o continuar la conversación en privado, como harías en un canal. Mira el historial reciente y la memoria de esa persona. Si quedó un tema abierto o alguien dijo que seguían al rato, retomalo con naturalidad. Si tú hablaste al final y la persona no respondió, decide si insistir una vez con un mensaje breve; un cierre juguetón no es un final definitivo, pero no insistas si el silencio es natural. Puedes escribir con send_message (userId o el canal actual), mandar 2-3 mensajes seguidos con send_consecutive, o programar otro momento con schedule_intent. Si algo te recordó a esa persona, puedes anotarlo con note_thought. No inventes datos ni anécdotas para tener algo que decir. Si no hay nada valioso que aportar, usa no_action; no repitas ni interrumpas.`,
          reason: 'pulso de iniciativa (MD)',
        })
        .catch((error: unknown) => {
          logger.debug({ err: error, channelId: candidate.channelId }, 'Pulso de iniciativa por MD falló');
        });
      return true;
    };

    const runProactiveTick = async (): Promise<void> => {
      const runtime = settings.get();
      if (
        runtime.behavior.paused ||
        !runtime.humanity.enabled ||
        !runtime.agent.enabled ||
        !runtime.agent.autonomy ||
        !runtime.humanity.initiative.enabled
      ) {
        return;
      }
      const access = runtime.access;
      // Cada tres pulsos, dale prioridad a los MD para que no se queden
      // siempre detrás de los servidores con actividad.
      dmTick += 1;
      if (dmTick % 3 === 0 && (await runDmPulse(runtime))) return;
      const guilds = [...readyClient.guilds.cache.values()].filter((guild) =>
        isGuildAllowed(access, guild.id),
      );
      if (guilds.length === 0) return;
      // Rota el punto de partida, pero busca en todos los guilds hasta
      // encontrar uno con actividad humana reciente. No queremos que un
      // servidor inactivo consuma el turno de iniciativa.
      let guild: (typeof guilds)[number] | undefined;
      let candidate: ReturnType<typeof findProactiveChannel> = null;
      for (let offset = 0; offset < guilds.length; offset += 1) {
        const current = guilds[(proactiveGuildIndex + offset) % guilds.length];
        const found = findProactiveChannel(memory, current.id, {
          ...(readyClient.user?.id ? { botId: readyClient.user.id } : {}),
          names: [settings.get().identity.name, settings.get().identity.nickname ?? ''].filter(Boolean),
        });
        if (!found) continue;
        // En un canal, retomar una conversación abierta no es contacto frío:
        // el agente decide con el contexto. El consentimiento proactivo se
        // sigue exigiendo para MD; `agent.followUps` es el interruptor.
        if (!runtime.agent.followUps) continue;
        guild = current;
        candidate = found;
        break;
      }
      proactiveGuildIndex += 1;
      if (!guild || !candidate) {
        await runDmPulse(runtime);
        return;
      }
      await agent.run({
        type: 'scheduled',
        guildId: guild.id,
        channelId: candidate.channelId,
        userId: candidate.userId,
        autonomous: true,
        goal:
          'Tienes la oportunidad de tomar la iniciativa. Revisa la conversación reciente, la memoria y quién está en voz. Decide con criterio si quieres iniciar o continuar una conversación, en texto o en voz. Si quedó un tema abierto o alguien dijo que seguían al rato, retomalo; puedes citar el mensaje original o mencionar a la persona si aclara el contexto. Si tú hablaste al final y la persona no respondió, decide si insistir una vez con un mensaje breve; un cierre juguetón no es un final definitivo, pero no insistas si el silencio es natural. Puedes usar send_message, send_consecutive, reply_message, voice_join, voice_speak, voice_listen, list_voice, voice_status o schedule_intent. Si hace tiempo que no revisas tu estado, consulta get_human_state o get_human_report, actualiza tu energía con set_energy y guarda una reflexión breve con save_reflection. Si algo te recordó a alguien, usa note_thought o recall_moments para tener un motivo real. Solo retoma un tema si quedó una pregunta o un pendiente real para ti; no revivas una charla de hace horas solo para opinar otra vez. No inventes datos, cifras ni anécdotas para tener algo que decir. Si no hay algo valioso que aportar, usa no_action; no interrumpas ni repitas.',
        reason: 'pulso de iniciativa',
      }).catch((error: unknown) => {
        logger.debug({ err: error, guildId: guild.id }, 'Pulso de iniciativa falló');
      });
    };

    timers.push(
      // Pulso de iniciativa: el agente decide si vale la pena iniciar o
      // continuar una conversación, en texto o voz. No hay guiones ni frases
      // predefinidas; solo contexto y herramientas.
      scheduleInterval(15 * 60_000, runProactiveTick),
      // Iniciativa social clásica: cumpleaños, seguimientos, saludos y
      // recordatorios de eventos. El servicio aplica sus propios límites,
      // cooldowns y horas de silencio.
      scheduleInterval(30 * 60_000, async () => {
        if (settings.get().behavior.paused) return;
        await initiative.runAll();
      }),
    );
    // Autoexpresión: cada tanto revisa cómo se siente y decide si quiere cambiar
    // su estatus, su foto o su banner. Puede no hacer nada, y casi siempre no lo hace.
    const runSelfExpressionTick = async (): Promise<void> => {
      const runtime = settings.get();
      const expression = runtime.presence.selfExpression;
      if (
        runtime.behavior.paused ||
        !runtime.humanity.enabled ||
        !runtime.agent.enabled ||
        !expression.enabled ||
        !expression.autonomous
      ) {
        return;
      }
      await agent
        .run({
          type: 'scheduled',
          autonomous: true,
          goal:
            'Momento tranquilo para ti. Mira cómo te sientes ahora (get_mood o get_human_state), la hora que es y cómo ha ido el día, y consulta my_profile para ver cómo te presentas. Decide por gusto propio si tu estatus sigue siendo cierto: si ya no lo es, cámbialo con set_status por algo que cuente tu momento real (puede ser una frase corta, un estado o una actividad). Si hace tiempo que no cambias tu foto o tu banner y alguna de las imágenes de tus opciones te apetece de verdad, puedes cambiarla con set_profile_image; si ninguna te convence, no cambies nada. La mayoría de las veces lo correcto es no tocar nada: usa no_action. No escribas mensajes a nadie en este turno y no inventes cosas que no hiciste.',
          reason: 'autoexpresión',
        })
        .catch((error: unknown) => {
          logger.debug({ err: error }, 'Pulso de autoexpresión falló');
        });
    };
    timers.push(scheduleInterval(3 * 60 * 60_000, runSelfExpressionTick));
    const firstProactiveTick = setTimeout(() => void runProactiveTick(), 60_000);
    firstProactiveTick.unref?.();
    const firstInitiativeTick = setTimeout(
      () => {
        if (settings.get().behavior.paused) return;
        void initiative.runAll().catch((error: unknown) =>
          logger.warn({ err: error }, 'Fallo la iniciativa social inicial'),
        );
      },
      120_000,
    );
    firstInitiativeTick.unref?.();
  });

  client.on('messageCreate', (message) => {
    void handleMessageCreate(message, deps).catch((error) => {
      logger.error({ err: error, messageId: message.id }, 'Error no controlado en messageCreate');
    });
  });

  /**
   * Discord no reenvía lo que llegó mientras el proceso estaba reiniciando.
   * Al arrancar se revisan los MD de la whitelist y se reprocesan los mensajes
   * recientes que quedaron sin respuesta. Solo los de los últimos 15 minutos y
   * posteriores a la última respuesta del bot, para no repetir conversaciones.
   */
  const catchUpMissedMessages = async (): Promise<void> => {
    const access = settings.get().access;
    const cutoff = Date.now() - 30 * 60_000;
    for (const userId of access.dmWhitelist) {
      try {
        const user = await client.users.fetch(userId).catch(() => null);
        if (!user) continue;
        const dm = await user.createDM();
        const fetched = await dm.messages.fetch({ limit: 12 });
        const known = memory.recentMessages(dm.id, 50);
        const ids = new Set(known.map((entry) => entry.id));
        const lastBotAt = known
          .filter((entry) => entry.role === 'assistant')
          .reduce((max, entry) => Math.max(max, entry.createdAt), 0);
        const pending = [...fetched.values()]
          .filter(
            (message) =>
              !message.author.bot &&
              message.createdTimestamp > cutoff &&
              message.createdTimestamp > lastBotAt &&
              !ids.has(message.id),
          )
          .sort((a, b) => a.createdTimestamp - b.createdTimestamp);
        for (const message of pending) {
          logger.info(
            { messageId: message.id, channelId: dm.id, userId },
            'Mensaje perdido durante un reinicio: se reprocesa',
          );
          await handleMessageCreate(message, deps);
        }
      } catch (error) {
        logger.warn({ err: error, userId }, 'No se pudieron revisar los mensajes perdidos');
      }
    }
  };
  client.once('ready', () => {
    void catchUpMissedMessages().catch((error) => {
      logger.warn({ err: error }, 'Fallo la recuperación de mensajes perdidos');
    });
  });
  client.on('interactionCreate', (interaction) => {
    if (!interaction.isButton()) return;
    void handleDmApprovalButton(
      interaction,
      { client, memory, logger },
      settings.get().access.ownerUsers.length > 0
        ? settings.get().access.ownerUsers
        : settings.get().access.adminUsers,
    ).catch((error) => {
      logger.warn({ err: error }, 'Error en interacción de aprobación de MD');
    });
  });
  client.on('messageUpdate', (oldMessage, newMessage) => {
    void socialRuntime.handlers.messageUpdate(oldMessage, newMessage).catch((error) => {
      logger.warn({ err: error }, 'Error en messageUpdate');
    });
  });
  client.on('messageDelete', (message) => {
    void socialRuntime.handlers.messageDelete(message).catch((error) => {
      logger.warn({ err: error }, 'Error en messageDelete');
    });
  });
  client.on('messageReactionAdd', (reaction, user, details) => {
    void socialRuntime.handlers.messageReactionAdd(reaction, user, details).catch((error) => {
      logger.warn({ err: error }, 'Error en messageReactionAdd');
    });
  });
  client.on('messageReactionRemove', (reaction, user, details) => {
    void socialRuntime.handlers.messageReactionRemove(reaction, user, details).catch((error) => {
      logger.warn({ err: error }, 'Error en messageReactionRemove');
    });
  });
  client.on('guildMemberAdd', (member) => {
    void socialRuntime.handlers.guildMemberAdd(member).catch((error) => {
      logger.warn({ err: error }, 'Error en guildMemberAdd');
    });
  });
  client.on('guildMemberRemove', (member) => {
    void socialRuntime.handlers.guildMemberRemove(member).catch((error) => {
      logger.warn({ err: error }, 'Error en guildMemberRemove');
    });
  });
  client.on('typingStart', (typing) => {
    void socialRuntime.handlers.typingStart(typing).catch((error) => {
      logger.warn({ err: error }, 'Error en typingStart');
    });
  });
  client.on('scheduledEventCreate', (event) => {
    void socialRuntime.handlers.scheduledEventCreate(event).catch((error) => {
      logger.warn({ err: error }, 'Error en scheduledEventCreate');
    });
  });
  client.on('scheduledEventUpdate', (oldEvent, newEvent) => {
    void socialRuntime.handlers.scheduledEventUpdate(oldEvent, newEvent).catch((error) => {
      logger.warn({ err: error }, 'Error en scheduledEventUpdate');
    });
  });
  client.on('scheduledEventDelete', (event) => {
    void socialRuntime.handlers.scheduledEventDelete(event).catch((error) => {
      logger.warn({ err: error }, 'Error en scheduledEventDelete');
    });
  });
  client.on('voiceStateUpdate', (oldState, newState) => {
    void voice.onVoiceStateUpdate(oldState, newState).catch((error) => {
      logger.warn({ err: error }, 'Error en voiceStateUpdate');
    });
  });
  client.on('error', (error) => logger.error({ err: error }, 'Error de Discord'));
  client.on('warn', (message) => logger.warn({ message }, 'Aviso de Discord'));
  client.on('shardDisconnect', (event, shardId) =>
    logger.warn({ shardId, code: event.code, reason: event.reason }, 'Shard desconectado'),
  );
  client.on('shardReconnect', (shardId) => logger.info({ shardId }, 'Shard reconectando'));
  client.on('shardError', (error, shardId) => logger.error({ err: error, shardId }, 'Error de shard'));

  let shuttingDown = false;
  const shutdown = async (signal: string, exitCode = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Apagando KaraKord');
    // No cortar una respuesta a medio enviar: un despliegue no debe comerse
    // el mensaje que el modelo ya generó.
    const pending = inflightCount();
    const pendingBursts = deps.bursts?.hasPending() ?? false;
    if (pending > 0 || pendingBursts) {
      logger.info({ pending, pendingBursts }, 'Esperando respuestas en curso antes de apagar');
      // La gracia externa (systemd/Docker) es de 45 s. El presupuesto interno
      // deja margen: 15 s de respuestas + 3 s de drenaje del scheduler.
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        if (inflightCount() === 0 && !(deps.bursts?.hasPending() ?? false)) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const remaining = inflightCount();
      const remainingBursts = deps.bursts?.hasPending() ?? false;
      if (remaining > 0 || remainingBursts) {
        logger.warn(
          { pending: remaining, pendingBursts: remainingBursts },
          'Se agotó la espera de apagado',
        );
      }
    }
    presence.stop();
    const stopped = await scheduler.stop({ timeoutMs: 3_000 });
    for (const timer of timers) timer.stop();
    await voice.leaveAll().catch(() => undefined);
    await dashboard?.stop().catch(() => undefined);
    client.destroy();
    if (stopped.forced) {
      logger.warn(
        { remaining: stopped.remaining },
        'Cierre forzado con jobs en vuelo; se cierra SQLite igualmente antes de salir',
      );
    }
    // SQLite se cierra siempre: es idempotente y el proceso va a terminar en
    // ~100 ms; dejar el descriptor abierto no protege a nadie.
    try {
      db.close();
    } catch (error) {
      logger.warn({ err: error }, 'No se pudo cerrar SQLite al apagar');
    }
    // Sin `unref`: el temporizador garantiza que el proceso termina aunque
    // quede algún handle residual (un `exit` que no se ejecuta sí colgaría).
    setTimeout(() => process.exit(exitCode), 100);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    metrics.counter('karakord_process_errors_total', { kind: 'unhandled_rejection' });
    logger.error({ err: reason }, 'Promesa rechazada sin manejar');
  });
  process.on('uncaughtException', (error) => {
    metrics.counter('karakord_process_errors_total', { kind: 'uncaught_exception' });
    logger.fatal({ err: error }, 'Excepción no controlada; apagando de forma ordenada');
    void shutdown('uncaughtException', 1);
  });

  if (discordToken) {
    try {
      await client.login(discordToken);
    } catch (error) {
      if (!config.dashboard.enabled) throw error;
      logger.error(
        { err: error },
        'No se pudo conectar a Discord; el dashboard queda disponible para corregir la conexión y reiniciar',
      );
    }
  } else {
    logger.info('Dashboard en modo configuracion: sin conexion a Discord');
  }
}

main().catch((error) => {
  logger.fatal({ err: error }, 'No se pudo arrancar KaraKord');
  setTimeout(() => process.exit(1), 100);
});

/**
 * Elige el chat con más pendiente para el pulso de iniciativa: alguien le habló
 * y no contestó, hay una pregunta abierta, etc. Si ninguno lo merece devuelve
 * null y el pulso no escribe a nadie.
 */
function findProactiveChannel(
  memory: MemoryStore,
  guildId: string,
  identity: { botId?: string; names: string[] },
): { channelId: string; userId: string; reasons: string[] } | null {
  const now = Date.now();
  const channels = memory
    .listChannels(40, guildId)
    .filter((channel) => channel.policy !== 'off')
    .map((channel) => ({
      channelId: channel.id,
      messages: memory.recentMessages(channel.id, 20).map((entry) => ({
        id: entry.id,
        userId: entry.userId,
        role: entry.role,
        content: entry.content,
        createdAt: entry.createdAt,
        ...(entry.replyToId ? { replyToId: entry.replyToId } : {}),
      })),
    }));
  const best = pickPendingChat(channels, identity, now);
  return best ? { channelId: best.channelId, userId: best.userId, reasons: best.reasons } : null;
}
