import { createRequire } from 'node:module';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ChannelType,
  PermissionFlagsBits,
  Routes,
  type Client,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type Message,
} from 'discord.js';
import {
  AudioPlayerStatus,
  EndBehaviorType,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  type AudioPlayer,
  type DiscordGatewayAdapterCreator,
  type VoiceConnection,
} from '@discordjs/voice';
import {
  BrainError,
  type Brain,
  type BrainReply,
  type ChatContentPart,
  type ChatMessage,
  type ChatRequest,
} from '../brain/types.js';
import { buildDiscordMessages, formatClock } from '../brain/context.js';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { MemoryStore, VoiceCallRecord } from '../memory/store.js';
import { buildAuthorContext } from '../memory/authorContext.js';
import { buildPersonalContext } from '../memory/personalContext.js';
import { extractFacts } from '../memory/facts.js';
import { buildGuildContext } from '../memory/guildContext.js';
import type { SocialMemory } from '../memory/social.js';
import type { HumanStateService } from '../human/state.js';
import type { CostService } from '../observability/cost.js';
import type { Metrics } from '../observability/metrics.js';
import type { SettingsService, RuntimeSettings } from '../settings/service.js';
import { isDmAllowed, isGuildAllowed } from '../security/access.js';
import { offPolicyChannelIds } from '../security/visibility.js';
import { dayKey, isQuietNow, newId } from '../util/ids.js';
import { detectConversationMood, formatMood } from '../util/mood.js';
import { analyzeStyle, formatStyle } from '../util/style.js';
import { sha256, truncate } from '../util/text.js';
import { sleep, withTimeout } from '../util/async.js';
import { PcmAccumulator, computeRms, detectSpeech, preprocessPcm, shouldBargeIn, writeWav } from './audio.js';
import {
  formatCallMemory,
  type CallMemoryChannel,
  type CallMemoryEpisode,
  type CallMemoryFact,
  type CallMemoryMessage,
} from './callMemory.js';
import { detectSpeechSilero } from './sileroVad.js';
import { predictTurnComplete } from './smartTurn.js';
import { asksToRepeatQuery, isLikelyEcho } from './echo.js';
import { MusicLibrary } from './music.js';
import { runCommand } from './process.js';
import { detectStyle, type SpeechStyle } from './prosody.js';
import type { SttService } from './stt.js';
import { cleanKeyterms, isLikelyNoiseTranscript, mentionsBotName, type SttResult } from './stt.js';
import type { StreamingSttResult } from './streamingStt.js';
import {
  classifyUserUtterance,
  describeBotMood,
  isBackchannelTranscript,
} from './humanity.js';
import { planVoiceDelivery, type VoicePlan } from './delivery.js';
import {
  AsyncTextQueue,
  SpeechChunker,
  isRepeatedVoiceChunk,
  speakIncrementally,
  type IncrementalSpeechResult,
} from './stream.js';
import { VoiceTimeline } from './timeline.js';
import { planVoiceFloor, shouldSkipChainedReply } from './turnTaking.js';
import {
  expectsDirectMessage,
  shouldAcknowledgeDmInVoice,
  shouldBridgeDirectMessage,
} from './dmBridge.js';
import type { TtsService } from './tts.js';
import type { AgentToolPort } from '../agent/port.js';
import { collectImageParts } from '../actions/vision.js';
import { MEME_TEMPLATES } from '../actions/memes.js';
import { listGuildStickers } from '../actions/stickers.js';

/**
 * Señales de que el turno puede necesitar una herramienta. No decide la
 * respuesta: solo evita cargar el bucle de tools en charla casual, donde la
 * velocidad importa más que un dato que el modelo ya tiene en contexto.
 */
const VOICE_TOOL_HINT_RE = /(?:https?:\/\/|www\.|\b(?:busca|buscá|buscame|búscame|encuentra|google|internet|noticias?|clima|precio|cuánto cuesta|cuanto cuesta|traduce|traducir|quién es|quien es|qué es|que es|cuándo|cuando|dónde|donde|meme|sticker|gif|imagen|foto|manda|mándame|mandame|envía|envia|envíame|enviame|publica|pon|reproduce|música|musica|canción|cancion|play|pausa|siguiente|cola|volumen|encuesta|vota|recuérdame|recuerdame|recordatorio|avísame|avisame|agenda|recuerda|acuérdate|acuerdate|te acuerdas|qué hablamos|que hablamos|qué te dije|que te dije|qué dijimos|que dijimos|qué pasó|que paso|ayer|la otra vez|guarda|anota|apunta|memoria|dict[ée]|dicto|resume|resumen|resúmeme|resumeme|escribe|escríbeme|escribeme|escríbame|escribame|privado|dm|mensaje directo|por escrito|salte|salir|colgar|desconéctate|desconectate|vete|quiénes están|quienes estan|quién está|quien esta|presentes|integrantes|miembros|roles|canales)\b)/iu;

export function looksLikeVoiceToolRequest(query: string): boolean {
  return VOICE_TOOL_HINT_RE.test(query);
}

/**
 * Señales de que el turno pregunta por una llamada anterior o por algo dicho en
 * un chat. Solo habilita una búsqueda acotada en memoria; no decide la
 * respuesta ni carga herramientas.
 */
const VOICE_LOOKUP_RE =
  /\b(?:resumen|resume|resumeme|que hablamos|que dijimos|que paso|ayer|antes|la otra vez|busca|buscame|encuentra|te acuerdas|llamada)\b/u;

export function looksLikeVoiceLookup(query: string): boolean {
  const text = query
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
  return VOICE_LOOKUP_RE.test(text);
}

/** Tope del bloque completo de llamadas anteriores y búsqueda. */
const CALL_HISTORY_MAX_CHARS = 1_800;

/** Palabras útiles de la consulta para buscar dentro de una llamada. */
function callQueryTokens(query: string): string[] {
  const words = query
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3);
  return [...new Set(words)];
}

/** true si el texto contiene alguna palabra de la consulta, sin acentos. */
function callTextMatches(text: string, tokens: readonly string[]): boolean {
  const clean = text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
  return tokens.some((token) => clean.includes(token));
}

export const VOICE_FOLLOW_COOLDOWN_MS = 10_000;
export const VOICE_GREET_COOLDOWN_MS = 60_000;
/** Tiempo que se tolera un solapamiento antes de ceder el turno (barge-in). */
export const VOICE_BARGE_IN_GRACE_MS = 500;
/** Silencio mínimo por defecto antes de que KaraKord tome la palabra. */
export const VOICE_TURN_QUIET_MS = 900;
/** Cada cuánto se evalúa si conviene seguir en la llamada. */
const VOICE_PRESENCE_CHECK_MS = 5 * 60_000;
/** Silencio en 1:1 antes de intentar retomar la charla. */
const VOICE_SILENCE_BREAK_MS = 14_000;
/** En grupo se espera más para no interrumpir una pausa natural. */
const VOICE_SILENCE_BREAK_GROUP_MS = 22_000;
/** No romper silencios demasiado seguido. */
const VOICE_SILENCE_BREAK_COOLDOWN_MS = 45_000;
/** Si decide callar, se le da otro margen antes de volver a evaluar. */
const VOICE_SILENCE_BREAK_RETRY_MS = 25_000;
/** Transcripciones concurrentes permitidas mientras otra espera turno. */
const VOICE_MAX_CONCURRENT_UTTERANCES = 4;
/** Fallback si la configuración no define el silencio de cierre. */
const VOICE_STREAMING_END_SILENCE_MS = 1_200;
/** Silencio extra tras el cierre del stream: el endpoint ya esperó el cierre. */
const VOICE_STREAMING_TURN_QUIET_MS = 250;
/** Cuánto vale un aviso de "te lo mando por privado". */
const VOICE_DM_EXPECTATION_MS = 10 * 60_000;
/** TTL de las fuentes del contexto de canales (mensajes, episodios, hechos). */
const CALL_MEMORY_SOURCES_TTL_MS = 60_000;
/** Guilds como máximo en la caché de fuentes; caduca sola, sin timers. */
const CALL_MEMORY_SOURCES_MAX_ENTRIES = 20;
/**
 * Una transcripción que llega demasiado tarde ya no contesta a una frase que
 * terminó hace rato: se guarda para contexto, pero no se habla encima de la
 * conversación actual. Para un turno dirigido al bot (lo nombran, le responden
 * o es una llamada 1:1) el margen es mucho mayor: el STT por lotes y una frase
 * larga pueden tardar, y antes sí se respondía. Pasado ese margen tampoco se
 * contesta.
 */
export const VOICE_LATE_TRANSCRIPT_MS = 8_000;
export const VOICE_LATE_DIRECTED_TRANSCRIPT_MS = 45_000;

/** true si el turno terminó hace tanto que responder sonaría fuera de lugar. */
export function isLateVoiceTranscript(
  endedAt: number,
  now: number,
  directed = false,
  maxMs?: number,
): boolean {
  if (!Number.isFinite(endedAt) || !Number.isFinite(now)) return false;
  const limit =
    maxMs ??
    (directed ? VOICE_LATE_DIRECTED_TRANSCRIPT_MS : VOICE_LATE_TRANSCRIPT_MS);
  return now - endedAt > limit;
}

/**
 * Un MD solo se muestra con contenido cuando hay una sola persona en la
 * llamada. En grupo, el panorama no debe llevar texto privado de nadie.
 */
export function panoramaDirectMessages(humans: number, limit: number): number {
  return humans > 1 ? 0 : limit;
}

/** true si un comentario proactivo de voz cae dentro del horario silencioso. */
export function voiceInQuietHours(
  quiet: RuntimeSettings['participation']['quietHours'],
  now = new Date(),
): boolean {
  return quiet.enabled && isQuietNow(`${quiet.start}-${quiet.end}`, now, quiet.timezone);
}

/** Vista segura de una transcripción opcional para los logs del rescate VAD. */
export function transcriptLogPreview(
  transcript: { text?: string } | null | undefined,
): string | undefined {
  const text = transcript?.text?.trim();
  return text ? text.slice(0, 120) : undefined;
}

/**
 * Variantes que el STT suele devolver de un nombre. Se derivan del nombre
 * configurado en vez de estar fijas, para que sirvan a cualquier identidad.
 * Solo se usan en voz; en texto el nombre se escribe bien.
 */
export function buildVoiceNameVariants(name: string): string[] {
  const base = name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-zñ ]+/g, '')
    .trim();
  if (base.length < 3) return [];
  const variants = new Set<string>([base]);
  const add = (value: string): void => {
    const clean = value.replace(/\s+/g, ' ').trim();
    if (clean.length >= 3) variants.add(clean);
  };
  add(base.replace(/ll/g, 'y'));
  add(base.replace(/y/g, 'll'));
  add(base.replace(/[sz]/g, 'c'));
  add(base.replace(/c(?=[ei])/g, 's'));
  add(base.replace(/v/g, 'b'));
  add(base.replace(/h/g, ''));
  add(base.replace(/(.)\1+/g, '$1'));
  add(base.replace(/ei/g, 'e').replace(/ai/g, 'a'));
  if (base.length >= 4) add(base.replace(/i/g, 'e').replace(/e/g, 'i'));
  return [...variants];
}

const require = createRequire(import.meta.url);
const { opus } = require('prism-media') as {
  opus: {
    Decoder: new (options: { rate: number; channels: number; frameSize: number }) => NodeJS.ReadWriteStream;
  };
};

export interface VoiceDeps {
  client: Client;
  brain: Brain;
  /** Cerebro rápido para jurados de participación y presencia. */
  judgeBrain?: Brain;
  /** Estado humano persistente: foco, preguntas abiertas y pensamientos. */
  humanState?: HumanStateService;
  memory: MemoryStore;
  settings: SettingsService;
  cost: CostService;
  metrics: Metrics;
  logger: Logger;
  social?: SocialMemory;
  /** Bloque «lo que hice yo» (MD, envíos, dibujos); vacío si quien habla no es admin. */
  ownActions?: (input: { userId: string }) => string | Promise<string>;
  stt: SttService;
  tts: TtsService;
  config: AppConfig;
  mediaDir?: string;
  musicDir?: string;
}

interface VoiceSpeculation {
  userId: string;
  text: string;
  startedAt: number;
  controller: AbortController;
  reply: Promise<BrainReply | null>;
  /** Si la respuesta especulativa terminó usándose en el turno final. */
  consumed: boolean;
}

interface VoiceSession {
  guildId: string;
  channelId: string;
  connection: VoiceConnection;
  player: AudioPlayer;
  startedAt: number;
  /** Cabecera de la llamada en `voice_calls`; estable durante la sesión. */
  callId: string;
  /** Participantes registrados de la llamada: id → nombre visible. */
  callParticipants: Map<string, string>;
  lastActivityAt: number;
  idleTimer?: NodeJS.Timeout;
  maxTimer?: NodeJS.Timeout;
  /** Evaluación periódica de si conviene seguir en la llamada. */
  presenceTimer?: NodeJS.Timeout;
  /** Intento de romper un silencio con un comentario o pregunta. */
  silenceTimer?: NodeJS.Timeout;
  lastSilenceBreakAt?: number;
  lastSilenceAttemptAt?: number;
  speakingListener: (userId: string) => void;
  speakingEndListener: (userId: string) => void;
  /** Timers de barge-in a la espera de confirmar que el hablante sigue. */
  bargeTimers: Map<string, NodeJS.Timeout>;
  activeUsers: Set<string>;
  processing: number;
  /** Transcripciones en vuelo; se esperan antes de tomar la palabra. */
  transcribing: number;
  speechQueue: Promise<void>;
  /** Cola de turnos escritos en el chat del VC; conserva el orden. */
  textTurnQueue: Promise<void>;
  destroyed: boolean;
  listening: boolean;
  greetedNames: Set<string>;
  lastGreetAt?: number;
  /** Se incrementa al interrumpir: cancela la sintesis/reproduccion incremental. */
  speechEpoch: number;
  /** Turnos recientes con timestamp, hablantes activos y MD recibidos. */
  timeline: VoiceTimeline;
  /** Se incrementa con cada turno sustantivo: invalida respuestas viejas. */
  turnEpoch: number;
  /** Tono y velocidad decididos al cerrar el último turno. */
  speechPlan?: VoicePlan;
  /** Avisos de "te lo mando por privado" por usuario, con vencimiento. */
  dmExpectations: Map<string, number>;
  /** Ultima respuesta hablada a un MD, para no contestar cada mensaje. */
  lastDmVoiceAt?: number;
  /** Respuesta adelantada mientras la persona todavía está hablando. */
  speculation?: VoiceSpeculation;
  /** Último texto dicho por TTS, para anti-repetición de respuestas. */
  lastSpokenText?: string;
  lastSpokenAt?: number;
  /** Último audio terminado de reproducir: ancla el filtro de eco. */
  lastPlaybackText?: string;
  lastPlaybackAt?: number;
  /** Audio que está sonando ahora mismo (para filtrar su eco en vuelo). */
  playingText?: string;
  /** Trozos de voz recientes; descarta repeticiones casi literales. */
  recentChunks: string[];
  /** Parciales de STT por hablante para confirmar barge-in real. */
  bargePartial: Map<string, string>;
  /** Inicio de energía de voz por hablante cuando no hay STT parcial. */
  bargeVoice: Map<string, number>;
  /** RMS máximo observado en el turno de cada hablante (filtra ruido y eco). */
  bargeLevel: Map<string, number>;
  /** Última interrupción aceptada, para no cortar dos veces seguidas. */
  lastBargeAt?: number;
  /** Nombres vistos en el VC, incluso después de que alguien se salga. */
  knownNames: Map<string, { names: string[]; seenAt: number }>;
  /** Muletillas de espera ya sintetizadas, para no repetir siempre la misma. */
  fillerPaths?: Map<string, string>;
  /** Rotación de muletillas por sesión. */
  /** Última muletilla usada, para no repetirla dos veces seguidas. */
  lastFiller?: string;
  /** Últimas frases dichas por el bot, para no repetirse. */
  recentSpoken: string[];
  /** Resumen rodante de la llamada para no perder el hilo en charlas largas. */
  callSummary?: string;
  /** Turnos desde el último resumen. */
  turnsSinceSummary: number;
  summarizing: boolean;
}

export interface VoiceStatus {
  guildId: string;
  channelId: string;
  startedAt: number;
  playing: boolean;
  processing: number;
  activeUsers: number;
  listening: boolean;
}

/**
 * Muletillas de espera mientras el modelo piensa. Cortas, naturales y sin
 * prometer nada concreto: cubren el silencio sin sonar a bot.
 */
export const VOICE_FILLERS = [
  'Mmm…',
  'A ver…',
  'Pues…',
  'Déjame ver…',
  'Este…',
  'Mmm, espera…',
  'Un segundo…',
  'Ya casi…',
  'Pensándolo…',
  'Eh…',
  'Vamos a ver…',
  'Un momento…',
  'Déjame pensar…',
  'Ahora te digo…',
  'Mmm, ya…',
  'Claro, espera…',
] as const;

/** Elige una muletilla al azar sin repetir la última. */
export function pickFiller(last?: string): string {
  const options = VOICE_FILLERS.filter((phrase) => phrase !== last);
  return options[Math.floor(Math.random() * options.length)] ?? VOICE_FILLERS[0];
}

/** Fuentes crudas del contexto de canales de una llamada, sin formatear. */
interface CallMemorySources {
  messages: CallMemoryMessage[];
  channels: CallMemoryChannel[];
  episodes: CallMemoryEpisode[];
  facts: CallMemoryFact[];
}

interface CallMemorySourcesCacheEntry {
  /** Ids de canales visibles ordenados; si cambia, se recalcula. */
  signature: string;
  expiresAt: number;
  sources: CallMemorySources;
}

export class VoiceManager {
  private readonly sessions = new Map<string, VoiceSession>();
  /**
   * Un solo join a la vez por guild. Dos llamadas concurrentes reutilizan la
   * sesión que creó la primera en vez de abrir dos conexiones huérfanas.
   */
  private readonly joinChains = new Map<string, Promise<void>>();
  private readonly followCooldowns = new Map<string, number>();
  /**
   * Fuentes del contexto de canales por guild. El ranking por consulta y el
   * formateo se hacen en cada turno; solo se reutilizan las lecturas de
   * memoria mientras la audiencia visible no cambie. Sin timers: caduca al
   * consultarse y el tamaño se acota al insertar.
   */
  private readonly callMemorySourcesCache = new Map<string, CallMemorySourcesCacheEntry>();
  private readonly mediaDir: string;
  private readonly music: MusicLibrary;
  /** Herramientas del agente para usar durante una respuesta de voz. */
  private agent?: AgentToolPort;

  constructor(private readonly deps: VoiceDeps) {
    this.mediaDir = deps.mediaDir ?? './data/voice';
    this.music = new MusicLibrary(deps.musicDir ?? './data/music');
  }

  get available(): boolean {
    return this.deps.settings.get().voice.enabled;
  }

  get canSpeak(): boolean {
    return this.deps.tts.enabled && this.deps.settings.get().voice.ttsEnabled;
  }

  get canListen(): boolean {
    return this.deps.stt.enabled && this.deps.settings.get().voice.sttEnabled;
  }

  /** Se conecta despues de crear el agente para evitar la dependencia circular. */
  setAgent(agent: AgentToolPort): void {
    this.agent = agent;
  }

  async join(
    guild: Guild,
    channelId: string,
    options: { listen?: boolean } = {},
  ): Promise<VoiceStatus> {
    if (!this.available) {
      throw new Error(
        'La voz esta desactivada: activa KARAKORD_VOICE_ENABLED o el interruptor de voz del dashboard',
      );
    }
    if (!isGuildAllowed(this.deps.settings.get().access, guild.id)) {
      throw new Error('Este servidor no esta autorizado para usar la voz');
    }
    // Serializa por guild: el segundo join espera al primero y reutiliza su
    // sesión si apunta al mismo canal. Nunca se crean dos conexiones a la vez.
    const previous = this.joinChains.get(guild.id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => this.connect(guild, channelId, options));
    const chain = run.then(
      () => undefined,
      () => undefined,
    );
    this.joinChains.set(guild.id, chain);
    try {
      return await run;
    } finally {
      if (this.joinChains.get(guild.id) === chain) this.joinChains.delete(guild.id);
    }
  }

  private async connect(
    guild: Guild,
    channelId: string,
    options: { listen?: boolean } = {},
  ): Promise<VoiceStatus> {
    const existing = this.sessions.get(guild.id);
    if (existing) {
      if (existing.channelId === channelId) {
        if (options.listen !== undefined) this.setListening(guild.id, options.listen);
        return this.status(guild.id) as VoiceStatus;
      }
      await this.leave(guild.id);
    }
    const channel = guild.channels.cache.get(channelId);
    if (!channel || !channel.isVoiceBased()) throw new Error('Canal de voz no encontrado');
    // El canal de voz también es un canal de memoria: sin esta fila, recall,
    // hechos y costos de la llamada quedan fuera de las consultas por guild.
    this.deps.memory.ensureChannel(channelId, guild.id, channel.name);

    const connection = joinVoiceChannel({
      channelId,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator as DiscordGatewayAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 10_000);
    } catch (error) {
      connection.destroy();
      throw new Error(`No se pudo entrar al canal de voz: ${String(error)}`);
    }

    const player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });
    connection.subscribe(player);
    // Se captura una sola vez: la cabecera de `voice_calls` y el id de la
    // llamada comparten el mismo instante de inicio.
    const startedAt = Date.now();
    const session: VoiceSession = {
      guildId: guild.id,
      channelId,
      connection,
      player,
      startedAt,
      callId: `vc:${guild.id}:${startedAt}`,
      callParticipants: new Map(),
      lastActivityAt: startedAt,
      speakingListener: (userId: string) => {
        void this.onSpeaking(session, userId);
      },
      speakingEndListener: (userId: string) => {
        this.onSpeakingEnd(session, userId);
      },
      bargeTimers: new Map(),
      activeUsers: new Set(),
      processing: 0,
      transcribing: 0,
      speechQueue: Promise.resolve(),
      textTurnQueue: Promise.resolve(),
      destroyed: false,
      listening: options.listen !== false && this.canListen,
      greetedNames: new Set(),
      speechEpoch: 0,
      timeline: new VoiceTimeline({ maxTurns: 100, maxDirectMessages: 30 }),
      turnEpoch: 0,
      dmExpectations: new Map(),
      bargePartial: new Map(),
      bargeVoice: new Map(),
      bargeLevel: new Map(),
      knownNames: new Map(),
      recentSpoken: [],
      recentChunks: [],
      turnsSinceSummary: 0,
      summarizing: false,
    };
    this.sessions.set(guild.id, session);
    // Precalienta unas muletillas para que el primer «mmm» no llegue tarde.
    void this.prewarmFillers(session);
    for (const state of guild.voiceStates.cache.values()) {
      if (state.channelId === channelId) this.rememberParticipant(session, guild, state.id);
    }
    // La cabecera se escribe solo cuando la sesión ya existe y el join llegó a
    // Ready: un join fallido o la voz apagada no dejan una fila huérfana.
    this.persistCallHeader(session, { topics: ['llamada de voz'], messageCount: 0 });
    connection.receiver.speaking.on('start', session.speakingListener);
    connection.receiver.speaking.on('end', session.speakingEndListener);
    player.on('error', (error) => {
      this.deps.logger.warn({ err: error, guildId: guild.id }, 'Error del reproductor de voz');
      this.deps.metrics.counter('karakord_voice_player_errors_total');
    });
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      // Una desconexión puede ser transitoria. Se da margen a que el
      // adaptador reconecte antes de destruir la sesión y sacar al bot.
      void (async () => {
        try {
          await entersState(connection, VoiceConnectionStatus.Ready, 8_000);
        } catch {
          if (session.destroyed) return;
          // Esta conexión puede ser vieja: si el mapa ya tiene otra sesión,
          // solo se destruye esta, sin tocar la que está sana.
          if (this.sessions.get(guild.id) !== session) {
            this.disposeSession(session);
            return;
          }
          this.deps.logger.warn({ guildId: guild.id }, 'Voz no reconectó; se abandona el canal');
          await this.leaveSession(session);
        }
      })();
    });

    this.armMaxTimer(session);
    this.resetIdle(session);
    this.resetPresence(session);
    this.resetSilenceTimer(session);

    this.deps.metrics.counter('karakord_voice_joins_total');
    this.deps.memory.audit({
      actor: this.deps.settings.get().identity.name,
      action: 'voice.join',
      target: guild.id,
      detail: { channelId },
    });
    this.deps.logger.info({ guildId: guild.id, channelId }, 'El bot entro al canal de voz');
    return this.status(guild.id) as VoiceStatus;
  }

  async leave(guildId: string): Promise<boolean> {
    const session = this.sessions.get(guildId);
    if (!session) return false;
    if (session.destroyed) return false;
    this.disposeSession(session);
    this.sessions.delete(guildId);
    void this.summarizeCall(session).catch((error: unknown) =>
      this.deps.logger.debug({ err: error, guildId }, 'No se pudo resumir la llamada de voz'),
    );
    this.deps.metrics.counter('karakord_voice_leaves_total');
    this.deps.memory.audit({ actor: this.deps.settings.get().identity.name, action: 'voice.leave', target: guildId });
    this.deps.logger.info({ guildId }, 'El bot salio del canal de voz');
    return true;
  }

  /**
   * Cierra una sesión solo si sigue siendo la dueña del guild. Los callbacks
   * viejos (reconexión, idle, presencia) nunca deben tumbar una sesión nueva.
   */
  private async leaveSession(session: VoiceSession): Promise<boolean> {
    if (this.sessions.get(session.guildId) !== session) {
      this.disposeSession(session);
      return false;
    }
    return this.leave(session.guildId);
  }

  /**
   * Turno escrito en el chat del canal de voz. Solo se atiende a quien está
   * dentro de ese mismo VC: la persona que no puede (o no quiere) hablar
   * escribe y recibe la respuesta en voz, con el mismo texto publicado en el
   * chat para poder leerlo. Devuelve true si el mensaje era de la llamada,
   * aunque el turno se descarte por límite o falle después.
   */
  async handleTextMessage(message: Message): Promise<boolean> {
    if (!message.inGuild()) return false;
    const session = this.sessions.get(message.guildId);
    if (!session || session.destroyed) return false;
    if (message.channelId !== session.channelId) return false;
    if (message.author.bot) return false;
    const guild = message.guild;
    if (!guild) return false;
    // La llamada es la audiencia: un mensaje de alguien que no está en el VC
    // no es un turno de la llamada y el handler normal ya lo ignora.
    const voiceState = guild.voiceStates.cache.get(message.author.id);
    if (voiceState?.channelId !== session.channelId) return false;
    const text = message.content.trim();
    let parts: ChatContentPart[] = [];
    if (message.attachments.size > 0) {
      try {
        parts = (await collectImageParts(message)).parts;
      } catch (error) {
        this.deps.logger.debug(
          { err: error, messageId: message.id },
          'No se pudo leer la imagen del chat de la llamada',
        );
      }
    }
    if (!text && parts.length === 0) return false;
    const query = text || '[imagen]';
    // Un turno a la vez por sesión: dos mensajes seguidos no se contestan en
    // desorden ni se pisan al hablar. Un fallo no rompe la cola.
    const previous = session.textTurnQueue ?? Promise.resolve();
    const task = previous.then(
      () => this.processTextTurn(session, message, guild, query, parts),
      () => this.processTextTurn(session, message, guild, query, parts),
    );
    session.textTurnQueue = task.then(
      () => undefined,
      () => undefined,
    );
    try {
      await task;
    } catch (error) {
      this.deps.logger.warn(
        { err: error, guildId: session.guildId, messageId: message.id },
        'Fallo el turno de texto en la llamada',
      );
    }
    return true;
  }

  /**
   * Responde un mensaje escrito en el chat del VC: guarda el turno, arma el
   * contexto de la llamada, contesta con el modelo, lo dice en voz y deja el
   * mismo texto en el chat. Sin consentimiento contesta, pero no persiste.
   */
  private async processTextTurn(
    session: VoiceSession,
    message: Message,
    guild: Guild,
    query: string,
    parts: ChatContentPart[],
  ): Promise<void> {
    if (session.destroyed) return;
    if (session.processing >= VOICE_MAX_CONCURRENT_UTTERANCES) {
      this.deps.logger.debug(
        { guildId: session.guildId, processing: session.processing },
        'Chat de la llamada: turno descartado por demasiadas respuestas simultáneas',
      );
      return;
    }
    const runtime = this.deps.settings.get();
    const userId = message.author.id;
    const member = guild.members.cache.get(userId) ?? message.member ?? null;
    const authorName =
      member?.displayName ?? message.author.globalName ?? message.author.username ?? userId;
    const canRemember =
      !this.deps.social || this.deps.social.canRemember(userId, session.guildId);
    const now = Date.now();
    session.processing += 1;
    try {
      session.timeline.recordTurn({
        id: message.id,
        speakerId: userId,
        speakerName: authorName,
        text: query,
        startedAt: message.createdTimestamp,
        endedAt: now,
        addressed: true,
        kind: 'text',
      });
      if (canRemember) {
        this.deps.memory.recordMessage({
          id: message.id,
          channelId: session.channelId,
          guildId: session.guildId,
          userId,
          authorName,
          role: 'user',
          content: `[chat] ${query}`,
          surface: 'voice',
          createdAt: message.createdTimestamp,
        });
        void this.deps.memory
          .indexText('message', message.id, `[chat] ${query}`)
          .catch((error: unknown) =>
            this.deps.logger.debug(
              { err: error, userId, messageId: message.id },
              'No se pudo indexar el mensaje del chat de la llamada',
            ),
          );
      }

      // Pausa global: el turno se guarda como contexto, pero no se habla. Solo
      // el owner puede seguir hablándole, igual que en el turno de voz.
      if (runtime.behavior.paused && !runtime.access.ownerUsers.includes(userId)) {
        this.deps.metrics.counter('karakord_voice_paused_skipped_total');
        return;
      }

      const humansInCall = this.presentHumans(session, guild);
      const visibleChannelIds =
        canRemember && guild
          ? this.textChannelsVisibleToPresentHumans(session, guild, humansInCall)
          : undefined;
      const callContext = this.buildCallContext(session, guild, userId);
      const textContext = this.buildTextChannelsContext(session, query);
      this.deps.logger.debug(
        { chars: textContext.length, channels: (textContext.match(/^#/gm) ?? []).length },
        'Contexto de canales para el chat de la llamada',
      );
      const callHistory = this.buildCallHistoryContext(
        session,
        humansInCall,
        visibleChannelIds,
        query,
      );
      const voiceChannel = guild.channels.cache.get(session.channelId) as
        | { name?: string }
        | undefined;
      const timeZone =
        runtime.participation.quietHours.timezone || this.deps.config.karakord.timezone;
      const panorama = session.timeline.describePanorama({
        now,
        timeZone,
        botName: runtime.identity.name,
        maxTurns: 14,
        maxDirectMessages: panoramaDirectMessages(humansInCall.length, 4),
        maxChars: 2_400,
      });
      // Recordatorio explícito: el contexto de canales está, pero sin esto el
      // modelo lo ignora y la llamada suena como si no supiera nada del server.
      const channelHint = textContext
        ? 'Tienes lo que se habló hace poco en los canales de texto del servidor. Úsalo con naturalidad si viene al caso, sin recitarlo ni decir que lo leíste.'
        : '';
      const situation = [
        callContext,
        channelHint,
        session.callSummary
          ? `Resumen de lo hablado antes en esta llamada: ${session.callSummary}`
          : '',
        panorama,
        textContext,
        callHistory,
      ]
        .filter(Boolean)
        .join('\n\n');
      const history = this.deps.memory
        .recentMessages(session.channelId, 32)
        .filter((entry) => entry.id !== message.id);
      const messages = buildDiscordMessages({
        authorId: userId,
        authorName,
        content: `[Chat de llamada] ${authorName} (${userId}): ${query}`,
        channelId: session.channelId,
        channelName: voiceChannel?.name,
        guildId: session.guildId,
        guildName: guild.name,
        isDM: false,
        isOwner: runtime.access.ownerUsers.includes(userId),
        isMentioned: true,
        replyToBot: false,
        history,
        historyWindow: 24,
        situation,
        inVoice: true,
        time: { now, timeZone },
        persona: runtime.identity,
        botName: runtime.identity.name,
        disclosure: runtime.humanity.disclosure,
      });
      const humanState = this.deps.humanState?.summary({
        guildId: session.guildId,
        channelId: session.channelId,
        userId,
      });
      if (messages[0]) {
        messages[0].content +=
          '\nLa persona te escribe por el chat de la llamada porque no puede o no quiere hablar. Contesta en voz, una o dos frases, como en la llamada; no uses markdown, listas, enlaces ni emojis. Después deja el mismo texto en el chat para que lo pueda leer.' +
          '\nSi te piden salir o colgar, incluye [[leave]] en tu respuesta.' +
          (humanState
            ? `\nESTADO HUMANO (tuyo, persistente): ${JSON.stringify(humanState)}. Úsalo para retomar el foco o lo pendiente; no lo recites como una ficha.`
            : '');
      }
      const current = messages[messages.length - 1];
      if (parts.length > 0 && current) {
        current.parts = parts;
        if (messages[0]) {
          messages[0].content +=
            '\nLa persona adjuntó una imagen en el chat de la llamada: mírala antes de responder y di qué se ve.';
        }
      }

      const toolTurn = Boolean(this.agent && looksLikeVoiceToolRequest(query));
      const voiceTools = toolTurn
        ? (this.agent?.voiceTools?.() ??
          this.agent?.replyTools().filter((tool) => tool.function.name !== 'send_voice_note') ??
          [])
        : [];
      const request: ChatRequest = {
        sessionKey: `karakord:voice:${session.guildId}:${session.channelId}`,
        messages,
        maxTokens: 700,
        temperature: 0.8,
        ...(voiceTools.length > 0
          ? { tools: voiceTools, toolChoice: 'auto' as const }
          : {}),
      };
      let reply: BrainReply;
      try {
        reply = await this.deps.brain.chat(request);
      } catch (error) {
        if (!(error instanceof BrainError) || !/sin contenido/i.test(error.message)) throw error;
        // DeepSeek puede gastar el presupuesto en razonamiento y devolver vacío.
        reply = await this.deps.brain.chat({ ...request, maxTokens: 900, temperature: 0.6 });
      }
      if (reply.toolCalls?.length && this.agent) {
        reply = await this.resolveVoiceTools(session, messages, request, reply, {
          guildId: session.guildId,
          channelId: session.channelId,
          userId,
          messageId: message.id,
          goal: query,
        });
      }
      this.deps.cost.record({
        channelId: session.channelId,
        kind: 'voice.reply',
        usage: reply.usage,
        promptText: query,
        responseText: reply.text,
      });
      if (session.destroyed) return;

      const leaveRequested = /\[\[\s*(?:leave|voice_leave|salir)\s*\]\]/i.test(reply.text);
      const spokenReply = cleanVoiceReply(reply.text);
      if (!spokenReply) {
        // Nada que decir (o solo un NO_REPLY): no se publica texto vacío.
        if (leaveRequested) await this.leaveSession(session);
        return;
      }
      this.noteSpoken(session, spokenReply);
      // El espejo escrito sale antes que la voz: quien no puede oír lo lee
      // mientras suena, y si el TTS tarda o falla el texto ya está ahí.
      await this.publishTextInVoiceChannel(message.channel, spokenReply);
      if (this.canSpeak) {
        try {
          await this.speakText(session.guildId, spokenReply, 'warm');
        } catch (error) {
          // Sin TTS el chat escrito sigue siendo la salida válida.
          this.deps.logger.warn(
            { err: error, guildId: session.guildId },
            'No se pudo hablar la respuesta del chat de la llamada',
          );
        }
      }

      const botUserId = this.deps.client.user?.id ?? 'bot';
      const botName = this.deps.client.user?.username ?? runtime.identity.name;
      const botMessageId = newId('voice_bot');
      session.timeline.recordTurn({
        id: botMessageId,
        speakerId: botUserId,
        speakerName: botName,
        text: spokenReply,
        startedAt: now,
        endedAt: Date.now(),
        role: 'bot',
      });
      if (canRemember) {
        this.deps.memory.recordMessage({
          id: botMessageId,
          channelId: session.channelId,
          guildId: session.guildId,
          userId: botUserId,
          authorName: botName,
          role: 'assistant',
          content: spokenReply,
          surface: 'voice',
          createdAt: Date.now(),
        });
        void this.deps.memory
          .indexText('message', botMessageId, spokenReply)
          .catch((error: unknown) =>
            this.deps.logger.debug(
              { err: error, messageId: botMessageId },
              'No se pudo indexar la respuesta del chat de la llamada',
            ),
          );
      }
      this.deps.metrics.counter('karakord_voice_text_replies_total');
      if (leaveRequested) await this.leaveSession(session);
    } finally {
      session.processing = Math.max(0, session.processing - 1);
    }
  }

  /**
   * Publica el espejo escrito en el chat del canal de voz. En discord.js la
   * clase VoiceChannel no expone `send` en los tipos aunque la API sí acepta
   * mensajes, así que se intenta y, si no existe o falla, se usa REST. Un
   * fallo del texto nunca impide ni deshace la respuesta hablada.
   */
  private async publishTextInVoiceChannel(
    channel: Message['channel'],
    content: string,
  ): Promise<void> {
    const text = truncate(content.trim(), 1_900);
    if (!text) return;
    const payload = { content: text, allowedMentions: { parse: [] as never[] } };
    const maybeSend = (
      channel as unknown as {
        send?: (options: typeof payload) => Promise<unknown>;
      }
    ).send;
    if (typeof maybeSend === 'function') {
      try {
        await maybeSend.call(channel, payload);
        return;
      } catch (error) {
        this.deps.logger.debug(
          { err: error, channelId: channel.id },
          'El canal de voz no aceptó el envío directo; se intenta por REST',
        );
      }
    }
    try {
      await this.deps.client.rest.post(Routes.channelMessages(channel.id), {
        body: { content: text, allowed_mentions: { parse: [] } },
      });
    } catch (error) {
      this.deps.logger.debug(
        { err: error, channelId: channel.id },
        'No se pudo publicar el texto en el chat del canal de voz',
      );
    }
  }

  /**
   * Libera timers, listeners, audio y conexión de una sesión concreta sin
   * tocar el mapa del guild ni resumir la llamada. Es idempotente.
   */
  private disposeSession(session: VoiceSession): void {
    if (session.destroyed) return;
    session.destroyed = true;
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (session.maxTimer) clearTimeout(session.maxTimer);
    if (session.presenceTimer) clearTimeout(session.presenceTimer);
    this.clearSilenceTimer(session);
    for (const timer of session.bargeTimers.values()) clearTimeout(timer);
    session.bargeTimers.clear();
    session.dmExpectations.clear();
    session.bargeVoice.clear();
    session.speculation?.controller.abort();
    session.speculation = undefined;
    session.turnEpoch += 1;
    session.speechEpoch += 1;
    try {
      session.connection.receiver.speaking.off('start', session.speakingListener);
      session.connection.receiver.speaking.off('end', session.speakingEndListener);
    } catch {
      // receiver ya destruido
    }
    try {
      session.player.stop(true);
    } catch {
      // ya estaba detenido
    }
    try {
      session.connection.destroy();
    } catch {
      // ya destruida
    }
  }

  /**
   * Relleno de espera: elige una muletilla corta distinta de la anterior.
   * Sintetiza cada frase una vez por sesión; repetir siempre la misma delataba
   * al bot. Cuantas más opciones, menos se nota el patrón.
   */
  private async playFiller(session: VoiceSession, style?: SpeechStyle): Promise<void> {
    if (session.destroyed || !this.canSpeak) return;
    if (session.player.state.status === AudioPlayerStatus.Playing) return;
    const phrase = pickFiller(session.lastFiller);
    session.lastFiller = phrase;
    try {
      session.fillerPaths ??= new Map<string, string>();
      let path = session.fillerPaths.get(phrase);
      if (!path) {
        const audio = await this.deps.tts.synthesize(phrase, undefined, {
          skipWaveform: true,
          ...(style ? { style } : {}),
        });
        path = audio.path;
        session.fillerPaths.set(phrase, path);
      }
      // El reproductor pudo arrancar mientras se sintetizaba el relleno.
      if ((session.player.state.status as string) === AudioPlayerStatus.Playing) return;
      session.player.play(createAudioResource(path, { inputType: StreamType.OggOpus }));
      this.deps.metrics.counter('karakord_voice_filler_total');
    } catch (error) {
      this.deps.logger.debug({ err: error, guildId: session.guildId }, 'No se pudo reproducir el relleno');
    }
  }

  /** Sintetiza en segundo plano las primeras muletillas de la sesión. */
  private async prewarmFillers(session: VoiceSession): Promise<void> {
    if (!this.canSpeak) return;
    session.fillerPaths ??= new Map<string, string>();
    for (const phrase of VOICE_FILLERS.slice(0, 4)) {
      if (session.destroyed) return;
      if (session.fillerPaths.has(phrase)) continue;
      try {
        const audio = await this.deps.tts.synthesize(phrase, undefined, { skipWaveform: true });
        session.fillerPaths.set(phrase, audio.path);
      } catch {
        // Si el TTS falla aquí se reintenta cuando toque el relleno.
        return;
      }
    }
  }

  /** Guarda lo que acaba de decir y actualiza el reloj de su última frase. */
  private noteSpoken(session: VoiceSession, text: string): void {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    session.recentSpoken.push(clean);
    if (session.recentSpoken.length > 5) session.recentSpoken.shift();
    session.lastSpokenText = clean;
    session.lastSpokenAt = Date.now();
  }

  /**
   * El eco se ancla al fin de la reproducción, no a la síntesis: una respuesta
   * larga puede tardar en sonar y su ventana de eco debe empezar al oírse.
   */
  private notePlayback(session: VoiceSession, text: string): void {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    session.lastPlaybackText = clean;
    session.lastPlaybackAt = Date.now();
  }

  private beginPlayback(session: VoiceSession, text: string): void {
    session.playingText = text.replace(/\s+/g, ' ').trim();
  }

  private endPlayback(session: VoiceSession): void {
    session.playingText = undefined;
  }

  /**
   * Referencia para `isLikelyEcho`. Si hay audio sonando ahora, se compara con
   * ese texto (edad 0): el eco se capta mientras suena. Si no, con el último
   * audio terminado; `lastSpokenText` queda solo como respaldo cuando todavía
   * no se reprodujo nada.
   */
  private echoReference(session: VoiceSession): { text?: string; at?: number } {
    if (session.playingText) return { text: session.playingText, at: Date.now() };
    if (session.lastPlaybackText && session.lastPlaybackAt) {
      return { text: session.lastPlaybackText, at: session.lastPlaybackAt };
    }
    return { text: session.lastSpokenText, at: session.lastSpokenAt };
  }

  private logEchoSkip(
    session: VoiceSession,
    source: 'barge-in' | 'transcription',
    ageMs: number,
    extra: Record<string, unknown> = {},
  ): void {
    this.deps.metrics.counter('karakord_voice_echo_skips_total');
    this.deps.logger.debug(
      { guildId: session.guildId, source, ageMs, ...extra },
      'Eco del TTS descartado',
    );
  }

  /**
   * Encola un trozo de voz salvo que repita casi literalmente uno de los dos
   * anteriores. La respuesta completa no streaming se comprueba aparte.
   */
  private enqueueSpeechChunk(
    session: VoiceSession,
    queue: AsyncTextQueue,
    chunk: string,
  ): void {
    const text = chunk.replace(/\s+/g, ' ').trim();
    if (!text) return;
    const recent = session.recentChunks.slice(-2);
    if (recent.some((previous) => isRepeatedVoiceChunk(previous, text))) {
      this.deps.metrics.counter('karakord_voice_repeated_chunk_skips_total');
      this.deps.logger.debug(
        { guildId: session.guildId, chars: text.length, recentChunks: session.recentChunks.length },
        'Trozo de voz repetido: no se encola',
      );
      return;
    }
    session.recentChunks.push(text);
    if (session.recentChunks.length > 6) session.recentChunks.shift();
    queue.push(text);
  }

  /**
   * ¿Se parece demasiado a algo que ya dijo hace poco? Compara palabras de 3+
   * letras (Jaccard) y también saludos: repetir el mismo "mucho gusto" dos
   * veces en una llamada delata al bot.
   */
  private looksRepeated(session: VoiceSession, text: string): boolean {
    const words = (value: string): Set<string> =>
      new Set(
        value
          .toLowerCase()
          .normalize('NFD')
          .replace(/\p{M}+/gu, '')
          .replace(/[^\p{L}\p{N} ]+/gu, ' ')
          .split(/\s+/)
          .filter((word) => word.length >= 3),
      );
    const current = words(text);
    if (current.size === 0) return false;
    const greeting = /\b(hola|buenas|mucho gusto|encantad[ao]|gusto en conocerte)\b/i.test(text);
    for (const previous of session.recentSpoken.slice(-4)) {
      const before = words(previous);
      if (before.size === 0) continue;
      let common = 0;
      for (const word of current) if (before.has(word)) common += 1;
      const union = current.size + before.size - common;
      if (union > 0 && common / union >= 0.5) return true;
      if (greeting && /\b(hola|buenas|mucho gusto|encantad[ao])\b/i.test(previous)) return true;
    }
    return false;
  }

  /**
   * Si el turno pide repetir, no se compara con los trozos de la respuesta
   * anterior: se limpia `recentChunks` y la deduplicación empieza de cero.
   * Así se mantiene el filtro interno de trozos repetidos de esta respuesta.
   */
  private prepareRepeatRequest(session: VoiceSession, query: string): boolean {
    const requested = asksToRepeatQuery(query);
    if (requested) {
      session.recentChunks.length = 0;
      this.deps.logger.debug(
        { guildId: session.guildId },
        'Petición de repetir: se reinicia la deduplicación de trozos',
      );
    }
    return requested;
  }

  /** Anti-repetición, salvo que la persona haya pedido repetir explícitamente. */
  private skipsRepeatedReply(
    session: VoiceSession,
    query: string,
    text: string,
  ): boolean {
    if (asksToRepeatQuery(query)) return false;
    return this.looksRepeated(session, text);
  }

  /**
   * Resumen rodante de la llamada: cada ~10 turnos se resume lo que ya salió
   * de la ventana reciente y se guarda en la sesión. Así una llamada de una
   * hora no pierde los temas del principio y el prompt no crece sin control.
   */
  private async refreshCallSummary(session: VoiceSession): Promise<void> {
    if (session.summarizing || session.destroyed) return;
    session.summarizing = true;
    try {
      const all = this.deps.memory
        .messagesSince(session.channelId, session.startedAt, 400)
        .filter((entry) => entry.content.trim().length > 0);
      // Solo lo que quedó fuera de la ventana reciente (los últimos 32).
      if (all.length < 36) return;
      const older = all.slice(0, all.length - 32);
      const transcript = older
        .map(
          (entry) =>
            `${entry.role === 'assistant' ? 'BOT' : entry.authorName ?? entry.userId}: ${entry.content}`,
        )
        .join('\n')
        .slice(-6_000);
      const reply = await this.deps.brain.chat({
        sessionKey: `karakord:voice-rollup:${session.channelId}`,
        maxTokens: 450,
        temperature: 0.3,
        timeoutMs: 12_000,
        maxRetries: 0,
        messages: [
          {
            role: 'system',
            content:
              'Resume esta conversación de voz en 2 a 4 frases, en el idioma dominante. Qué se habló, qué se decidió y qué quedó pendiente. Sin listas, sin opiniones, sin inventar. Si había un resumen anterior, intégralo.',
          },
          ...(session.callSummary
            ? [{ role: 'user' as const, content: `Resumen previo: ${session.callSummary}` }]
            : []),
          { role: 'user', content: transcript },
        ],
      });
      const summary = reply.text.trim();
      if (summary) {
        const rollup = summary.slice(0, 1_200);
        session.callSummary = rollup;
        // Se guarda como episodio del día: si la llamada sigue o se corta, el
        // texto de después ya sabe de qué se habló.
        try {
          const timeZone = this.deps.settings.get().participation.quietHours.timezone;
          this.deps.memory.saveEpisode({
            channelId: session.channelId,
            guildId: session.guildId,
            day: dayKey(new Date(), timeZone),
            summary: `[Llamada en curso] ${rollup}`,
            topics: ['llamada de voz'],
            messageCount: all.length,
          });
        } catch (error) {
          this.deps.logger.debug({ err: error }, 'No se pudo guardar el resumen de la llamada');
        }
        // El resumen rodante también queda en la cabecera consultable: una
        // llamada cortada a mitad conserva de qué se habló.
        this.persistCallHeader(session, {
          summary: rollup,
          topics: ['llamada de voz'],
          messageCount: all.length,
        });
      }
    } finally {
      session.summarizing = false;
    }
  }

  /**
   * Guarda el resumen final y cierra la cabecera de la llamada. El cierre se
   * hace en `finally`: aunque el modelo falle o devuelva vacío, `voice_calls`
   * queda con `ended_at` y participantes en vez de una llamada abierta.
   */
  private async summarizeCall(session: VoiceSession): Promise<void> {
    const endedAt = Date.now();
    const participants = this.callParticipantsSnapshot(session);
    const messages = this.deps.memory
      .messagesSince(session.channelId, session.startedAt, 500)
      .filter((entry) => entry.content.trim().length > 0);
    if (messages.length < 6) {
      // Sin material suficiente no hay resumen, pero la llamada sí se cierra.
      this.finishCall(session, { endedAt, participants, messageCount: messages.length });
      return;
    }
    let summary = '';
    try {
      const transcript = messages
        .map((entry) => `${entry.role === 'assistant' ? 'BOT' : entry.authorName ?? entry.userId}: ${entry.content}`)
        .join('\n')
        .slice(0, 8_000);
      const reply = await this.deps.brain.chat({
        sessionKey: `karakord:voice-summary:${session.channelId}`,
        maxTokens: 450,
        temperature: 0.3,
        timeoutMs: 20_000,
        maxRetries: 1,
        messages: [
          {
            role: 'system',
            content:
              'Resume esta conversación de voz en 3 a 5 frases, en el idioma dominante. Incluye de qué hablaron, qué sintió o pidió la persona y cualquier plan o compromiso. Sin listas, sin opiniones tuyas, sin inventar.',
          },
          { role: 'user', content: transcript },
        ],
      });
      summary = reply.text.trim();
      if (!summary) return;
      const timeZone = this.deps.settings.get().participation.quietHours.timezone;
      const episode = this.deps.memory.saveEpisode({
        channelId: session.channelId,
        guildId: session.guildId,
        day: dayKey(new Date(), timeZone),
        summary: `[Llamada de voz] ${summary}`,
        topics: ['llamada de voz'],
        messageCount: messages.length,
      });
      await this.deps.memory
        .indexText('episode', episode.id, episode.summary)
        .catch(() => undefined);
    } finally {
      this.finishCall(session, {
        endedAt,
        participants,
        ...(summary ? { summary } : {}),
        messageCount: messages.length,
      });
    }
  }

  async leaveAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((guildId) => this.leave(guildId)));
  }

  /** Borra WAV temporales de utterances que quedaron tras un cierre brusco. */
  async cleanupMedia(maxAgeMs = 7 * 24 * 60 * 60_000): Promise<number> {
    try {
      const files = await readdir(this.mediaDir);
      const cutoff = Date.now() - maxAgeMs;
      let removed = 0;
      for (const file of files) {
        const path = join(this.mediaDir, file);
        try {
          const info = await stat(path);
          if (info.isFile() && info.mtimeMs < cutoff) {
            await rm(path, { force: true });
            removed += 1;
          }
        } catch {
          // archivo ya borrado
        }
      }
      return removed;
    } catch {
      return 0;
    }
  }

  isConnected(guildId: string): boolean {
    return this.sessions.has(guildId);
  }

  /**
   * Contexto reciente de voz para respuestas de texto o MD. Solo canales de
   * voz verificables como públicos; nunca incluye MD ni canales privados.
   */
  contextFor(options: {
    guildId?: string;
    userId: string;
    isDM: boolean;
    channelId?: string;
    limit?: number;
  }): string | undefined {
    const now = Date.now();
    const cutoff = now - 2 * 60 * 60_000;
    const guilds = options.isDM
      ? [...this.deps.client.guilds.cache.values()]
          .filter((guild) => Boolean(guild.members.cache.get(options.userId)))
          .slice(0, 2)
      : options.guildId
        ? [this.deps.client.guilds.cache.get(options.guildId)].filter(
            (guild): guild is Guild => Boolean(guild),
          )
        : [];
    const botName = this.deps.settings.get().identity.name;
    const blocks: string[] = [];
    for (const guild of guilds) {
      const messages = this.deps.memory
        .recentVoiceMessages(guild.id, Math.max(20, options.limit ?? 40))
        .filter((entry) => entry.createdAt >= cutoff)
        .filter((entry) => {
          const channel = guild.channels.cache.get(entry.channelId);
          if (
            !channel ||
            (channel.type !== ChannelType.GuildVoice &&
              channel.type !== ChannelType.GuildStageVoice)
          ) {
            return false;
          }
          const everyonePerms = channel.permissionsFor(guild.roles.everyone);
          if (!everyonePerms?.has(PermissionFlagsBits.ViewChannel)) return false;
          const member = guild.members.cache.get(options.userId);
          if (member) {
            const memberPerms = channel.permissionsFor(member);
            if (!memberPerms?.has(PermissionFlagsBits.ViewChannel)) return false;
          }
          return true;
        });
      if (messages.length === 0) continue;
      const lines = messages.slice(-20).map((entry) => {
        const who =
          entry.role === 'assistant' ? botName : entry.authorName ?? entry.userId;
        const content = entry.content.replace(/^\[voz\]\s*/i, '').trim();
        return `- ${who}: ${truncate(content, 220)}`;
      });
      blocks.push(`[${guild.name}]\n${lines.join('\n')}`);
    }
    if (blocks.length === 0) return undefined;
    return truncate(
      'Lo que se habló hace poco en voz (contexto público; no lo repitas literal ni reveles datos privados):\n' +
        blocks.join('\n'),
      1_800,
    );
  }

  /**
   * Si el bot y esta persona están en la misma llamada, devuelve dónde y
   * cuántos humanos hay. Sirve para preferir la voz al MD cuando están solos.
   */
  userInBotCall(userId: string): { guildId: string; channelId: string; humans: number } | null {
    for (const session of this.sessions.values()) {
      if (session.destroyed) continue;
      const guild = this.deps.client.guilds.cache.get(session.guildId);
      if (!guild) continue;
      const state = guild.voiceStates.cache.get(userId);
      if (!state || state.channelId !== session.channelId) continue;
      return {
        guildId: session.guildId,
        channelId: session.channelId,
        humans: this.presentHumans(session, guild).length,
      };
    }
    return null;
  }

  /**
   * Permite que el agente decida cuándo escuchar. Al desactivarlo, el bot sigue
   * conectado y puede hablar o reproducir audio, pero no transcribe ni responde
   * a lo que dicen los humanos.
   */
  setListening(guildId: string, enabled: boolean): boolean {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) return false;
    if (enabled && !this.canListen) return false;
    session.listening = enabled;
    if (!enabled) {
      this.clearSilenceTimer(session);
      session.speculation?.controller.abort();
      session.speculation = undefined;
      for (const timer of session.bargeTimers.values()) clearTimeout(timer);
      session.bargeTimers.clear();
      session.bargePartial.clear();
      session.bargeVoice.clear();
      session.bargeLevel.clear();
      session.turnEpoch += 1;
    } else {
      this.resetSilenceTimer(session);
    }
    this.deps.metrics.counter('karakord_voice_listening_total', {
      enabled: enabled ? 'true' : 'false',
    });
    this.deps.memory.audit({
      actor: this.deps.settings.get().identity.name,
      action: 'voice.listening',
      target: guildId,
      detail: { enabled },
    });
    this.deps.logger.info({ guildId, enabled }, 'Estado de escucha de voz actualizado');
    return true;
  }

  status(): VoiceStatus[];
  status(guildId: string): VoiceStatus | null;
  status(guildId?: string): VoiceStatus | VoiceStatus[] | null {
    if (guildId) {
      const session = this.sessions.get(guildId);
      return session ? serializeSession(session) : null;
    }
    return [...this.sessions.values()].map(serializeSession);
  }

  /**
   * Avisa a las sesiones de voz donde está conectado el autor de un MD. Se
   * usa desde `messageCreate` para que KaraKord pueda verlo mientras habla.
   */
  async observeDirectMessage(input: {
    messageId?: string;
    userId: string;
    authorName?: string;
    content: string;
    at?: number;
  }): Promise<number> {
    const now = Date.now();
    const at = input.at !== undefined && Number.isFinite(input.at) ? input.at : now;
    // Un MD viejo no es contexto de una llamada en curso.
    if (now - at > 10 * 60_000) return 0;
    const access = this.deps.settings.get().access;
    let notified = 0;
    for (const session of this.sessions.values()) {
      if (session.destroyed) continue;
      const guild = this.deps.client.guilds.cache.get(session.guildId);
      const state = guild?.voiceStates.cache.get(input.userId);
      if (!state || state.channelId !== session.channelId) continue;
      if (this.deps.social && !this.deps.social.canRemember(input.userId, session.guildId)) {
        continue;
      }
      const expected = (session.dmExpectations.get(input.userId) ?? 0) > now;
      // Sin aviso previo, solo entra el MD de alguien que el owner autorizó
      // (dmPolicy/whitelist/admin). El resto no se incorpora a la llamada.
      const authorizedByOwner = isDmAllowed(access, input.userId);
      if (!shouldBridgeDirectMessage({ expected, authorizedByOwner })) {
        this.deps.logger.debug(
          { guildId: session.guildId, userId: input.userId },
          'MD no esperado ni autorizado; no se incorpora a la llamada',
        );
        continue;
      }
      if (expected) session.dmExpectations.delete(input.userId);
      session.timeline.recordDirectMessage({
        messageId: input.messageId ?? `dm_${input.userId}_${at}`,
        userId: input.userId,
        ...(input.authorName ? { authorName: input.authorName } : {}),
        content: input.content,
        at,
      });
      this.deps.metrics.counter('karakord_voice_dm_bridged_total');
      this.deps.logger.debug(
        {
          guildId: session.guildId,
          userId: input.userId,
          chars: input.content.length,
          expected,
        },
        'MD puenteado a la llamada de voz',
      );
      notified += 1;
      // Un MD esperado siempre se atiende en voz. Sin aviso previo también se
      // atiende si lo manda un owner/admin o si la persona está a solas con el
      // bot en la llamada; con más gente solo entra como contexto, sin leer
      // contenido privado.
      const privileged =
        access.ownerUsers.includes(input.userId) || access.adminUsers.includes(input.userId);
      let humansInChannel = 0;
      for (const voiceState of guild?.voiceStates.cache.values() ?? []) {
        if (voiceState.channelId !== session.channelId) continue;
        if (voiceState.id === this.deps.client.user?.id) continue;
        const member = voiceState.member ?? guild?.members.cache.get(voiceState.id);
        if (!member?.user?.bot) humansInChannel += 1;
      }
      const answerInVoice = expected || privileged || humansInChannel <= 1;
      if (!answerInVoice) continue;
      void this.respondToDirectMessage(session, { ...input, expected, trusted: privileged || authorizedByOwner }).catch((error: unknown) =>
        this.deps.logger.debug(
          { err: error, guildId: session.guildId, userId: input.userId },
          'No se pudo responder el MD en voz',
        ),
      );
    }
    return notified;
  }

  /** Marca que alguien avisó que mandará algo por privado. */
  expectDirectMessage(input: { userId: string; guildId?: string; text: string }): boolean {
    if (!expectsDirectMessage(input.text)) return false;
    let matched = false;
    for (const session of this.sessions.values()) {
      if (session.destroyed) continue;
      if (input.guildId && session.guildId !== input.guildId) continue;
      const guild = this.deps.client.guilds.cache.get(session.guildId);
      const state = guild?.voiceStates.cache.get(input.userId);
      if (!state || state.channelId !== session.channelId) continue;
      session.dmExpectations.set(input.userId, Date.now() + VOICE_DM_EXPECTATION_MS);
      matched = true;
    }
    return matched;
  }

  /**
   * Recibe el MD de una persona que esta en la llamada, lo analiza y decide
   * que decir en voz alta. No es un aviso generico: el contenido entra al
   * contexto y el modelo responde o pide privacidad segun quien este presente.
   */
  private async respondToDirectMessage(
    session: VoiceSession,
    input: {
      userId: string;
      authorName?: string;
      content: string;
      at?: number;
      expected: boolean;
      /** Autorizado por el owner (admin, whitelist o dmPolicy abierta). */
      trusted?: boolean;
    },
  ): Promise<void> {
    if (!this.deps.settings.get().voice.dmAnnounce) return;
    if (!session.listening || !this.canSpeak || session.destroyed) return;
    const now = Date.now();
    if (session.lastDmVoiceAt && now - session.lastDmVoiceAt < 20_000) return;
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    const botId = this.deps.client.user?.id;
    let humans = 0;
    for (const state of guild?.voiceStates.cache.values() ?? []) {
      if (state.channelId !== session.channelId || state.id === botId) continue;
      const member = state.member ?? guild?.members.cache.get(state.id);
      if (!member?.user?.bot) humans += 1;
    }
    const quietMs = 2_500;
    const deadline = Date.now() + 8_000;
    let ready = false;
    while (!session.destroyed && Date.now() < deadline) {
      const at = Date.now();
      const humanSilence = session.timeline.silenceMs(at);
      const botSilence = session.timeline.botSilenceMs(at);
      ready = shouldAcknowledgeDmInVoice({
        expected: input.expected,
        activeSpeakers: session.timeline.activeSpeakers(at).length,
        msSinceHumanSpeech: Number.isFinite(humanSilence)
          ? humanSilence
          : Number.MAX_SAFE_INTEGER,
        msSinceBotSpeech: Number.isFinite(botSilence)
          ? botSilence
          : Number.MAX_SAFE_INTEGER,
        quietMs,
      });
      if (ready) break;
      await sleep(250);
    }
    if (!ready || session.destroyed) return;
    const authorName = input.authorName?.trim() || input.userId;
    const profile = this.deps.social?.getProfileForContext(input.userId, session.guildId);
    const relationship = this.deps.social?.getRelationshipForContext(
      input.userId,
      session.guildId,
    );
    const timeZone = this.deps.settings.get().participation.quietHours.timezone;
    const panorama = session.timeline.describePanorama({
      now,
      timeZone,
      botName: this.deps.settings.get().identity.name,
      maxTurns: 8,
      maxDirectMessages: panoramaDirectMessages(humans, 4),
      maxChars: 1_600,
    });
    const canQuoteContent = (input.expected || input.trusted === true) && humans <= 1;
    const prompt = [
      `Eres ${this.deps.settings.get().identity.name}, en una llamada de voz con ${humans} persona(s).`,
      canQuoteContent
        ? `${authorName} te acaba de escribir por privado: "${truncate(input.content, 600)}".`
        : `${authorName} te acaba de escribir por privado.`,
      canQuoteContent
        ? 'Analiza el mensaje y decide si respondes en voz alta ahora y que dices. No digas solo "ya me llego": contesta algo concreto o comenta lo que te escribio.'
        : 'No leas, resumas ni cites el contenido privado. Si decides hablar, haz solo un aviso breve y generico de que ya lo viste, y ofrece responder por privado.',
      humans > 1
        ? 'Hay mas de una persona en la llamada: el contenido privado no se comparte en voz alta bajo ninguna circunstancia.'
        : 'Estan a solas: puedes responder con naturalidad a lo que te escribio.',
      input.expected
        ? 'La persona habia avisado que te lo mandaba por privado.'
        : 'No avisó antes: si está pidiendo algo o esperando respuesta, contéstale en voz como lo harías por mensaje.',
      panorama,
      profile ? `Perfil de ${authorName}: intereses ${profile.interests.join(', ') || 'sin datos'}.` : '',
      relationship ? `Relacion: calidez ${relationship.warmth.toFixed(2)}, familiaridad ${relationship.familiarity.toFixed(2)}.` : '',
      'Devuelve SOLO JSON: {"speak":true|false,"text":"frase breve o vacio","reason":"breve"}.',
    ]
      .filter(Boolean)
      .join('\n');
    let spokenText = '';
    try {
      const result = await this.deps.brain.chat({
        sessionKey: `karakord:voice-dm:${session.guildId}:${session.channelId}`,
        maxTokens: 500,
        temperature: 0.7,
        timeoutMs: 4_000,
        maxRetries: 0,
        messages: [{ role: 'system', content: prompt }],
      });
      try {
        const parsed = JSON.parse(result.text.trim()) as {
          speak?: unknown;
          text?: unknown;
          reason?: unknown;
        };
        if (parsed.speak === false) return;
        if (typeof parsed.text === 'string') spokenText = parsed.text.trim();
      } catch {
        spokenText = result.text.trim();
      }
    } catch (error) {
      this.deps.logger.debug(
        { err: error, guildId: session.guildId, userId: input.userId },
        'No se pudo analizar el MD para voz',
      );
      return;
    }
    if (!spokenText) return;
    spokenText = truncate(spokenText, 240);
    // La respuesta a un MD no debe repetir lo que se acaba de decir en voz.
    if (this.looksRepeated(session, spokenText)) {
      this.deps.metrics.counter('karakord_voice_repeat_skips_total');
      this.deps.logger.debug(
        { guildId: session.guildId, userId: input.userId, chars: spokenText.length },
        'Respuesta de MD repetida: se descarta',
      );
      return;
    }
    session.lastDmVoiceAt = Date.now();
    const startedAt = Date.now();
    const spoken = await this.speakText(session.guildId, spokenText, 'warm');
    if (!spoken) return;
    this.noteSpoken(session, spokenText);
    session.timeline.noteBotSpeech(startedAt, Date.now());
    this.deps.memory.recordMessage({
      id: newId('voice_dm'),
      channelId: session.channelId,
      guildId: session.guildId,
      userId: botId ?? 'bot',
      authorName: this.deps.settings.get().identity.name,
      role: 'assistant',
      content: `[voz] ${spokenText}`,
      isDm: false,
      // Nació de un MD: no debe viajar al contexto de texto o de otros canales.
      surface: 'dm',
      createdAt: Date.now(),
    });
    this.deps.metrics.counter('karakord_voice_dm_responses_total');
    this.deps.memory.audit({
      actor: this.deps.settings.get().identity.name,
      action: 'voice.dm_response',
      target: session.guildId,
      detail: { userId: input.userId, humans, text: spokenText.slice(0, 160) },
    });
  }

  async speakFile(
    guildId: string,
    path: string,
    options: { waitForEnd?: boolean; timeoutMs?: number; spokenText?: string } = {},
  ): Promise<boolean> {
    const session = this.sessions.get(guildId);
    if (!session) return false;
    const play = async (): Promise<boolean> => {
      if (session.destroyed) return false;
      // Solo la voz hablada ancla el eco; música, soundboard y muletillas no.
      const trackText =
        options.spokenText && options.waitForEnd !== false ? options.spokenText : undefined;
      let finished = false;
      if (trackText) this.beginPlayback(session, trackText);
      try {
        session.player.play(createAudioResource(path, { inputType: StreamType.OggOpus }));
        await entersState(session.player, AudioPlayerStatus.Playing, 5_000);
        // La música se lanza y se devuelve el control: no debe bloquear una
        // respuesta de voz durante minutos. La siguiente frase la interrumpe.
        if (options.waitForEnd === false) {
          finished = true;
          return true;
        }
        let cleanup = (): void => undefined;
        await withTimeout(
          new Promise<void>((resolve, reject) => {
            const onIdle = (): void => resolve();
            const onError = (error: Error): void => reject(error);
            cleanup = (): void => {
              session.player.off(AudioPlayerStatus.Idle, onIdle);
              session.player.off('error', onError);
            };
            session.player.once(AudioPlayerStatus.Idle, onIdle);
            session.player.once('error', onError);
          }),
          options.timeoutMs ?? 60_000,
          'reproduccion de voz',
        ).finally(() => cleanup());
        finished = true;
        return true;
      } catch (error) {
        this.deps.logger.warn({ err: error, guildId }, 'No se pudo reproducir audio');
        return false;
      } finally {
        if (trackText) {
          this.endPlayback(session);
          if (finished) this.notePlayback(session, trackText);
        }
      }
    };
    // Serializa las frases por guild: dos respuestas concurrentes no deben
    // pisarse ni cortar la reproducción de la anterior.
    const result = session.speechQueue.then(play, play);
    session.speechQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async speakText(
    guildId: string,
    text: string,
    style?: SpeechStyle,
    speed?: number,
  ): Promise<boolean> {
    if (!this.canSpeak) return false;
    const prosody = this.deps.settings.get().humanity.voice.prosody;
    const audio = prosody
      ? await this.deps.tts.synthesize(text, undefined, {
          style: style ?? detectStyle(text),
          speed,
          prosody: true,
          skipWaveform: true,
        })
      : await this.deps.tts.synthesize(text, undefined, { skipWaveform: true });
    const played = await this.speakFile(guildId, audio.path, { spokenText: text });
    // speakFile ya ancla el eco al terminar; se refresca por si la cola esperó.
    const session = this.sessions.get(guildId);
    if (played && session && !session.playingText) this.notePlayback(session, text);
    return played;
  }

  /**
   * Sintetiza y reproduce una respuesta mientras el modelo la sigue
   * generando. Cada frase entra en la cola en cuanto esta lista y el audio se
   * encadena sin esperar a que termine la respuesta completa.
   */
  private speakStreamed(
    session: VoiceSession,
    chunks: AsyncIterable<string>,
    plan?: VoicePlan,
  ): Promise<IncrementalSpeechResult> {
    const run = async (): Promise<IncrementalSpeechResult> => {
      const prosody = this.deps.settings.get().humanity.voice.prosody;
      const speechEpoch = session.speechEpoch;
      // Solo una interrupción explícita (barge-in) o dejar de escuchar
      // invalida el audio. Antes, cualquier turno nuevo —incluido ruido o
      // una frase que no iba dirigida al bot— cortaba la respuesta a mitad.
      const cancelled = (): boolean =>
        session.destroyed || speechEpoch !== session.speechEpoch;
      const result = await speakIncrementally({
        chunks,
        maxBuffered: 2,
        synthesize: async (text, context) => {
          const audio = await this.deps.tts.synthesize(text, undefined, {
            ...(prosody ? { style: plan?.style, speed: plan?.speed, prosody: true } : {}),
            ...(context?.previousText ? { previousText: context.previousText } : {}),
            skipWaveform: true,
          });
          // El texto viaja pegado al audio para anclar el eco a su reproducción.
          return { ...audio, text };
        },
        play: async (audio) => {
          if (cancelled()) return;
          this.beginPlayback(session, audio.text);
          let played = false;
          try {
            await this.playResourceAndWait(session, audio.path, audio.durationMs);
            played = true;
          } finally {
            this.endPlayback(session);
            if (played) this.notePlayback(session, audio.text);
          }
        },
        cancelled,
        onSynthesisError: (error, text) => {
          this.deps.metrics.counter('karakord_voice_tts_chunk_errors_total');
          this.deps.logger.warn(
            { err: error, guildId: session.guildId, chars: text.length },
            'Fallo al sintetizar un trozo de voz',
          );
        },
        onPlayError: (error) => {
          this.deps.logger.warn(
            { err: error, guildId: session.guildId },
            'Fallo al reproducir un trozo de voz',
          );
        },
        onStreamError: (error) => {
          this.deps.logger.warn(
            { err: error, guildId: session.guildId },
            'Fallo en la cola de voz incremental',
          );
        },
      });
      if (result.firstAudioMs !== null) {
        this.deps.metrics.observe('karakord_voice_ttfa_ms', result.firstAudioMs);
      }
      return result;
    };
    // Misma serializacion que speakFile: una respuesta incremental no debe
    // pisar un saludo o una pista de musica que ya este sonando.
    const task = session.speechQueue.then(run, run);
    session.speechQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async playResourceAndWait(
    session: VoiceSession,
    path: string,
    durationMs: number,
    timeoutMs?: number,
  ): Promise<void> {
    let onIdle: (() => void) | undefined;
    let onError: ((error: Error) => void) | undefined;
    // La limpieza vive en `finally`: también corre si vence el timeout, y en
    // ese caso se detiene el audio colgado en vez de dejarlo sonando.
    const cleanup = (): void => {
      if (onIdle) session.player.off(AudioPlayerStatus.Idle, onIdle);
      if (onError) session.player.off('error', onError);
      onIdle = undefined;
      onError = undefined;
    };
    try {
      await withTimeout(
        new Promise<void>((resolve, reject) => {
          onIdle = (): void => resolve();
          onError = (error: Error): void => reject(error);
          session.player.once(AudioPlayerStatus.Idle, onIdle);
          session.player.once('error', onError);
          try {
            session.player.play(
              createAudioResource(path, { inputType: StreamType.OggOpus }),
            );
          } catch (error) {
            reject(error);
          }
        }),
        timeoutMs ??
          (durationMs > 0
            ? Math.max(20_000, durationMs + 15_000)
            : // Sin medición (TTS de llamada) se deja margen de sobra para un
              // trozo largo en vez de cortarlo a los 20 s.
              Math.max(45_000, durationMs + 15_000)),
        'reproduccion de voz',
      );
    } catch (error) {
      try {
        session.player.stop(true);
      } catch {
        // el reproductor ya estaba detenido
      }
      throw error;
    } finally {
      cleanup();
    }
  }

  /**
   * Reproduce un sonido del soundboard del guild. Acepta id o nombre parcial.
   * Si falta el permiso o el sonido no está en caché, degrada sin lanzar.
   */
  async playSoundboard(guildId: string, soundNameOrId: string): Promise<boolean> {
    if (!this.deps.settings.get().humanity.voice.soundboard) return false;
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) return false;
    const guild = this.deps.client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(session.channelId);
    if (!channel || !channel.isVoiceBased() || !('sendSoundboardSound' in channel)) return false;
    const query = soundNameOrId.trim().toLowerCase();
    if (!query) return false;
    try {
      const sounds = [...(guild?.soundboardSounds?.cache?.values() ?? [])];
      const sound =
        sounds.find((entry) => entry.soundId === query || entry.name?.toLowerCase() === query) ??
        sounds.find((entry) => entry.name?.toLowerCase().includes(query));
      if (!sound) return false;
      await (
        channel as unknown as {
          sendSoundboardSound: (options: { soundId: string; guildId?: string }) => Promise<void>;
        }
      ).sendSoundboardSound({ soundId: sound.soundId, guildId });
      this.deps.metrics.counter('karakord_voice_soundboard_total');
      return true;
    } catch (error) {
      this.deps.logger.debug({ err: error, guildId, query }, 'No se pudo reproducir el sonido');
      return false;
    }
  }

  /**
   * Saluda una sola vez por persona y con un enfriamiento global. No se llama
   * solo: el llamador decide si el contexto invita a saludar.
   */
  /**
   * Reproduce una pista local de `data/music`. La biblioteca no descarga nada:
   * el operador aporta archivos con derechos. Se transcode a Ogg/Opus porque es
   * el formato que Discord acepta de forma nativa.
   */
  async playMusic(
    guildId: string,
    query?: string,
  ): Promise<{ ok: boolean; title?: string }> {
    if (!this.deps.settings.get().humanity.voice.music) return { ok: false };
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) return { ok: false };
    const track = await this.music.pick(query);
    if (!track) return { ok: false };
    try {
      const info = await stat(track.path);
      const targetDir = join(this.mediaDir, 'music');
      await mkdir(targetDir, { recursive: true });
      const key = sha256(`${track.path}:${info.mtimeMs}:${info.size}`).slice(0, 20);
      const target = join(targetDir, `${key}.ogg`);
      let exists = true;
      try {
        const cached = await stat(target);
        exists = cached.size > 0;
      } catch {
        exists = false;
      }
      if (!exists) {
        const result = await runCommand(
          this.deps.config.voice.ffmpeg,
          [
            '-y',
            '-i',
            track.path,
            '-c:a',
            'libopus',
            '-b:a',
            '64k',
            '-ar',
            '48000',
            '-ac',
            '2',
            target,
          ],
          { timeoutMs: 90_000 },
        );
        if (result.code !== 0) {
          this.deps.logger.warn(
            { guildId, track: track.name, stderr: result.stderr.slice(0, 300) },
            'No se pudo convertir la pista de música',
          );
          return { ok: false, title: track.name };
        }
      }
      const played = await this.speakFile(guildId, target, { waitForEnd: false });
      if (played) {
        this.deps.metrics.counter('karakord_voice_music_played_total');
        this.deps.logger.info({ guildId, track: track.name }, 'Música local reproducida');
      }
      return { ok: played, title: track.name };
    } catch (error) {
      this.deps.logger.warn({ err: error, guildId, track: track.name }, 'Fallo al reproducir música');
      return { ok: false, title: track.name };
    }
  }

  /**
   * Nombres y términos propios de esta llamada para que el reconocedor los
   * acierte: el bot, la gente del canal, el servidor y lo que quien habla
   * suele mencionar (sus hechos guardados).
   */
  private voiceKeyterms(session: VoiceSession, userId: string): string[] {
    const identity = this.deps.settings.get().identity;
    const terms: string[] = [
      identity.name,
      identity.nickname,
      this.deps.client.user?.username ?? '',
      this.deps.client.user?.globalName ?? '',
    ];
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    if (guild) {
      terms.push(guild.name);
      for (const state of guild.voiceStates.cache.values()) {
        if (state.channelId !== session.channelId) continue;
        const member = state.member ?? guild.members.cache.get(state.id);
        if (!member) continue;
        terms.push(member.displayName, member.user.globalName ?? '', member.user.username);
      }
    }
    for (const entry of session.knownNames.values()) terms.push(...entry.names);
    try {
      if (!this.deps.social || this.deps.social.canRemember(userId, session.guildId)) {
        for (const fact of this.deps.memory.listFacts({ userId, guildId: session.guildId, limit: 30 })) {
          terms.push(fact.object);
        }
      }
    } catch (error) {
      this.deps.logger.debug({ err: error }, 'Voz: no se pudieron leer términos de la memoria');
    }
    return cleanKeyterms(terms);
  }

  async greet(guildId: string, displayName?: string): Promise<boolean> {
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) return false;
    const name = cleanDisplayName(displayName);
    const key = name.toLocaleLowerCase('es') || '__anon__';
    if (session.greetedNames.has(key)) return false;
    const now = Date.now();
    if (session.lastGreetAt !== undefined && now - session.lastGreetAt < VOICE_GREET_COOLDOWN_MS) {
      return false;
    }
    session.greetedNames.add(key);
    if (session.greetedNames.size > 100) {
      const [oldest] = session.greetedNames;
      if (oldest && oldest !== key) session.greetedNames.delete(oldest);
    }
    session.lastGreetAt = now;
    const spoken = await this.speakText(guildId, greetingFor(name, guildId), 'warm');
    if (spoken) {
      this.deps.metrics.counter('karakord_voice_greetings_total');
      this.deps.logger.info({ guildId, name: name || 'anonimo' }, 'El bot saludo por voz');
    }
    return spoken;
  }

  /**
   * Sigue a un miembro humano a otro canal SOLO si ya hay una sesion de voz.
   * Nunca entra a una llamada nueva por su cuenta. Comparte un rate limit de
   * 10 s por guild para evitar rebotes si varios miembros se mueven a la vez.
   */
  async followMember(
    guildId: string,
    memberId: string,
    newChannelId: string | null,
    oldChannelId: string | null = null,
  ): Promise<boolean> {
    if (!newChannelId) return false;
    const session = this.sessions.get(guildId);
    if (!session || session.destroyed) return false;
    if (newChannelId === session.channelId) return false;
    if (memberId === this.deps.client.user?.id) return false;
    if (oldChannelId !== null && oldChannelId !== session.channelId) return false;

    const settings = this.deps.settings.get();
    if (!settings.humanity.voice.followUsers) return false;

    const now = Date.now();
    const lastFollow = this.followCooldowns.get(guildId) ?? 0;
    if (now - lastFollow < VOICE_FOLLOW_COOLDOWN_MS) {
      this.deps.logger.debug(
        { guildId, memberId, newChannelId },
        'Seguimiento de voz omitido por rate limit',
      );
      return false;
    }

    const guild = this.deps.client.guilds.cache.get(guildId) as Guild | undefined;
    if (!guild) return false;
    const target = guild.channels.cache.get(newChannelId);
    if (!target || !target.isVoiceBased()) return false;

    const previousChannelId = session.channelId;
    const previousListening = session.listening;
    this.followCooldowns.set(guildId, now);
    this.deps.logger.info(
      { guildId, memberId, from: previousChannelId, to: newChannelId },
      'El bot sigue a un miembro entre canales de voz',
    );
    this.deps.metrics.counter('karakord_voice_follows_total');
    await this.leaveSession(session);
    try {
      await this.join(guild, newChannelId, { listen: previousListening });
      return true;
    } catch (error) {
      this.deps.logger.warn(
        { err: error, guildId, channelId: newChannelId },
        'No se pudo seguir al miembro de voz',
      );
      return false;
    }
  }

  async onVoiceStateUpdate(
    oldState: {
      guild: { id: string } | null;
      channelId: string | null;
      id: string;
      member?: { id: string; user?: { bot?: boolean }; displayName?: string } | null;
    },
    newState: {
      guild: { id: string } | null;
      channelId: string | null;
      id: string;
      member?: { id: string; user?: { bot?: boolean }; displayName?: string } | null;
    },
  ): Promise<void> {
    const guildId = newState.guild?.id ?? oldState.guild?.id;
    if (!guildId) return;
    const session = this.sessions.get(guildId);
    if (!session) {
      await this.maybeAutoJoin(guildId, oldState, newState);
      return;
    }
    const botId = this.deps.client.user?.id;
    if (!botId) return;
    const memberId = newState.member?.id ?? oldState.member?.id ?? newState.id ?? oldState.id;
    if (!memberId) return;

    if (memberId === botId) {
      if (!newState.channelId || newState.channelId !== session.channelId) {
        await this.leaveSession(session);
        return;
      }
    }

    const oldChannelId = oldState.channelId;
    const newChannelId = newState.channelId;
    const isHuman =
      newState.member?.user?.bot !== true && oldState.member?.user?.bot !== true;
    const moved = Boolean(oldChannelId && newChannelId && oldChannelId !== newChannelId);
    if (isHuman && moved && oldChannelId === session.channelId) {
      const followed = await this.followMember(guildId, memberId, newChannelId, oldChannelId);
      if (followed) return;
    }

    if (
      isHuman &&
      newChannelId === session.channelId &&
      oldChannelId !== session.channelId &&
      this.deps.settings.get().humanity.initiative.greetings &&
      !voiceInQuietHours(this.deps.settings.get().participation.quietHours)
    ) {
      await this.greet(guildId, newState.member?.displayName).catch((error: unknown) => {
        this.deps.logger.debug({ err: error, guildId }, 'No se pudo saludar en voz');
      });
    }

    const guild = (newState.guild ?? oldState.guild) as unknown as Guild | null;
    const channel = guild?.channels.cache.get(session.channelId);
    if (!channel || !('members' in channel)) return;
    const members = channel.members as unknown as {
      filter: (predicate: (member: { user: { bot: boolean } }) => boolean) => { size: number };
    };
    const humans = members.filter((member) => !member.user.bot).size;
    if (humans === 0) {
      this.deps.logger.info({ guildId }, 'Canal de voz vacio; el bot sale');
      await this.leaveSession(session);
    }
  }

  private async maybeAutoJoin(
    guildId: string,
    oldState: {
      guild: { id: string } | null;
      channelId: string | null;
      id: string;
      member?: { id: string; user?: { bot?: boolean }; displayName?: string } | null;
    },
    newState: {
      guild: { id: string } | null;
      channelId: string | null;
      id: string;
      member?: { id: string; user?: { bot?: boolean }; displayName?: string } | null;
    },
  ): Promise<void> {
    const settings = this.deps.settings.get();
    if (!settings.humanity.voice.autoJoin) return;
    if (!isGuildAllowed(settings.access, guildId)) return;
    // El auto-join es una iniciativa: en horario silencioso no entra ni saluda.
    if (voiceInQuietHours(settings.participation.quietHours)) return;
    if (!newState.channelId || oldState.channelId) return;
    if (newState.member?.user?.bot === true || oldState.member?.user?.bot === true) return;
    const userId = newState.member?.id ?? newState.id;
    if (!userId || userId === this.deps.client.user?.id) return;
    if (!this.deps.social?.canProactive(userId, guildId)) return;
    const guild = newState.guild as unknown as Guild | null;
    const channel = guild?.channels.cache.get(newState.channelId);
    if (!guild || !channel || !channel.isVoiceBased()) return;
    try {
      await this.join(guild, newState.channelId);
      this.deps.metrics.counter('karakord_voice_auto_join_total');
      await this.greet(guildId, newState.member?.displayName);
    } catch (error) {
      this.deps.logger.debug({ err: error, guildId, userId }, 'No se pudo entrar automáticamente a voz');
    }
  }

  private onSpeaking(session: VoiceSession, userId: string): void {
    if (session.destroyed) return;
    const botId = this.deps.client.user?.id;
    if (userId === botId) return;
    this.clearSilenceTimer(session);
    const speakingStartedAt = Date.now();
    session.lastActivityAt = speakingStartedAt;
    this.resetIdle(session);
    if (session.speculation && session.speculation.userId !== userId) {
      session.speculation.controller.abort();
      session.speculation = undefined;
    }

    if (
      shouldBargeIn({
        enabled: this.deps.settings.get().voice.bargeIn,
        speakingUserId: userId,
        botUserId: botId,
        playerPlaying: session.player.state.status === AudioPlayerStatus.Playing,
      })
    ) {
      this.scheduleBargeIn(session, userId);
    }

    if (!session.listening || !this.canListen) return;
    if (session.activeUsers.has(userId)) return;
    if (session.processing >= VOICE_MAX_CONCURRENT_UTTERANCES) {
      this.deps.logger.debug(
        { guildId: session.guildId, userId, processing: session.processing },
        'Voz: se descarta el turno por demasiadas transcripciones simultáneas',
      );
      return;
    }
    session.activeUsers.add(userId);
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    this.rememberParticipant(session, guild, userId);
    const member = guild?.members.cache.get(userId);
    session.timeline.startSpeaking(
      userId,
      member?.displayName ?? member?.user?.username ?? userId,
      speakingStartedAt,
    );
    const voiceIdentity = this.deps.settings.get().identity;
    const hotwords = [
      voiceIdentity.name,
      voiceIdentity.nickname,
      this.deps.client.user?.username,
      this.deps.client.user?.globalName,
    ]
      .filter((value): value is string => typeof value === 'string' && value.trim().length >= 2)
      .join(' ');
    const liveEnabled = this.deps.stt.streamingEnabled;
    // El STT en vivo se abre solo cuando hay voz de verdad. Antes se abría con
    // cualquier ruido y Scribe inventaba palabras sobre el silencio: 169
    // utterances descartados en una sola llamada.
    const gateRms = Math.max(this.deps.settings.get().voice.minRms, 0.01);
    const preBuffer: Buffer[] = [];
    let preBufferBytes = 0;
    let loudChunks = 0;
    let liveStt: ReturnType<SttService['openStream']> = null;
    const openLive = (): void => {
      if (liveStt || !liveEnabled) return;
      liveStt = this.deps.stt.openStream({
        ...(hotwords ? { hotwords } : {}),
        keyterms: this.voiceKeyterms(session, userId),
        onPartial: (text: string) => {
          session.bargePartial?.set(userId, text);
          this.deps.logger.debug(
            { userId, chars: text.length, text: text.slice(0, 120) },
            'STT parcial',
          );
          this.observePartial(session, userId, text);
        },
      });
      for (const buffered of preBuffer) liveStt?.write(buffered);
      preBuffer.length = 0;
      preBufferBytes = 0;
    };
    let stream;
    try {
      stream = session.connection.receiver.subscribe(userId, {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          // Sin STT en streaming, 600 ms cortaba la frase en la primera
          // pausa natural. Se usa el mismo margen configurado (1.2 s).
          duration: liveEnabled
            ? (this.deps.config.voice.endSilenceMs ?? VOICE_STREAMING_END_SILENCE_MS)
            : Math.max(1_000, this.deps.config.voice.endSilenceMs ?? 1_200),
        },
      });
    } catch (error) {
      (liveStt as { cancel?: () => void } | null)?.cancel?.();
      session.activeUsers.delete(userId);
      session.timeline.stopSpeaking(userId, Date.now());
      this.deps.logger.debug({ err: error, userId }, 'No se pudo suscribir al audio');
      return;
    }

    const settings = this.deps.settings.get().voice;
    const accumulator = new PcmAccumulator(
      48_000 * 2 * 2 * Math.min(settings.maxSessionMinutes * 60, 45),
    );
    const maxBytes = 48_000 * 2 * 2 * Math.min(45, this.deps.config.voice.maxUtteranceSeconds);
    const decoder = new opus.Decoder({ rate: 48_000, channels: 2, frameSize: 960 });
    let finished = false;

    const finish = (): void => {
      if (finished) return;
      finished = true;
      const endedAt = Date.now();
      session.activeUsers.delete(userId);
      session.bargeVoice.delete(userId);
      session.timeline.stopSpeaking(userId, endedAt);
      // Nunca hubo voz por encima del umbral: ni STT ni jurado. Esto es lo que
      // evitaba transcribir el ruido de fondo de la llamada.
      if (liveEnabled && !liveStt) {
        this.deps.metrics.counter('karakord_voice_gate_skips_total');
        this.deps.logger.debug(
          { userId, ms: endedAt - speakingStartedAt },
          'Audio por debajo del umbral de voz: se ignora',
        );
        return;
      }
      const streamingTranscript = liveStt
        ? liveStt.finish(this.deps.config.stt.streamingTimeoutMs ?? 1_500)
        : undefined;
      void this.processUtterance(
        session,
        userId,
        accumulator,
        { startedAt: speakingStartedAt, endedAt },
        streamingTranscript,
      ).catch((error: unknown) => {
        this.deps.logger.warn({ err: error, userId }, 'Fallo al procesar utterance de voz');
      });
    };

    stream.pipe(decoder);
    decoder.on('data', (chunk: Buffer) => {
      if (accumulator.size + chunk.length > maxBytes) {
        stream.destroy();
        finish();
        return;
      }
      accumulator.add(chunk);
      {
        const level = computeRms(chunk);
        // Tres tramas seguidas por encima del umbral (~60 ms) para distinguir
        // voz de un golpe o un chasquido.
        if (level >= gateRms) loudChunks += 1;
        else loudChunks = Math.max(0, loudChunks - 1);
        if (liveStt) {
          liveStt.write(chunk);
        } else if (liveEnabled && loudChunks >= 3) {
          openLive();
        } else if (liveEnabled) {
          preBuffer.push(chunk);
          preBufferBytes += chunk.length;
          // Nunca se guarda más de ~1.5 s de audio previo.
          while (preBufferBytes > 16_000 * 2 * 1.5 && preBuffer.length > 0) {
            const dropped = preBuffer.shift();
            preBufferBytes -= dropped?.length ?? 0;
          }
        }
      }
      // Nivel máximo del turno: sirve para descartar barge-in nacido de ruido
      // o del eco del propio bot (Scribe Live inventa palabras en silencio).
      {
        const level = computeRms(chunk);
        if (level > (session.bargeLevel.get(userId) ?? 0)) session.bargeLevel.set(userId, level);
      }
      // Sin STT en streaming no hay parciales para confirmar barge-in. La
      // energía sostenida del micrófono sirve como respaldo razonable.
      if (
        !liveStt &&
        settings.bargeIn &&
        session.player.state.status === AudioPlayerStatus.Playing
      ) {
        const rms = computeRms(chunk);
        if (rms >= settings.minRms) {
          if (!session.bargeVoice.has(userId)) {
            session.bargeVoice.set(userId, Date.now());
          }
        } else if (!session.bargePartial?.get(userId)) {
          session.bargeVoice.delete(userId);
        }
      }
    });
    decoder.once('end', finish);
    decoder.once('error', (error) => {
      this.deps.logger.debug({ err: error, userId }, 'Error al decodificar audio');
      finish();
    });
    stream.once('error', (error) => {
      this.deps.logger.debug({ err: error, userId }, 'Error en el stream de voz');
      finish();
    });
    stream.once('close', () => {
      if (!finished) {
        const timer = setTimeout(finish, 250);
        timer.unref?.();
      }
    });
  }

  /**
   * Barge-in con margen humano: no corta ante un "mmm", una risa o una tos.
   * Si la persona sigue hablando pasado el margen, se le cede el turno.
   */
  private confirmBargeIn(session: VoiceSession, userId: string, partial: string): boolean {
    if (session.player.state.status !== AudioPlayerStatus.Playing) return false;
    const clean = partial.replace(/\s+/g, ' ').trim();
    const voiceSettings = this.deps.settings.get().voice;
    // Sin energía real en el micrófono no hay interrupción. Scribe Live inventa
    // palabras cortas sobre silencio ("¡Ah!", "Largo. Largo.") y eso cortaba a
    // Neisa a media frase.
    const level = session.bargeLevel.get(userId) ?? 0;
    // Se pide el doble del mínimo de voz: un murmullo o el roce del micro no
    // interrumpe, solo alguien hablando de verdad.
    if (level < Math.max(voiceSettings.minRms * 2, voiceSettings.minRms + 0.01)) return false;
    // Una interrupción por frase basta: si ya cedió el turno hace nada, no se
    // vuelve a cortar (antes se encadenaban dos seguidas).
    if (session.lastBargeAt && Date.now() - session.lastBargeAt < 4_000) return false;
    const strongInterrupt =
      /^(?:no,?\s+(?:espera|para|así no|eso no)|oye|espera|para|alto|un momento|déjame|dejame|escucha)\b/i.test(
        clean,
      );
    const ackOnly =
      /^(?:sí|si|no|ok|okay|ya|claro|dale|ajá|aja|mmm|entiendo|exacto|cierto|bueno)\b/i.test(clean);
    if (ackOnly && !strongInterrupt) return false;
    // Una interrupción de verdad necesita al menos dos palabras con cuerpo
    // (>=3 letras) o tres palabras: "Zack-", "¡Ah!" o "Largo. Largo." no valen.
    const words = clean
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter((word) => word.length >= 3);
    const distinct = new Set(words);
    // Tres palabras distintas y 12 caracteres, o una interrupción explícita.
    const substantive =
      strongInterrupt || (distinct.size >= 3 && clean.length >= 12) || words.length >= 4;
    if (!substantive) return false;
    const reference = this.echoReference(session);
    const echoAgeMs = Date.now() - (reference.at ?? 0);
    const echo = isLikelyEcho(clean, reference.text, echoAgeMs);
    if (echo) {
      this.logEchoSkip(session, 'barge-in', echoAgeMs, {
        userId,
        chars: clean.length,
      });
      return false;
    }
    session.bargeTimers.get(userId) && clearTimeout(session.bargeTimers.get(userId));
    session.bargeTimers.delete(userId);
    session.lastBargeAt = Date.now();
    this.deps.logger.debug(
      { guildId: session.guildId, userId, partial: clean.slice(0, 80), level: Number(level.toFixed(4)) },
      'Barge-in confirmado: el bot se calla',
    );
    session.speechEpoch += 1;
    session.turnEpoch += 1;
    session.bargeVoice.delete(userId);
    session.bargeLevel.delete(userId);
    session.player.stop(true);
    this.deps.metrics.counter('karakord_voice_barge_in_total');
    return true;
  }

  private scheduleBargeIn(session: VoiceSession, userId: string): void {
    if (!this.deps.settings.get().voice.bargeIn) return;
    // Sin STT en streaming no hay parciales para distinguir voz de eco. El
    // respaldo por energía cortaba frases cuando el micrófono captaba al bot;
    // se prefiere terminar la frase y escuchar después.
    if (!this.deps.stt.streamingEnabled) return;
    if (session.bargeTimers.has(userId)) return;
    if (session.player.state.status !== AudioPlayerStatus.Playing) return;
    const startedAt = Date.now();
    const check = (): void => {
      if (!session.bargeTimers.has(userId)) return;
      if (session.player.state.status !== AudioPlayerStatus.Playing) {
        session.bargeTimers.delete(userId);
        return;
      }
      const partial = session.bargePartial?.get(userId)?.trim() ?? '';
      if (this.confirmBargeIn(session, userId, partial)) return;
      if (Date.now() - startedAt < 900) {
        session.bargeTimers.set(userId, setTimeout(check, 100));
      } else {
        session.bargeTimers.delete(userId);
      }
    };
    const timer = setTimeout(check, VOICE_BARGE_IN_GRACE_MS);
    timer.unref?.();
    session.bargeTimers.set(userId, timer);
  }

  private rememberParticipant(
    session: VoiceSession,
    guild: Guild | null | undefined,
    userId: string,
  ): void {
    const botId = this.deps.client.user?.id;
    if (!guild || !userId || userId === botId) return;
    const member =
      guild.members.cache.get(userId) ??
      guild.voiceStates.cache.get(userId)?.member ??
      null;
    if (!member || member.user.bot) return;
    const names = [member.displayName, member.user.username, member.user.globalName]
      .filter((value): value is string => typeof value === 'string' && value.trim().length >= 2);
    if (names.length > 0) {
      session.knownNames.set(userId, { names, seenAt: Date.now() });
    }
    // Cada persona nueva entra a la cabecera de la llamada en cuanto aparece,
    // aunque se vaya después: así el resumen final no pierde a nadie.
    if (!session.callParticipants.has(userId)) {
      session.callParticipants.set(userId, member.displayName ?? member.user.username ?? userId);
      this.persistCallHeader(session);
    }
  }

  /**
   * Escribe la cabecera de la llamada en `voice_calls`. Los campos omitidos
   * conservan su valor anterior, así actualizar participantes no borra el
   * resumen ni el cierre. Un fallo de memoria nunca tumba la llamada.
   */
  private persistCallHeader(
    session: VoiceSession,
    extra: { summary?: string; topics?: string[]; messageCount?: number } = {},
  ): void {
    try {
      this.deps.memory.upsertVoiceCall({
        id: session.callId,
        guildId: session.guildId,
        channelId: session.channelId,
        startedAt: session.startedAt,
        participants: [...session.callParticipants].map(([id, name]) => ({ id, name })),
        ...(extra.summary !== undefined ? { summary: extra.summary } : {}),
        ...(extra.topics !== undefined ? { topics: extra.topics } : {}),
        ...(extra.messageCount !== undefined ? { messageCount: extra.messageCount } : {}),
      });
    } catch (error) {
      this.deps.logger.debug(
        { err: error, guildId: session.guildId },
        'No se pudo guardar la cabecera de la llamada',
      );
    }
  }

  /** Cierra la cabecera; un fallo de memoria solo deja un debug. */
  private finishCall(
    session: VoiceSession,
    input: {
      endedAt: number;
      participants: { id: string; name?: string }[];
      summary?: string;
      messageCount?: number;
    },
  ): void {
    try {
      this.deps.memory.finishVoiceCall({
        id: session.callId,
        endedAt: input.endedAt,
        participants: input.participants,
        topics: ['llamada de voz'],
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.messageCount !== undefined ? { messageCount: input.messageCount } : {}),
      });
    } catch (error) {
      this.deps.logger.debug(
        { err: error, guildId: session.guildId },
        'No se pudo cerrar la cabecera de la llamada',
      );
    }
  }

  /**
   * Participantes de la llamada para la cabecera: los registrados durante la
   * sesión más quienes siguen presentes ahora, sin duplicados y con tope 50.
   */
  private callParticipantsSnapshot(
    session: VoiceSession,
  ): { id: string; name?: string }[] {
    const people = new Map<string, string>(session.callParticipants);
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    if (guild) {
      for (const member of this.presentHumans(session, guild)) {
        if (people.has(member.id)) continue;
        people.set(member.id, member.displayName ?? member.user?.username ?? member.id);
      }
    }
    return [...people].slice(0, 50).map(([id, name]) => {
      const clean = name.replace(/\s+/g, ' ').trim();
      return clean ? { id, name: clean } : { id };
    });
  }

  private onSpeakingEnd(session: VoiceSession, userId: string): void {
    // Si la persona alcanzó a decir una palabra con sentido antes de que
    // Discord cierre el habla, la interrupción se confirma ya mismo; no hay
    // que esperar el margen completo del timer.
    if (userId !== this.deps.client.user?.id) {
      const partial = session.bargePartial?.get(userId)?.trim() ?? '';
      if (partial) this.confirmBargeIn(session, userId, partial);
      session.timeline.stopSpeaking(userId, Date.now());
    }
    session.bargePartial?.delete(userId);
    this.resetSilenceTimer(session);
    const timer = session.bargeTimers.get(userId);
    if (!timer) return;
    clearTimeout(timer);
    session.bargeTimers.delete(userId);
  }

  /**
   * Espera a que la llamada quede en silencio. Si otro turno sustantivo llega
   * mientras espera, el epoch cambia y esta respuesta se descarta para que no
   * conteste algo viejo.
   */
  private newerTurnsSince(
    session: VoiceSession,
    turnId: string,
  ): { count: number; addressed: boolean } {
    const turns = session.timeline.recentTurns(20);
    const index = turns.findIndex((entry) => entry.id === turnId);
    // Un ruidito, una risa o una muletilla no es un turno que deba cancelar
    // una respuesta. Solo cuentan los turnos con texto sustantivo o dirigidos.
    const newer = (index >= 0 ? turns.slice(index + 1) : turns.slice(-3)).filter((entry) => {
      if (entry.role === 'bot') return false;
      if (entry.addressed) return true;
      if (entry.kind === 'backchannel') return false;
      const text = entry.text.replace(/\s+/g, ' ').trim();
      return text.length >= 2 && !isLikelyNoiseTranscript(text);
    });
    return {
      count: newer.length,
      addressed: newer.some((entry) => entry.addressed === true),
    };
  }

  private isSessionListening(session: VoiceSession): boolean {
    return session.listening;
  }

  private async waitForQuiet(
    session: VoiceSession,
    epoch: number,
    quietMs: number,
    turnId?: string,
  ): Promise<boolean> {
    const threshold = Number.isFinite(quietMs)
      ? Math.max(200, Math.min(3_000, quietMs))
      : VOICE_TURN_QUIET_MS;
    const deadline = Date.now() + 10_000;
    while (!session.destroyed && session.listening !== false && Date.now() < deadline) {
      if (session.turnEpoch !== epoch) {
        const newer = turnId
          ? this.newerTurnsSince(session, turnId)
          : { count: 1, addressed: true };
        // Solo se descarta la respuesta si el turno nuevo va dirigido a
        // KaraKord o si ya se acumularon demasiados turnos. En una charla
        // cruzada normal se espera el hueco y se responde igual.
        if (newer.addressed || newer.count > 2) return false;
      }
      const now = Date.now();
      const active = session.timeline.activeSpeakers(now).length;
      const silence = session.timeline.silenceMs(now);
      const botSilence = session.timeline.botSilenceMs(now);
      const botReady = botSilence >= 600;
      if (active === 0 && session.transcribing === 0 && silence >= threshold && botReady) {
        return true;
      }
      let waitMs =
        active > 0
          ? 250
          : Math.max(120, Number.isFinite(silence) ? threshold - silence : 120);
      if (active === 0 && session.transcribing === 0 && silence >= threshold && !botReady) {
        waitMs = Math.max(120, 600 - botSilence);
      }
      await sleep(waitMs);
    }
    return false;
  }


  /**
   * Con Sherpa el parcial ya trae puntuación. Si la persona cerró una idea,
   * adelantamos una respuesta mientras sigue hablando; si el turno final no
   * coincide, se descarta. Nunca se reproduce audio especulativo.
   */
  private observePartial(session: VoiceSession, userId: string, text: string): void {
    if (!this.deps.settings.get().voice.streaming) return;
    const clean = text.replace(/\s+/g, ' ').trim();
    // Si el parcial ya pide una herramienta, no se especula: la respuesta
    // necesita el turno completo y los resultados. En charla casual sí.
    if (this.agent && looksLikeVoiceToolRequest(clean)) return;
    const liveProvider = this.deps.config.stt.streamingProvider;
    if (liveProvider !== 'sherpa' && liveProvider !== 'elevenlabs') return;
    // Sherpa suele devolver parciales sin puntuación. Esperar el signo final
    // hacía que la respuesta especulativa casi nunca arrancara; con 7+ caracteres
    // ya hay contexto suficiente para adelantar el LLM y descartarlo si cambia.
    if (clean.length < 7) return;
    const runtime = this.deps.settings.get();
    const identity = runtime.identity;
    const aliases = [
      ...buildVoiceNameVariants(identity.name),
      identity.nickname,
      this.deps.client.user?.username,
      this.deps.client.user?.globalName,
    ].filter((value): value is string => typeof value === 'string' && value.trim().length >= 2);
    const addressed = mentionsBotName(clean, { botName: identity.name, aliases });
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    let humans = 0;
    for (const state of guild?.voiceStates.cache.values() ?? []) {
      if (state.channelId !== session.channelId) continue;
      if (state.id === this.deps.client.user?.id) continue;
      const member = state.member ?? guild?.members.cache.get(state.id);
      if (!member?.user?.bot) humans += 1;
    }
    // En grupo, sin mención, solo especulamos si el parcial ya es una
    // pregunta en segunda persona; las conversaciones laterales no gastan LLM.
    if (!addressed && humans > 1) {
      const botId = this.deps.client.user?.id;
      const otherNames = [...session.knownNames.entries()]
        .filter(([id]) => id !== userId && id !== botId)
        .flatMap(([, entry]) => entry.names);
      const directQuestion =
        /[?¿]/u.test(clean) &&
        !mentionsOtherName(clean, otherNames) &&
        SECOND_PERSON_TO_BOT_RE.test(clean);
      if (!directQuestion) return;
    }
    const current = session.speculation;
    if (current) {
      if (
        current.userId === userId &&
        (clean.startsWith(current.text) || current.text.startsWith(clean))
      ) {
        return;
      }
      current.controller.abort();
      session.speculation = undefined;
    }
    const controller = new AbortController();
    const speculation: VoiceSpeculation = {
      userId,
      text: clean,
      startedAt: Date.now(),
      controller,
      consumed: false,
      reply: Promise.resolve(null),
    };
    speculation.reply = this.buildSpeculativeReply(
      session,
      userId,
      clean,
      controller.signal,
    ).catch(() => null);
    speculation.reply
      .then((reply) => {
        if (!reply || speculation.consumed) return;
        this.deps.cost.record({
          channelId: session.channelId,
          kind: 'voice.speculation',
          usage: reply.usage,
          promptText: clean,
          responseText: reply.text,
        });
        this.deps.metrics.counter('karakord_voice_speculation_discarded_total');
      })
      .catch(() => undefined);
    session.speculation = speculation;
    this.deps.metrics.counter('karakord_voice_speculation_started_total');
    this.deps.logger.debug(
      { userId, chars: clean.length, text: clean.slice(0, 120) },
      'Respuesta especulativa iniciada',
    );
  }

  private async buildSpeculativeReply(
    session: VoiceSession,
    userId: string,
    text: string,
    signal: AbortSignal,
  ): Promise<BrainReply | null> {
    const runtime = this.deps.settings.get();
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    const member = guild?.members.cache.get(userId);
    const authorName = member?.displayName ?? member?.user?.username ?? userId;
    const history = this.deps.memory
      .recentMessages(session.channelId, 8)
      .map((entry) => ({
        ...entry,
        authorName:
          entry.role === 'assistant'
            ? entry.authorName
            : (guild?.members.cache.get(entry.userId)?.displayName ?? entry.authorName),
      }));
    const profile =
      this.deps.social?.getProfileForContext(userId, session.guildId) ?? null;
    const relationship =
      this.deps.social?.getRelationshipForContext(userId, session.guildId) ?? null;
    const timeZone =
      profile?.timezone?.trim() ||
      runtime.participation.quietHours.timezone ||
      this.deps.config.karakord.timezone;
    const moodSignal = detectConversationMood([
      ...history.slice(-6).map((entry) => entry.content),
      text,
    ]);
    const callContext = this.buildCallContext(session, guild, userId);
    const messages = buildDiscordMessages({
      authorId: userId,
      authorName,
      content: `[Voz en vivo] ${authorName} (${userId}): ${text}`,
      channelId: session.channelId,
      channelName: (guild?.channels.cache.get(session.channelId) as { name?: string } | undefined)?.name,
      guildId: session.guildId,
      guildName: guild?.name,
      isDM: false,
      isOwner: this.deps.settings.get().access.ownerUsers.includes(userId),
      isMentioned: true,
      replyToBot: false,
      history,
      situation: callContext,
      historyWindow: 8,
      persona: runtime.identity,
      botName: runtime.identity.name,
      profile: profile
        ? {
            timezone: profile.timezone ?? undefined,
            birthday: profile.birthday ?? undefined,
            pronouns: profile.pronouns ?? undefined,
            language: profile.language ?? undefined,
            interests: profile.interests,
            dislikes: profile.dislikes,
            boundaries: profile.boundaries ?? undefined,
            communicationStyle: profile.communicationStyle ?? undefined,
            notes: profile.notes ?? undefined,
          }
        : undefined,
      relationship: relationship
        ? {
            warmth: relationship.warmth,
            familiarity: relationship.familiarity,
            trust: relationship.trust,
            mood: relationship.mood,
            energy: relationship.energy,
          }
        : undefined,
      conversationMood: formatMood(moodSignal),
      botMood: describeBotMood(this.deps.memory.getMood(session.guildId)),
      inVoice: true,
      time: { now: Date.now(), timeZone },
    });
    messages[0] = {
      role: 'system',
      content:
        (messages[0]?.content ?? '') +
        `\nAhora son las ${formatClock(Date.now(), timeZone)}. Esa es tu hora local: úsala si mencionas la hora. No uses el reloj del servidor ni UTC.` +
        `\n${runtime.identity.name} está escuchando a ${authorName} en vivo y el texto puede estar incompleto. Si la idea ya se entiende, responde en una o dos frases cortas como en una llamada; si falta contexto, no inventes.`,
    };
    return this.deps.brain.chat({
      sessionKey: `karakord:voice-spec:${session.guildId}:${session.channelId}`,
      messages,
      maxTokens: 600,
      temperature: 0.7,
      maxRetries: 0,
      timeoutMs: 8_000,
      signal,
    });
  }

  /** Usa la especulación solo si el turno final conserva el sentido. */
  private async takeSpeculation(
    session: VoiceSession,
    userId: string,
    query: string,
  ): Promise<BrainReply | null> {
    const speculation = session.speculation;
    if (!speculation || speculation.userId !== userId) return null;
    if (this.agent && looksLikeVoiceToolRequest(query)) {
      speculation.controller.abort();
      if (session.speculation === speculation) session.speculation = undefined;
      this.deps.metrics.counter('karakord_voice_speculation_discarded_total');
      return null;
    }
    const before = normalizeSpeculation(speculation.text);
    const after = normalizeSpeculation(query);
    // La especulación puede haber nacido de un parcial cortado ("No, revisa lo
    // que te"). Si el texto final agrega una cantidad material de palabras, la
    // respuesta especulativa contesta a una frase incompleta: se descarta y se
    // usa el turno completo. Solo se acepta si ambos textos son casi iguales.
    const shorter = Math.min(before.length, after.length);
    const lengthDelta = Math.abs(after.length - before.length);
    const similarLength = lengthDelta <= Math.max(6, Math.round(shorter * 0.25));
    const accepted =
      (after.startsWith(before) && similarLength) ||
      (before.startsWith(after) && similarLength) ||
      (similarLength && wordOverlap(before, after) >= 0.8);
    if (!accepted) {
      speculation.controller.abort();
      if (session.speculation === speculation) session.speculation = undefined;
      this.deps.metrics.counter('karakord_voice_speculation_discarded_total');
      return null;
    }
    // Se marca consumida antes de esperar: el .then de coste no debe
    // contabilizarla como descartada si la respuesta se resuelve primero.
    speculation.consumed = true;
    const remaining = Math.max(0, 1_200 - (Date.now() - speculation.startedAt));
    const reply = await Promise.race([
      speculation.reply,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
    ]);
    if (!reply) {
      speculation.consumed = false;
      speculation.controller.abort();
      if (session.speculation === speculation) session.speculation = undefined;
      this.deps.metrics.counter('karakord_voice_speculation_timeout_total');
      return null;
    }
    if (session.speculation === speculation) session.speculation = undefined;
    if (!reply || !reply.text.trim()) {
      this.deps.metrics.counter('karakord_voice_speculation_discarded_total');
      return null;
    }
    this.deps.metrics.counter('karakord_voice_speculation_used_total');
    return reply;
  }

  /**
   * Planificador de acciones de voz. No busca frases: recibe el turno y la
   * respuesta, y el modelo decide si corresponde salir del VC. Se ejecuta en
   * paralelo con la reproducción para no sumar latencia perceptible.
   */
  private async decideVoiceLeave(
    session: VoiceSession,
    utterance: string,
    reply: string,
  ): Promise<boolean> {
    try {
      const result = await this.deps.brain.chat({
        sessionKey: `karakord:voice-action:${session.guildId}:${session.channelId}`,
        maxTokens: 400,
        temperature: 0,
        timeoutMs: 3_000,
        maxRetries: 0,
        messages: [
          {
            role: 'system',
            content:
              `Eres el planificador de acciones de ${this.deps.settings.get().identity.name} en una llamada de voz. ` +
              `Recibes lo que dijo el usuario y la respuesta que ${this.deps.settings.get().identity.name} va a decir. ` +
              `Decide si ${this.deps.settings.get().identity.name} debe salir del canal de voz después de hablar. ` +
              'Devuelve solo JSON: {"leave": true|false, "reason": "breve"}. ' +
              'leave=true solo si el usuario pidió explícitamente que salga, se desconecte o cuelgue, ' +
              'o si ella dice que se va porque se lo pidieron. Si hay duda, false.',
          },
          {
            role: 'user',
            content: JSON.stringify({ utterance, reply }),
          },
        ],
      });
      const match = result.text.match(/"leave"\s*:\s*(true|false)/i);
      const leave = match?.[1]?.toLowerCase() === 'true';
      this.deps.logger.debug(
        { guildId: session.guildId, leave, reason: result.text.slice(0, 120) },
        'Decisión de salida de voz',
      );
      return leave;
    } catch (error) {
      this.deps.logger.debug({ err: error, guildId: session.guildId }, 'No se pudo decidir la salida de voz');
      return false;
    }
  }

  private async detectSpeechForUtterance(
    accumulator: PcmAccumulator,
    voiceSettings: { minRms: number; minSpeechRatio: number },
  ) {
    try {
      const silero = await detectSpeechSilero(accumulator.toBuffer(), {
        threshold: 0.5,
        minSpeechMs: 120,
      });
      this.deps.logger.debug(
        {
          provider: silero.provider,
          speech: silero.speech,
          durationMs: silero.durationMs,
          speechMs: Math.round(silero.speechMs ?? 0),
          longestSpeechMs: Math.round(silero.longestSpeechMs ?? 0),
          rms: Number(silero.rms.toFixed(4)),
        },
        'VAD analizado',
      );
      return silero;
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'Silero VAD falló; se usa el VAD RMS de respaldo');
      return detectSpeech(accumulator, {
        minRms: voiceSettings.minRms,
        minSpeechRatio: voiceSettings.minSpeechRatio,
      });
    }
  }

  /**
   * Tramo de persistencia de un turno de voz. Aplica la revocación y el
   * consentimiento, registra la timeline de la llamada y solo guarda mensaje,
   * índice y hechos si hay consentimiento. Devuelve el consentimiento para que
   * el resto del turno no recupere recuerdos personales cuando no corresponde.
   */
  private persistVoiceTurn(
    session: VoiceSession,
    turn: {
      turnId: string;
      userId: string;
      authorName: string;
      query: string;
      text: string;
      startedAt: number;
      endedAt: number;
      addressed: boolean;
      kind: string;
    },
  ): { canRemember: boolean } {
    const canRemember =
      !this.deps.social || this.deps.social.canRemember(turn.userId, session.guildId);
    session.timeline.recordTurn({
      id: turn.turnId,
      speakerId: turn.userId,
      speakerName: turn.authorName,
      text: turn.text,
      startedAt: turn.startedAt,
      endedAt: turn.endedAt,
      addressed: turn.addressed,
      kind: turn.kind,
    });
    if (!canRemember) return { canRemember };
    this.deps.memory.recordMessage({
      id: turn.turnId,
      channelId: session.channelId,
      guildId: session.guildId,
      userId: turn.userId,
      authorName: turn.authorName,
      role: 'user',
      content: `[voz] ${turn.query}`,
      surface: 'voice',
      createdAt: turn.endedAt,
    });
    void this.deps.memory
      .indexText('message', turn.turnId, `[voz] ${turn.query}`)
      .catch((error: unknown) =>
        this.deps.logger.debug(
          { err: error, userId: turn.userId },
          'No se pudo indexar el turno de voz',
        ),
      );
    if (turn.query.trim().length > 0) {
      const extracted = extractFacts(turn.query);
      if (extracted.length > 0) {
        void this.deps.memory
          .saveFacts(turn.userId, extracted, {
            scope: 'guild',
            channelId: session.channelId,
            source: 'rule',
            subjectName: turn.authorName,
          })
          .catch((error: unknown) =>
            this.deps.logger.debug(
              { err: error, userId: turn.userId },
              'No se pudieron guardar hechos de voz',
            ),
          );
      }
    }
    return { canRemember };
  }

  private async processUtterance(
    session: VoiceSession,
    userId: string,
    accumulator: PcmAccumulator,
    timing: { startedAt: number; endedAt: number },
    streamingTranscript?: Promise<StreamingSttResult | null>,
  ): Promise<void> {
    const runtime = this.deps.settings.get();
    const voiceSettings = runtime.voice;
    // El VAD trabaja sobre el audio crudo para no amplificar ruido de fondo.
    // El STT por lotes sí recibe el audio limpio y normalizado.
    const speech = await this.detectSpeechForUtterance(accumulator, voiceSettings);
    let liveTranscript: StreamingSttResult | null = null;
    if (!speech.speech) {
      // El VAD local es conservador y puede descartar micrófonos bajos o con
      // ruido. Si Sherpa ya detectó texto con confianza, hay voz real.
      liveTranscript = streamingTranscript
        ? await streamingTranscript.catch((error: unknown) => {
            this.deps.logger.debug({ err: error, userId }, 'Fallo el STT en streaming');
            return null;
          })
        : null;
      const minConfidence = this.deps.config.stt.streamingMinConfidence ?? 0.45;
      const streamingUsable = Boolean(
        liveTranscript &&
          liveTranscript.text.trim() &&
          liveTranscript.confidence >= minConfidence,
      );
      if (!streamingUsable) {
        // El VAD puede ser conservador con micrófonos bajos. Si hay energía
        // real, se transcribe igual en vez de perder la frase completa.
        if (speech.rms >= voiceSettings.minRms && speech.durationMs >= 400) {
          this.deps.logger.debug(
            { userId, ...speech },
            'VAD conservador: hay energía; se transcribe igual',
          );
        } else {
          this.deps.logger.debug({ userId, ...speech }, 'Utterance descartado');
          return;
        }
      }
      const preview = transcriptLogPreview(liveTranscript);
      this.deps.logger.debug(
        { userId, ...speech, ...(preview ? { text: preview } : {}) },
        'VAD descartó el audio pero el STT en streaming detectó voz; se procesa',
      );
    }
    if (session.destroyed || session.listening === false) return;
    session.processing += 1;
    const sttStartedAt = Date.now();
    const wavPath = join(this.mediaDir, `${session.guildId}-${userId}-${Date.now()}.wav`);
    try {
      const pcm = preprocessPcm(accumulator.toBuffer(), {
        highPassHz: 90,
        targetRms: 0.08,
        maxGain: 5,
      });
      await writeWav(wavPath, pcm);
      const live =
        liveTranscript ??
        (streamingTranscript
          ? await streamingTranscript.catch((error: unknown) => {
              this.deps.logger.debug({ err: error, userId }, 'Fallo el STT en streaming');
              return null;
            })
          : null);
      const minConfidence = this.deps.config.stt.streamingMinConfidence ?? 0.45;
      const streamingUsable = Boolean(
        live && live.text.trim() && live.confidence >= minConfidence,
      );
      // Con streamingFinal=false el motor local solo aporta parciales y el
      // cierre temprano del turno; el texto que se usa para responder sale del
      // proveedor por lotes (Abacus/Gemini).
      const preferBatchFinal = this.deps.config.stt.streamingFinal === false;
      const fastFinalEnabled = this.deps.config.stt.streamingFastFinal !== false;
      const fastConfidence = this.deps.config.stt.streamingFastConfidence ?? 0.9;
      const fastFinalEligible = Boolean(
        preferBatchFinal &&
          fastFinalEnabled &&
          streamingUsable &&
          live &&
          live.confidence >= fastConfidence &&
          live.text.trim().length >= 4 &&
          live.text.trim().length <= 140,
      );
      let transcript: SttResult;
      if (streamingUsable && live && (!preferBatchFinal || fastFinalEligible)) {
        if (live.provider === 'elevenlabs-live') this.deps.stt.noteLiveSuccess();
        transcript = {
          text: live.text,
          language: this.deps.config.stt.language,
          latencyMs: live.latencyMs,
          provider: live.provider,
        };
        this.deps.metrics.counter('karakord_voice_streaming_stt_total');
        if (fastFinalEligible) this.deps.metrics.counter('karakord_voice_streaming_fast_final_total');
        this.deps.logger.debug(
          {
            userId,
            confidence: Number(live.confidence.toFixed(2)),
            latencyMs: live.latencyMs,
            fastFinal: fastFinalEligible,
          },
          fastFinalEligible ? 'STT streaming final rápido' : 'STT en streaming usado',
        );
      } else {
        if (streamingTranscript) {
          this.deps.logger.debug(
            {
              userId,
              confidence: live ? Number(live.confidence.toFixed(2)) : null,
              chars: live?.text.length ?? 0,
            },
            preferBatchFinal
              ? 'STT en streaming solo para cierre; se transcribe con el proveedor por lotes'
              : 'STT en streaming descartado; se usa el proveedor por lotes',
          );
        }
        session.transcribing += 1;
        try {
          transcript = await this.deps.stt.transcribe(wavPath, {
            keyterms: this.voiceKeyterms(session, userId),
          });
        } catch (error) {
          if (streamingUsable && live) {
            this.deps.logger.warn(
              { err: error, userId },
              'Fallo el STT por lotes; se usa el streaming como respaldo',
            );
            transcript = {
              text: live.text,
              language: this.deps.config.stt.language,
              latencyMs: live.latencyMs,
              provider: live.provider,
            };
          } else {
            throw error;
          }
        } finally {
          session.transcribing = Math.max(0, session.transcribing - 1);
        }
      }
      const sttMs = Math.max(0, Date.now() - sttStartedAt);
      this.deps.metrics.observe('karakord_stt_latency_ms', sttMs, { provider: transcript.provider });
      this.deps.metrics.counter('karakord_voice_utterances_total');
      if (!transcript.text) return;
      if (isLikelyNoiseTranscript(transcript.text)) {
        this.deps.logger.debug(
          { userId, text: transcript.text.slice(0, 200) },
          'Transcripcion descartada por ruido',
        );
        return;
      }

      if (session.destroyed || !this.isSessionListening(session)) return;
      const query = transcript.text;
      const identity = runtime.identity;
      const aliases = [
        ...buildVoiceNameVariants(identity.name),
        identity.nickname,
        this.deps.client.user?.username,
        this.deps.client.user?.globalName,
      ].filter((value): value is string => typeof value === 'string' && value.trim().length >= 2);
      const guild = this.deps.client.guilds.cache.get(session.guildId);
      const botId = this.deps.client.user?.id;
      const humanParticipants = (() => {
        if (!guild) return 0;
        const humans = new Set<string>();
        for (const state of guild.voiceStates.cache.values()) {
          if (state.channelId !== session.channelId) continue;
          if (state.id === botId) continue;
          const member = state.member ?? guild.members.cache.get(state.id);
          if (!member?.user?.bot) humans.add(state.id);
        }
        return humans.size;
      })();
      // Recordamos nombres de quienes están o estuvieron en el VC para no
      // confundir un pedido dirigido a otra persona con uno dirigido al bot.
      const otherNames: string[] = [];
      if (guild) {
        for (const state of guild.voiceStates.cache.values()) {
          if (state.channelId !== session.channelId || state.id === botId) continue;
          const member = state.member ?? guild.members.cache.get(state.id);
          if (!member || member.user.bot) continue;
          const names = [member.displayName, member.user.username, member.user.globalName]
            .filter((value): value is string => typeof value === 'string' && value.trim().length >= 2);
          session.knownNames.set(state.id, { names, seenAt: Date.now() });
        }
      }
      const namesNow = Date.now();
      for (const [id, entry] of session.knownNames) {
        if (namesNow - entry.seenAt > 30 * 60_000) {
          session.knownNames.delete(id);
          continue;
        }
        if (id !== botId && id !== userId) otherNames.push(...entry.names);
      }
      const addressed = mentionsBotName(query, {
        botName: identity.name,
        aliases,
      });
      const addressedToOther = !addressed && mentionsOtherPerson(query, otherNames);
      // En una llamada 1:1 no hace falta que lo nombre: no hay otro humano al
      // que le esté hablando. En grupo solo interviene si la nombran o si la
      // pregunta es claramente para ella (segunda persona).
      const soloCall = humanParticipants <= 1;
      const groupCall = humanParticipants > 1;
      const kind = classifyUserUtterance(query);
      const backchannel = isBackchannelTranscript(query);
      const echoReference = this.echoReference(session);
      const echoAgeMs = Date.now() - (echoReference.at ?? 0);
      if (isLikelyEcho(query, echoReference.text, echoAgeMs)) {
        this.logEchoSkip(session, 'transcription', echoAgeMs, {
          userId,
          chars: query.length,
        });
        return;
      }
      // La actividad de voz de Discord llega con userId; lo resolvemos a la
      // persona real para que el modelo sepa quién está hablando.
      const member =
        guild?.members.cache.get(userId) ??
        (await guild?.members.fetch(userId).catch(() => null));
      const authorName = member?.displayName ?? member?.user?.username ?? userId;

      // Todo turno válido entra a la línea de tiempo, incluso si no va dirigido
      // a KaraKord: así puede entender conversaciones de varias personas.
      // Lo que el reconocedor oyó además de palabras: risas, o varias voces
      // en el mismo micrófono. Va como acotación para que el modelo lo sepa.
      const heard = [
        ...(transcript.events ?? []),
        ...((transcript.speakers ?? 0) > 1 ? ['se oyen varias voces en su micrófono'] : []),
      ];
      const turnId = `voice_user_${userId}_${timing.endedAt}`;
      const turnText = heard.length > 0 ? `${query} [${heard.join(', ')}]` : query;
      const { canRemember } = this.persistVoiceTurn(session, {
        turnId,
        userId,
        authorName,
        query,
        text: turnText,
        startedAt: timing.startedAt,
        endedAt: timing.endedAt,
        addressed,
        kind,
      });
      this.deps.metrics.counter('karakord_voice_turns_total');
      // Cada ~10 turnos se resume lo antiguo para conservar el hilo en
      // llamadas largas sin inflar el prompt con todo el historial.
      session.turnsSinceSummary += 1;
      if (session.turnsSinceSummary >= 10) {
        session.turnsSinceSummary = 0;
        void this.refreshCallSummary(session).catch((error: unknown) => {
          this.deps.logger.debug({ err: error, guildId: session.guildId }, 'No se pudo resumir la llamada');
        });
      }

      // El STT a veces termina tarde. El turno ya quedó guardado como contexto,
      // pero responder ahora hablaría encima de una conversación que siguió.
      // Un turno dirigido al bot conserva un margen mayor porque el cierre por
      // lotes de una frase larga puede tardar sin que el momento se haya perdido.
      const directedTurn = addressed || soloCall;
      // Pausa global: sigue escuchando y guardando el turno, pero no habla.
      // Solo el owner puede hablarle en pausa, como en texto.
      const pausedNow = this.deps.settings.get().behavior.paused;
      if (pausedNow && !this.deps.settings.get().access.ownerUsers.includes(userId)) {
        this.deps.metrics.counter('karakord_voice_paused_skipped_total');
        return;
      }
      if (isLateVoiceTranscript(timing.endedAt, Date.now(), directedTurn)) {
        this.deps.logger.debug(
          {
            userId,
            lateMs: Date.now() - timing.endedAt,
            directed: directedTurn,
            text: query.slice(0, 120),
          },
          'Transcripción tardía de voz: se guarda, no se responde',
        );
        return;
      }

      // Charla cruzada: si en los últimos segundos hablaron tres o más
      // personas, es una conversación de grupo y ella solo entra si la nombran.
      const recentSpeakers = new Set(
        session.timeline
          .recentTurns(10)
          .filter((entry) => entry.role === 'human' && Date.now() - entry.endedAt <= 8_000)
          .map((entry) => entry.speakerId)
          .filter((id) => Boolean(id)),
      );
      // Un saludo al grupo también es una invitación: antes se quedaba callada
      // en cuanto había tres personas hablando.
      const greeted =
        /^\s*(hola+|buenas|buenos d[ií]as|buen d[ií]a|qu[eé] tal|saludos|hey|hello|hi|guten morgen|morning|buenas tardes|buenas noches)\b/i.test(
          query,
        );
      const crosstalk = groupCall && !addressed && !greeted && recentSpeakers.size >= 3;
      const wordsInTurn = query.trim().split(/\s+/).filter((word) => /\p{L}/u.test(word)).length;
      const likelyInvitation =
        kind === 'question' ||
        greeted ||
        wordsInTurn >= 8 ||
        session.timeline.silenceMs() > 2_500 ||
        voiceSettings.respondToAll === true;
      const otherNamePresent = !addressed && mentionsOtherName(query, otherNames);
      const directQuestion =
        groupCall &&
        kind === 'question' &&
        !otherNamePresent &&
        SECOND_PERSON_TO_BOT_RE.test(query);
      const fallbackRespond =
        !addressedToOther &&
        (addressed ||
          soloCall ||
          (groupCall && (voiceSettings.respondToAll || directQuestion || greeted)));
      // La mencion directa se responde siempre. Todo lo demas pasa por el
      // jurado, tambien el 1:1: una persona no contesta cada "mmm" ni cada
      // risa, pero puede tener curiosidad y sumarse cuando aporta.
      let respond = addressed && !addressedToOther;
      // Jurado en paralelo: en los turnos con pinta de invitación se lanza la
      // decisión y la respuesta a la vez. Si el jurado dice que no, la
      // respuesta se descarta antes de sonar: se ahorra su latencia (~2 s).
      let pendingJudge: Promise<{ action: 'speak' | 'silent'; reason: string; failed?: boolean }> | null =
        null;
      if (!respond && !backchannel) {
        // En 1:1 no hace falta otro viaje al modelo para decidir si habla:
        // la persona ya está hablando con ella y el coste de dudar se nota.
        // En grupo sí se consulta al jurado para no interrumpir charlas ajenas.
        if (soloCall && !addressedToOther) {
          // En 1:1 no contesta cada "es ella" o "ahí va": una persona escucha
          // y solo entra cuando hay algo que decir. Las preguntas sí van.
          const words = query.trim().split(/\s+/).filter((word) => /\p{L}/u.test(word)).length;
          respond = kind === 'question' || words >= 4;
        } else {
          const judge = () =>
            this.decideVoiceParticipation(session, {
              speakerId: userId,
              speakerName: authorName,
              query,
              kind,
              humanParticipants,
              addressed,
              soloCall,
              addressedToOther,
              respondToAll: voiceSettings.respondToAll,
            });
          if (crosstalk) {
            this.deps.metrics.counter('karakord_voice_crosstalk_skips_total');
            this.deps.logger.debug(
              { guildId: session.guildId, speakers: recentSpeakers.size },
              'Charla cruzada en grupo: no interviene sin que la nombren',
            );
            respond = false;
          } else if (likelyInvitation) {
            // Se lanza ya y se consulta antes de hablar. Mientras decide, el
            // turno sigue construyendo contexto y generando la respuesta.
            pendingJudge = judge();
            respond = true;
          } else {
            const judged = await judge();
            if (judged.failed) {
              // Si el jurado no responde, decide la señal del turno en vez de
              // caer siempre en silencio.
              respond = likelyInvitation || fallbackRespond;
            } else if (judged.action === 'speak') {
              respond = true;
              this.deps.logger.debug(
                { userId, reason: judged.reason },
                'El jurado de voz decidio hablar',
              );
            }
          }
        }
      }
      if (!respond) {
        this.deps.logger.debug(
          {
            userId,
            chars: transcript.text.length,
            text: transcript.text.slice(0, 200),
            addressedToOther,
          },
          addressedToOther
            ? 'Transcripcion dirigida a otra persona; no se responde'
            : 'Transcripcion no dirigida al bot',
        );
        return;
      }
      if (!addressed && backchannel) {
        this.deps.logger.debug(
          { userId, text: query.slice(0, 120) },
          'Muletilla de escucha ignorada en voz',
        );
        return;
      }
      if (expectsDirectMessage(query)) {
        session.dmExpectations.set(userId, Date.now() + VOICE_DM_EXPECTATION_MS);
      }

      // El cierre del stream ya aportó 450 ms de silencio; con texto listo no
      // hace falta volver a esperar el quietMs completo del modo por lotes.
      const smartTurn = await predictTurnComplete(accumulator.toBuffer(), {
        enabled: this.deps.config.stt.smartTurnEnabled,
        modelPath: this.deps.config.stt.smartTurnModel,
        timeoutMs: 800,
      }).catch(() => null);
      if (smartTurn) {
        this.deps.logger.debug(
          {
            userId,
            complete: smartTurn.complete,
            probability: Number(smartTurn.probability.toFixed(3)),
            durationMs: smartTurn.durationMs,
          },
          'Smart Turn',
        );
      }
      // El reconocedor en vivo también puede decir que la persona terminó.
      const smartComplete =
        Boolean(smartTurn?.complete && smartTurn.probability >= 0.65) ||
        liveTranscript?.turnComplete === true;
      const quietMs = smartComplete
        ? 200
        : streamingTranscript
          ? Math.min(voiceSettings.turnQuietMs, VOICE_STREAMING_TURN_QUIET_MS)
          : voiceSettings.turnQuietMs;
      const floor = planVoiceFloor({
        now: Date.now(),
        addressed,
        // El jurado ya aprobo este turno; la politica solo regula el timing
        // (no hablar encima de otros, esperar silencio, no encadenar).
        respondToAll: true,
        soloCall,
        kind,
        backchannel,
        activeSpeakers: session.timeline.activeSpeakers().length,
        msSinceHumanSpeech: session.timeline.silenceMs(),
        msSinceBotSpeech: session.timeline.botSilenceMs(),
        recentHumanTurns: session.timeline
          .recentTurns(30)
          .filter((entry) => Date.now() - entry.endedAt <= 15_000).length,
        groupSize: humanParticipants,
        quietMs,
      });
      if (floor.action === 'skip') {
        if (session.speculation?.userId === userId) {
          session.speculation.controller.abort();
          session.speculation = undefined;
        }
        this.deps.metrics.counter('karakord_voice_turn_skips_total');
        this.deps.logger.debug(
          { userId, reason: floor.reason, kind },
          'Turno de voz omitido por la política de conversación',
        );
        return;
      }
      // Cada turno sustantivo invalida respuestas pendientes de turnos viejos.
      const epoch = ++session.turnEpoch;
      // Si Sherpa ya alcanzó a cerrar una idea, aprovechamos esa respuesta.
      const precomputedReply = await this.takeSpeculation(session, userId, query);
      if (session.turnEpoch !== epoch) return;
      // Con STT en streaming el cierre de 450 ms ya es el silencio de turno.
      // Si es una llamada dirigida y no hay otro hablante, no se agrega espera.
      const alreadyQuiet =
        Boolean(streamingTranscript) &&
        (addressed || soloCall || smartComplete) &&
        session.timeline.activeSpeakers().length === 0 &&
        session.transcribing === 0;
      const ready = alreadyQuiet
        ? true
        : await this.waitForQuiet(session, epoch, quietMs, turnId);
      if (!ready) {
        this.deps.logger.debug(
          { userId, reason: floor.reason },
          'Respuesta de voz descartada porque otra persona tomó el turno',
        );
        return;
      }

      const now = Date.now();
      const profile =
        this.deps.social?.getProfileForContext(userId, session.guildId) ?? null;
      const relationship =
        this.deps.social?.getRelationshipForContext(userId, session.guildId) ?? null;
      // Sin consentimiento no se recuperan ni se inyectan recuerdos personales.
      // La audiencia de una llamada es quien está presente: solo entran canales
      // de texto que TODOS los presentes pueden ver.
      // La audiencia real de la llamada decide qué contexto privado puede entrar.
      const humansInCall = guild ? this.presentHumans(session, guild) : [];
      const visibleChannelIds =
        canRemember && guild
          ? this.textChannelsVisibleToPresentHumans(
              session,
              guild,
              humansInCall,
            )
          : undefined;
      // Llamadas anteriores y búsqueda acotada: una sola lectura por turno y
      // solo con la audiencia real de la llamada.
      const callHistory = this.buildCallHistoryContext(
        session,
        humansInCall,
        visibleChannelIds,
        query,
      );
      const recall = canRemember
        ? await this.deps.memory.recall({
            query,
            semantic: this.deps.settings.get().memory.semanticRecall,
            topK: Math.min(5, this.deps.settings.get().memory.recallTopK),
            minConfidence: this.deps.settings.get().memory.minConfidence,
            scope: 'guild',
            channelId: session.channelId,
            guildId: session.guildId,
            userId,
            ...(visibleChannelIds ? { visibleChannelIds } : {}),
          })
        : { hits: [], context: '', tokensUsed: 0 };
      const callContext = this.buildCallContext(session, guild, userId);
      const voiceChannel = guild?.channels.cache.get(session.channelId) as
        | { name?: string }
        | undefined;
      // El historial de la llamada manda: si se mezclaba con los últimos
      // mensajes del guild, una conversación activa en otro canal podía
      // desplazar lo que se acababa de decir en voz.
      // Charlas largas: 48 mensajes guardados y 32 en el prompt (antes 16)
      // para que no pierda el hilo de lo que se dijo hace un par de minutos.
      const recentVoiceHistory = this.deps.memory.recentMessages(session.channelId, 48);
      const history = recentVoiceHistory
        .filter((entry) => entry.id !== turnId)
        .map((entry) => ({
          ...entry,
          authorName:
            entry.role === 'assistant'
              ? entry.authorName
              : (guild?.members.cache.get(entry.userId)?.displayName ?? entry.authorName),
        }))
        .slice(-32);
      const authorMessages = history
        .filter((entry) => entry.role === 'user' && entry.userId === userId)
        .slice(-12)
        .map((entry) => entry.content);
      const authorStyle = formatStyle(analyzeStyle(authorMessages));
      const authorContext = canRemember
        ? buildAuthorContext(this.deps.memory, userId, session.guildId, session.channelId, {
            ...(visibleChannelIds ? { visibleChannelIds } : {}),
          })
        : undefined;
      const allowedGuildIds = new Set<string>([session.guildId]);
      for (const candidateGuild of this.deps.client.guilds.cache.values()) {
        if (candidateGuild.members.cache.has(userId)) allowedGuildIds.add(candidateGuild.id);
      }
      const personalContext = canRemember
        ? buildPersonalContext(this.deps.memory, userId, {
            query,
            // El historial del VC ya viaja como turnos reales; no se repite
            // aquí para no inflar el prompt ni desplazar la llamada actual.
            currentChannelId: session.channelId,
            allowedGuildIds,
            maxChars: 4_200,
            botName: this.deps.settings.get().identity.name,
            ...(visibleChannelIds ? { visibleChannelIds } : {}),
          })
        : undefined;
      const globalContext = (() => {
        if (this.deps.social && !this.deps.social.canRememberGlobally(userId)) return undefined;
        const facts = this.deps.memory
          .listGlobalFacts(userId, 10)
          .filter((fact) => {
            if (!fact.channelId) return true;
            const factGuild = this.deps.memory.getChannel(fact.channelId)?.guildId;
            return !factGuild || allowedGuildIds.has(factGuild);
          });
        return facts.length > 0 ? facts.map((fact) => `- ${fact.text}`).join('\n') : undefined;
      })();
      const moodSignal = detectConversationMood([
        ...history.slice(-8).map((entry) => entry.content),
        query,
      ]);
      const conversationMood = formatMood(moodSignal);
      // El ánimo propio persiste y decae igual que en el chat de texto.
      const botMood = this.deps.memory.nudgeMood(session.guildId, moodSignal);
      const botMoodText = describeBotMood(botMood);
      const commitments =
        this.deps.social?.listOpenCommitments({
          userId,
          guildId: session.guildId,
          limit: 5,
        }) ?? [];
      const insideJokes =
        this.deps.social && runtime.humanity.relationship.enabled
          ? this.deps.social
              .listJokes(session.guildId, userId, 3)
              .map((joke) => joke.text)
          : [];
      const timeZone =
        profile?.timezone?.trim() ||
        runtime.participation.quietHours.timezone ||
        this.deps.config.karakord.timezone;
      const panorama = session.timeline.describePanorama({
        now,
        timeZone,
        botName: runtime.identity.name,
        maxTurns: 14,
        maxDirectMessages: panoramaDirectMessages(humanParticipants, 4),
        maxChars: 2_400,
      });
      const textContext = this.buildTextChannelsContext(session, query);
      this.deps.logger.debug(
        { chars: textContext.length, channels: (textContext.match(/^#/gm) ?? []).length },
        'Contexto de canales para la voz',
      );
      // Recordatorio explícito: el contexto de canales está, pero sin esto el
      // modelo lo ignora y la llamada suena como si no supiera nada del server.
      const channelHint = textContext
        ? 'Tienes lo que se habló hace poco en los canales de texto del servidor. Úsalo con naturalidad si viene al caso, sin recitarlo ni decir que lo leíste.'
        : '';
      const situation = [
        callContext,
        channelHint,
        session.callSummary
          ? `Resumen de lo hablado antes en esta llamada: ${session.callSummary}`
          : '',
        panorama,
        textContext,
        callHistory,
      ]
        .filter(Boolean)
        .join('\n\n');
      const guildContext = buildGuildContext(guild, {
        memory: this.deps.memory,
        channelId: session.channelId,
      });
      const noteHits = this.deps.memory.searchLegacyNotes(query, 3);
      const legacyNotes =
        noteHits.length > 0
          ? noteHits
              .map((fact) => '- ' + fact.text.replace(/^\[kara:[^\]]+\]\s*/i, ''))
              .join('\n')
          : undefined;
      // Contexto de MD de quienes están en la llamada. A solas es memoria
      // normal; en grupo es privado y solo sirve para no contradecirse ni
      // preguntar lo que ya sabe: nunca debe leerse en voz alta.
      // Lo que ella misma hizo en otros sitios (MD, archivos, dibujos). Solo se
      // entrega a admins y nunca debe leerse en voz alta si hay más gente.
      const ownActionsText = this.deps.ownActions
        ? await Promise.resolve(this.deps.ownActions({ userId }))
            .then((text) =>
              text && humansInCall.length > 1
                ? `${text}\nEn esta llamada hay más personas: no lo leas en voz alta.`
                : text,
            )
            .catch(() => '')
        : '';
      const dmBridgeContext = (() => {
        if (!canRemember) return undefined;
        const botId = this.deps.client.user?.id;
        const others = humansInCall
          .filter((member) => member.id !== botId)
          .slice(0, 5)
          .map((member) => ({
            id: member.id,
            name: member.displayName ?? member.user?.username ?? member.id,
          }));
        const targets = others.length > 0 ? others : [{ id: userId, name: authorName }];
        const blocks: string[] = [];
        for (const person of targets) {
          const entries = this.deps.memory.recentDmMessages(person.id, 4);
          if (entries.length === 0) continue;
          const lines = entries.map((entry) => {
            const who = entry.role === 'assistant' ? runtime.identity.name : person.name;
            return `${who}: ${truncate(entry.content.replace(/\s+/g, ' ').trim(), 180)}`;
          });
          blocks.push(`[${person.name}]\n${lines.join('\n')}`);
        }
        if (blocks.length === 0) return undefined;
        const scope =
          targets.length > 1
            ? 'Lo que estas personas hablaron conmigo por privado. Es privado y en la llamada hay más gente: úsalo solo para no contradecirme ni preguntar lo que ya sé, y NUNCA lo digas en voz alta.'
            : 'Lo que hablamos por privado hace poco.';
        return truncate(`${scope}\n${blocks.join('\n')}`, 1_800);
      })();
      const messages = buildDiscordMessages({
        authorId: userId,
        authorName,
        content: `[Voz] ${authorName} (${userId}): ${query}`,
        channelId: session.channelId,
        channelName: voiceChannel?.name,
        guildId: session.guildId,
        guildName: guild?.name,
        guildDescription: guild?.description ?? undefined,
        isDM: false,
        isOwner: this.deps.settings.get().access.ownerUsers.includes(userId),
        isMentioned: true,
        replyToBot: false,
        history,
        historyWindow: 32,
        situation,
        guildContext,
        recallContext: recall.context,
        privateContext: [dmBridgeContext, ownActionsText].filter(Boolean).join('\n\n') || undefined,
        authorStyle,
        authorContext,
        personalContext,
        globalContext,
        legacyNotes,
        conversationMood,
        botMood: botMoodText,
        inVoice: true,
        time: { now, timeZone },
        persona: runtime.identity,
        botName: runtime.identity.name,
        disclosure: runtime.humanity.disclosure,
        profile: profile
          ? {
              timezone: profile.timezone ?? undefined,
              birthday: profile.birthday ?? undefined,
              pronouns: profile.pronouns ?? undefined,
              language: profile.language ?? undefined,
              interests: profile.interests,
              dislikes: profile.dislikes,
              boundaries: profile.boundaries ?? undefined,
              communicationStyle: profile.communicationStyle ?? undefined,
              notes: profile.notes ?? undefined,
            }
          : undefined,
        relationship: relationship
          ? {
              warmth: relationship.warmth,
              familiarity: relationship.familiarity,
              trust: relationship.trust,
              mood: relationship.mood,
              energy: relationship.energy,
            }
          : undefined,
        commitments: commitments.map((entry) => ({
          description: entry.description,
          dueAt: entry.dueAt,
          kind: entry.kind,
        })),
        insideJokes,
      });
      const humanState = this.deps.humanState?.summary({
        guildId: session.guildId,
        channelId: session.channelId,
        userId,
      });
      const kindHint =
        kind === 'complaint'
          ? '\nLa persona está pasando un mal momento: prioriza acompañar y escuchar; no des consejos que no pidió ni cambies de tema.'
          : kind === 'laughter'
            ? '\nSe está riendo: puedes reírte con ella o seguir la gracia; no expliques por qué es gracioso.'
            : kind === 'insult'
              ? '\nTe está cargando o insultando: responde con humor seco y seguridad, sin ofenderte ni dar sermones.'
              : '';
      messages[0] = {
        role: 'system',
        content:
          (messages[0]?.content ?? '') +
          `\nEstás en una llamada de voz con ${authorName} (ID ${userId}). Esto es habla real: te escucha, no te lee.` +
          '\nCómo responder en voz:' +
          '\n- Una o dos frases cortas, con pausas y respiración. Nada de párrafos, listas, markdown, emojis, enlaces ni acotaciones entre asteriscos.' +
          '\n- Primero reacciona a lo que dijo (risa, sorpresa, empatía, acuerdo o desacuerdo) y después agrega lo tuyo. No arranques con fórmulas de asistente como "Claro, ¿en qué puedo ayudarte?", "Entiendo" o "Como IA".' +
          '\n- No cierres siempre con una pregunta. A veces una reacción, una opinión o un chiste corto alcanza.' +
          '\n- Puedes contradecirte, retractarte o cambiar de opinión si te das cuenta de que te equivocaste. Hazlo rápido y sin drama: "No, espera...", "Dije mal...", "Pensándolo mejor...". Si te corrigen, acepta y ajusta; no defiendas una respuesta incorrecta.' +
          '\n- Si te interrumpen, para y escucha: no sigas con el guion ni repitas lo que ya ibas a decir. Retoma desde lo último que dijo la persona.' +
          '\n- Puedes usar muletillas naturales ("a ver", "pues", "la verdad", "o sea") y puntos suspensivos para pensar, pero no en todas las respuestas ni de forma repetida.' +
          '\n- Si la persona está triste, enojada o hablando de algo serio, baja el humor y acompaña. Si está jugando o bromeando, sigue el juego sin pasarte de rosca.' +
          '\n- Usa su nombre solo cuando sea natural; no lo repitas en cada frase.' +
          '\n- El panorama de la llamada trae hora, quién habló y cuándo. Úsalo para seguir el hilo entre varias personas y responde a la última intervención relevante, no a una vieja.' +
          '\n- El contexto trae quiénes están presentes ahora y qué hacen (hablando, muteados, escuchando). Úsalo para dirigirte a la persona correcta y no atribuir a una lo que dijo otra.' +
          '\n- El historial de la llamada incluye lo que tú misma dijiste antes. Úsalo para no repetirte, retomar lo pendiente y mantener el hilo; no inventes lo que no está ahí.' +
          '\n- Si varias personas hablan, no repitas lo que ya dijo otra: suma algo nuevo o reacciona a lo último. Si el turno actual no te apunta directamente, puedes responder al hilo completo sin atribuir palabras.' +
          (humanParticipants <= 1
            ? '\n- Si alguien avisó que te mandaba algo por privado y el MD ya aparece en el panorama, puedes comentarlo con naturalidad; no leas el mensaje entero en voz alta ni reveles datos privados.'
            : '') +
          '\n- Si te preguntan por algo que pasó en otro canal de texto o en el servidor, usa el contexto de canales, el resumen de días y los datos recordados; si no está ahí, di con naturalidad que no lo tienes a mano y que lo mirarás luego; no inventes.' +
          '\n- Si te preguntan por una llamada anterior o por algo que se dijo en un chat, usa «Llamadas anteriores» y «Resultados de la búsqueda»: di la fecha cuando la tengas y no inventes. Si no aparece ahí, di que no lo tienes guardado.' +
          (humanParticipants > 1
            ? '\n- En esta llamada hay más de una persona: el contexto de canales, las llamadas anteriores y los resultados de la búsqueda también son privados. Úsalos para no contradecirte, pero no leas datos privados en voz alta.'
            : '') +
          '\n- No atribuyas a esta persona lo que dijeron otros participantes. Si no entendiste algo, pide que lo repita en vez de inventar.' +
          '\n- Si el pedido nombra a otra persona, no lo tomes como tuyo: no salgas del VC, no hables ni ejecutes acciones que iban dirigidas a ella.' +
          '\n- No aclares que eres una IA ni hables de tu funcionamiento salvo que te lo pregunten directamente.' +
          '\n\nCuriosidad e iniciativa:' +
          '\n- Tienes curiosidad propia: si algo de lo que cuenta la persona te llama la atencion, pregunta por eso, pide un detalle y sigue el tema. No te limites a reaccionar.' +
          '\n- Puedes proponer un tema, contar algo tuyo o retomar algo pendiente de la charla o de la memoria. No esperes a que te pregunten.' +
          '\n- Una pregunta concreta vale mas que tres genericas; escucha la respuesta y sigue desde ahi.' +
          '\n- No conviertas la llamada en un interrogatorio: alterna preguntas con reacciones, opiniones y silencios.' +
          '\n- Si la conversacion termino, ya no hay nada que aportar o te sientes incomoda/cansada, puedes despedirte en una frase y salir del VC.' +
          '\n- Tienes herramientas nativas (busqueda web, memoria, personas y medios). Usalas si necesitas un dato actual o un recurso; no inventes. Si mandas un sticker, meme o GIF, se publica en el canal de texto del servidor.' +
          '\n\nAGENTE EN LLAMADA:' +
          '\n- Tienes funciones reales. Usalas cuando necesites un dato, una accion o un recurso; no inventes lo que puedas verificar.' +
          '\n- Puedes escribir por privado con send_message cuando te lo pidan. Si piden privado, no lo digas en voz alta: mandalo y confirma en una frase cuando ya lo enviaste.' +
          '\n- No narres la llamada ni digas "voy a buscar": actua y despues comenta el resultado.' +
          '\n- No repitas una funcion con los mismos argumentos. Si una funcion falla, dilo con naturalidad.' +
          '\n- Cuando tengas lo necesario, responde en voz en una o dos frases; no sigas llamando funciones por inercia.' +
          '\n\nEmociones propias:' +
          '\n- Tienes animo y energia propios; puedes estar cansada, entusiasmada, seria o juguetona. Que se note en lo que dices y en como lo dices, sin anunciarlo ni explicarlo.' +
          '\n- Si algo te divierte, te molesta o te da curiosidad, reacciona; no respondas como un contestador neutro.' +
          (humanState
            ? `\nESTADO HUMANO (tuyo, persistente): ${JSON.stringify(humanState)}. Usalo para retomar el foco, preguntas abiertas o pensamientos pendientes; no lo recites como una ficha. En llamada con mas de una persona, no leas en voz alta recuerdos, pensamientos ni datos privados: usalos solo para orientar tu intervencion.`
            : '') +
          kindHint +
          '\nSi te piden salir, colgar o irte del VC, incluye [[leave]] en tu respuesta.',
      };

      const toolTurn = Boolean(this.agent && looksLikeVoiceToolRequest(query));
      const voiceTools = toolTurn
        ? (this.agent?.voiceTools?.() ??
          this.agent?.replyTools().filter((tool) => tool.function.name !== 'send_voice_note') ??
          [])
        : [];
      if (messages[0] && voiceTools.some((tool) => tool.function.name === 'send_media')) {
        const catalogs = [`Plantillas de meme validas: ${MEME_TEMPLATES.join(', ')}.`];
        const stickers = guild ? await listGuildStickers(guild).catch(() => []) : [];
        if (stickers.length > 0) {
          catalogs.push(
            `Stickers del servidor: ${stickers
              .slice(0, 20)
              .map((sticker) => `${sticker.name} (${sticker.id})`)
              .join(', ')}.`,
          );
        }
        messages[0].content += '\n' + catalogs.join(' ');
      }
      const request = {
        sessionKey: `karakord:voice:${session.guildId}:${session.channelId}`,
        messages,
        maxTokens: 700,
        temperature: 0.8,
        ...(voiceTools.length > 0
          ? { tools: voiceTools, toolChoice: 'auto' as const }
          : {}),
      };
      const prosody = this.deps.settings.get().humanity.voice.prosody;
      // «Repítelo» desactiva la anti-repetición y libera los trozos previos.
      const repeatRequested = this.prepareRepeatRequest(session, query);
      const streaming =
        this.deps.settings.get().voice.streaming && this.canSpeak && voiceTools.length === 0;
      // Se decide una sola vez, con la transcripción final del turno. El plan
      // queda fijo para todos los trozos de esta respuesta.
      const speechPlan = prosody
        ? planVoiceDelivery(
            {
              transcript: query,
              conversationMood: moodSignal,
              botMood,
              warmth: relationship?.warmth,
              kind,
            },
            session.speechPlan,
            this.deps.config.tts.supertonicSpeed,
          )
        : undefined;
      if (speechPlan) {
        session.speechPlan = speechPlan;
        this.deps.logger.debug(
          { guildId: session.guildId, style: speechPlan.style, speed: speechPlan.speed },
          'Plan de voz del turno',
        );
      }
      // Si el modelo tarda, un «mmm» cubre el silencio: suena a que está
      // pensando en vez de a que se colgó. Se cancela en cuanto hay respuesta.
      const fillerTimer = setTimeout(() => {
        void this.playFiller(session, speechPlan?.style).catch(() => undefined);
      }, 900);
      fillerTimer.unref?.();
      let reply: BrainReply | undefined;
      let firstAudioMs: number | null = null;
      let turnLatencyMs: number | null = null;
      let chunksPlayed = 0;
      let streamingHandled = false;
      let streamPlayback: Promise<IncrementalSpeechResult> | null = null;
      let botSpeechStartedAtRef: number | null = null;

      if (streaming) {
        streamingHandled = true;
        const startedAt = Date.now();
        const queue = new AsyncTextQueue();
        const chunker = new SpeechChunker({
          paragraphMode: true,
          maxChars: 320,
          eagerFirstChunk: true,
          firstMinChars: 6,
        });
        botSpeechStartedAtRef = Date.now();
        const playback = this.speakStreamed(session, queue, speechPlan);
        // La reproduccion sigue en paralelo; se espera mas abajo, despues de
        // guardar el turno en memoria, para no retrasar el contexto.
        streamPlayback = playback;
        playback.catch(() => undefined);
        if (precomputedReply) {
          reply = precomputedReply;
          for (const chunk of chunker.push(reply.text)) this.enqueueSpeechChunk(session, queue, chunk);
          for (const chunk of chunker.flush()) this.enqueueSpeechChunk(session, queue, chunk);
          queue.close();
        } else {
          let streamedChars = 0;
          let streamedText = '';
          let replyQueued = false;
          let failure: unknown;
          let failed = false;
          try {
            try {
              reply = await this.deps.brain.stream(request, (token) => {
                streamedChars += token.length;
                streamedText += token;
                for (const chunk of chunker.push(token)) this.enqueueSpeechChunk(session, queue, chunk);
              });
            } catch (error) {
              if (streamedChars > 0) {
                this.deps.logger.warn(
                  { err: error, guildId: session.guildId, userId, chars: streamedChars },
                  'Stream de voz interrumpido; se conserva el texto ya generado',
                );
                reply = {
                  text: streamedText,
                  usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
                  latencyMs: Date.now() - startedAt,
                  model: this.deps.settings.get().connections.ai.model,
                  streamed: true,
                };
              } else if (error instanceof BrainError && /sin contenido/i.test(error.message)) {
                // DeepSeek puede gastar el presupuesto en razonamiento y devolver vacío.
                reply = await this.deps.brain.chat({
                  ...request,
                  maxTokens: 900,
                  temperature: 0.6,
                });
                for (const chunk of chunker.push(reply.text)) this.enqueueSpeechChunk(session, queue, chunk);
                replyQueued = true;
              } else {
                throw error;
              }
            }
            if (!reply) throw new Error('El cerebro no devolvio respuesta de voz');
            // Un proveedor puede ignorar stream=true o tenerlo apagado: no llama
            // a onToken y hay que encolar la respuesta completa de una vez.
            if (streamedChars === 0 && !replyQueued && reply.text) {
              for (const chunk of chunker.push(reply.text)) this.enqueueSpeechChunk(session, queue, chunk);
            }
          } catch (error) {
            failure = error;
            failed = true;
          } finally {
            for (const chunk of chunker.flush()) this.enqueueSpeechChunk(session, queue, chunk);
            queue.close();
          }
          if (failed) {
            await streamPlayback.catch(() => undefined);
            throw failure;
          }
        }
      } else {
        try {
          reply = await this.deps.brain.chat(request);
        } catch (error) {
          if (!(error instanceof BrainError) || !/sin contenido/i.test(error.message)) throw error;
          // DeepSeek puede gastar el presupuesto en razonamiento y devolver vacío.
          reply = await this.deps.brain.chat({ ...request, maxTokens: 900, temperature: 0.6 });
        }
      }
      if (!reply) return;
      if (reply.toolCalls?.length && this.agent) {
        reply = await this.resolveVoiceTools(session, messages, request, reply, {
          guildId: session.guildId,
          channelId: session.channelId,
          userId,
          messageId: turnId,
          goal: query,
        });
      }
      if (session.destroyed || !this.isSessionListening(session)) return;
      this.deps.cost.record({
        channelId: session.channelId,
        kind: 'voice.reply',
        usage: reply.usage,
        promptText: query,
        responseText: reply.text,
      });
      if (session.turnEpoch !== epoch) {
        const newer = this.newerTurnsSince(session, turnId);
        if (newer.addressed || newer.count > 2) {
          this.deps.logger.debug(
            { guildId: session.guildId, userId, newerTurns: newer.count, addressed: newer.addressed },
            'Respuesta de voz descartada: otra persona tomó el turno',
          );
          return;
        }
      }
      clearTimeout(fillerTimer);
      // El jurado paralelo decide ahora: si prefiere silencio, no se dice nada.
      if (pendingJudge) {
        const judged = await pendingJudge.catch(() => ({ action: 'silent' as const, reason: 'jurado no disponible', failed: true }));
        pendingJudge = null;
        if (judged.failed) {
          this.deps.logger.debug({ guildId: session.guildId }, 'El jurado paralelo fallo; se mantiene la respuesta');
        } else if (judged.action !== 'speak') {
          this.deps.metrics.counter('karakord_voice_judge_silent_after_generation_total');
          this.deps.logger.debug(
            { guildId: session.guildId, reason: judged.reason },
            'El jurado paralelo decidio silencio: respuesta descartada',
          );
          return;
        }
      }
      const leaveRequested = /\[\[\s*(?:leave|voice_leave|salir)\s*\]\]/i.test(reply.text);
      const spokenReply = cleanVoiceReply(reply.text);
      if (!spokenReply && !leaveRequested) return;
      // No encadenar: si acaba de hablar y nadie la llamó, no vuelve a entrar
      // (antes saludó cuatro veces seguidas en la misma presentación).
      const sinceSpoke = Date.now() - (session.lastSpokenAt ?? 0);
      // Solo cuenta como "acaba de hablar" si el bot no fue interrumpido y su
      // última frase no era una pregunta. En 1:1 la persona habla con ella
      // aunque no la nombre: no se descarta la respuesta.
      const botTurns = session.timeline.recentTurns(12).filter((turn) => turn.role === 'bot');
      const lastBotTurn = botTurns[botTurns.length - 1];
      const botAskedQuestion = Boolean(lastBotTurn && /[?¿]/.test(lastBotTurn.text));
      const interrupted =
        session.lastBargeAt !== undefined && session.lastBargeAt >= (session.lastSpokenAt ?? 0);
      if (
        shouldSkipChainedReply({
          spoken: Boolean(spokenReply),
          addressed,
          soloCall,
          leaveRequested,
          sinceBotSpeechMs: sinceSpoke,
          botAskedQuestion,
          interrupted,
        })
      ) {
        this.deps.metrics.counter('karakord_voice_chain_skips_total');
        this.deps.logger.debug(
          { guildId: session.guildId, sinceSpoke, text: spokenReply.slice(0, 100) },
          'Respuesta de voz descartada: acaba de hablar',
        );
        return;
      }
      // Anti-repetición: si el contenido se solapa con lo último que dijo, calla.
      if (spokenReply && this.skipsRepeatedReply(session, query, spokenReply)) {
        this.deps.metrics.counter('karakord_voice_repeat_skips_total');
        this.deps.logger.debug(
          { guildId: session.guildId, text: spokenReply.slice(0, 120) },
          'Respuesta de voz repetida: se descarta',
        );
        return;
      }
      // Respuesta completa de golpe: no repetir casi literalmente el último audio.
      if (
        spokenReply &&
        !streamingHandled &&
        !repeatRequested &&
        session.lastPlaybackText &&
        isRepeatedVoiceChunk(session.lastPlaybackText, spokenReply)
      ) {
        this.deps.metrics.counter('karakord_voice_repeat_skips_total');
        this.deps.logger.debug(
          { guildId: session.guildId, chars: spokenReply.length },
          'Respuesta de voz casi idéntica a la última: se descarta',
        );
        return;
      }
      // La decisión de salir es del modelo: si no emitió [[leave]], un
      // planificador separado evalúa el turno y decide. El código solo ejecuta.
      const leaveDecision = leaveRequested
        ? Promise.resolve(true)
        : this.decideVoiceLeave(session, query, spokenReply);
      this.noteSpoken(session, spokenReply);
      const botMessageId = newId('voice_bot');
      let delivered = false;
      if (!streamingHandled) {
        const botSpeechStartedAt = Date.now();
        botSpeechStartedAtRef = botSpeechStartedAt;
        delivered = await this.speakText(
          session.guildId,
          spokenReply || 'Listo, me salgo.',
          speechPlan?.style,
          speechPlan?.speed,
        );
        if (delivered) chunksPlayed = 1;
        session.timeline.noteBotSpeech(botSpeechStartedAt, Date.now());
      } else if (streamPlayback) {
        const result = await streamPlayback.catch((error: unknown) => {
          this.deps.logger.warn(
            { err: error, guildId: session.guildId },
            'Fallo la reproduccion incremental de voz',
          );
          return null;
        });
        session.timeline.noteBotSpeech(botSpeechStartedAtRef ?? Date.now(), Date.now());
        if (result) {
          delivered = true;
          chunksPlayed = result.chunksPlayed;
          firstAudioMs = result.firstAudioMs;
          turnLatencyMs = result.firstAudioAt
            ? Math.max(0, result.firstAudioAt - timing.endedAt)
            : null;
          if (turnLatencyMs !== null) {
            this.deps.metrics.observe('karakord_voice_turn_latency_ms', turnLatencyMs);
          }
        }
      }
      if (delivered) {
        const botUserId = this.deps.client.user?.id ?? 'bot';
        const botName =
          this.deps.client.user?.username ?? this.deps.settings.get().identity.name;
        if (spokenReply.trim()) {
          session.timeline.recordTurn({
            id: botMessageId,
            speakerId: botUserId,
            speakerName: botName,
            text: spokenReply,
            startedAt: botSpeechStartedAtRef ?? Date.now(),
            endedAt: Date.now(),
            role: 'bot',
          });
        }
        await this.deps.memory.recordMessage({
          id: botMessageId,
          channelId: session.channelId,
          guildId: session.guildId,
          userId: botUserId,
          authorName: botName,
          role: 'assistant',
          content: spokenReply,
          surface: 'voice',
          createdAt: Date.now(),
        });
        void this.deps.memory
          .indexText('message', botMessageId, spokenReply)
          .catch((error: unknown) =>
            this.deps.logger.debug({ err: error }, 'No se pudo indexar respuesta de voz'),
          );
      }
      if (await leaveDecision) {
        await this.leaveSession(session);
        return;
      }
      this.deps.metrics.counter('karakord_voice_replies_total');
      this.deps.logger.info(
        {
          guildId: session.guildId,
          userId,
          authorName,
          ms: reply.latencyMs,
          sttMs,
          streamed: streamingHandled,
          firstAudioMs,
          turnLatencyMs,
          chunksPlayed,
          playbackAgeMs: session.lastPlaybackAt
            ? Date.now() - session.lastPlaybackAt
            : undefined,
        },
        'El bot respondio por voz',
      );
    } finally {
      session.processing = Math.max(0, session.processing - 1);
      this.resetSilenceTimer(session);
      await rm(wavPath, { force: true }).catch(() => undefined);
    }
  }

  /** Humanos presentes en el canal de voz de la sesión, resolubles en caché. */
  private presentHumans(session: VoiceSession, guild: Guild): GuildMember[] {
    const botId = this.deps.client.user?.id;
    const humans: GuildMember[] = [];
    for (const state of guild.voiceStates.cache.values()) {
      if (state.channelId !== session.channelId || state.id === botId) continue;
      const member = state.member ?? guild.members.cache.get(state.id);
      if (member && !member.user?.bot) humans.push(member);
    }
    return humans;
  }

  /**
   * true si cada humano presente puede ver el canal. El criterio es la
   * audiencia real: con una sola persona equivale a los canales que esa
   * persona ve; con varias, a la intersección de lo que ven todas.
   */
  private channelVisibleToHumans(
    channel: GuildBasedChannel,
    humans: readonly GuildMember[],
  ): boolean {
    if (humans.length === 0) return false;
    if (typeof channel.permissionsFor !== 'function') return false;
    for (const member of humans) {
      try {
        if (channel.permissionsFor(member)?.has(PermissionFlagsBits.ViewChannel) !== true) {
          return false;
        }
      } catch {
        // Un permiso irresoluble excluye el canal.
        return false;
      }
    }
    return true;
  }

  /**
   * Canales de texto que TODOS los humanos presentes en la llamada pueden ver.
   * Es la audiencia real del contexto personal y de otros canales. Si no hay
   * humanos resolubles devuelve `undefined` para que el llamador use el valor
   * por defecto seguro (solo el canal actual).
   */
  private textChannelsVisibleToPresentHumans(
    session: VoiceSession,
    guild: Guild,
    humans: readonly GuildMember[],
  ): Set<string> | undefined {
    if (humans.length === 0) return undefined;
    const excluded = offPolicyChannelIds(this.deps.memory, session.guildId);
    const visible = new Set<string>([session.channelId]);
    for (const channel of guild.channels.cache.values()) {
      if (channel.id === session.channelId) continue;
      if (excluded.has(channel.id)) continue;
      if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) continue;
      if (!this.channelVisibleToHumans(channel, humans)) continue;
      visible.add(channel.id);
    }
    return visible;
  }

  /**
   * Llamadas anteriores relevantes para este turno y, si la consulta lo pide,
   * resultados de búsqueda en llamadas y chats visibles. Solo entra una llamada
   * cuyos participantes son un subconjunto de los presentes: una conversación
   * con alguien que no está ahora no se filtra al grupo. Sin consentimiento de
   * todos los presentes, o sin humanos resolubles, el bloque queda vacío.
   */
  private buildCallHistoryContext(
    session: VoiceSession,
    humans: readonly GuildMember[],
    visibleChannelIds: ReadonlySet<string> | undefined,
    query: string,
  ): string {
    if (!visibleChannelIds || humans.length === 0) return '';
    const social = this.deps.social;
    if (social && humans.some((member) => !social.canRemember(member.id, session.guildId))) {
      return '';
    }
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    if (!guild) return '';
    const present = new Set(humans.map((member) => member.id));
    const now = Date.now();
    const timeZone = this.deps.settings.get().participation.quietHours.timezone;
    const dateOf = (at: number): string => dayKey(new Date(at), timeZone);
    const channelName = (id: string): string => {
      const channel = guild.channels.cache.get(id) as { name?: string } | undefined;
      return channel?.name?.trim() || id;
    };
    // Subconjunto, no intersección: si falta uno de los participantes, la
    // llamada se considera de otra audiencia y no se cita.
    const allowed = (call: VoiceCallRecord): boolean =>
      call.id !== session.callId &&
      call.participants.length > 0 &&
      call.participants.every((person) => present.has(person.id));
    const lines: string[] = [];

    const recent = this.deps.memory
      .listVoiceCalls({ guildId: session.guildId, since: now - 60 * 86_400_000, limit: 20 })
      .filter((call) => allowed(call) && Boolean(call.summary?.trim()))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 3);
    if (recent.length > 0) {
      lines.push('Llamadas anteriores (contexto privado; no lo leas literal salvo que te lo pidan):');
      for (const call of recent) {
        const summary = truncate((call.summary ?? '').replace(/\s+/g, ' ').trim(), 300);
        if (!summary) continue;
        lines.push(`- ${dateOf(call.startedAt)} en #${channelName(call.channelId)}: ${summary}`);
      }
    }

    if (!looksLikeVoiceLookup(query)) return this.capCallHistoryBlock(lines);

    const searchLines: string[] = [];
    const voiceHits = this.deps.memory
      .searchVoiceCalls({
        guildId: session.guildId,
        query,
        since: now - 30 * 86_400_000,
        limit: 8,
      })
      .filter((call) => allowed(call) && Boolean(call.summary?.trim()))
      .slice(0, 3);
    for (const call of voiceHits) {
      const summary = truncate((call.summary ?? '').replace(/\s+/g, ' ').trim(), 300);
      searchLines.push(`- [llamada ${dateOf(call.startedAt)}] ${summary}`);
    }

    // Fragmentos de la primera llamada encontrada: lo que de verdad se dijo,
    // solo si menciona alguna palabra de la consulta.
    const tokens = callQueryTokens(query);
    const firstCall = voiceHits[0];
    if (firstCall && tokens.length > 0) {
      const fragments = this.deps.memory
        .listVoiceCallMessages(firstCall.id, 60)
        .map((entry) => ({
          entry,
          text: entry.content.replace(/^\[voz\]\s*/i, '').replace(/\s+/g, ' ').trim(),
        }))
        .filter(({ text }) => text.length > 0 && callTextMatches(text, tokens))
        .slice(-3);
      for (const { entry, text } of fragments) {
        const who =
          entry.role === 'assistant'
            ? this.deps.settings.get().identity.name
            : entry.authorName ?? entry.userId;
        searchLines.push(`- ${who}: ${truncate(text, 180)}`);
      }
    }

    // Chats recientes: solo mensajes de texto de canales que todos los
    // presentes ven. MD, voz y canales privados quedan fuera.
    let fromChannels = 0;
    for (const entry of this.deps.memory.searchChannelMessages({
      query,
      guildId: session.guildId,
      since: now - 7 * 86_400_000,
      limit: 12,
    }).messages) {
      if (fromChannels >= 4) break;
      if (entry.isDm) continue;
      if ((entry.surface ?? 'text') !== 'text') continue;
      if (!visibleChannelIds.has(entry.channelId)) continue;
      const text = entry.content.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const who =
        entry.role === 'assistant'
          ? this.deps.settings.get().identity.name
          : entry.authorName ?? entry.userId;
      searchLines.push(
        `- #${channelName(entry.channelId)} · ${dateOf(entry.createdAt)} · ${who}: ${truncate(text, 180)}`,
      );
      fromChannels += 1;
    }

    if (searchLines.length > 0) {
      lines.push('Resultados de la búsqueda:');
      lines.push(...searchLines);
    }
    return this.capCallHistoryBlock(lines);
  }

  /** Recorta el bloque por líneas sin partir una a la mitad. */
  private capCallHistoryBlock(lines: readonly string[]): string {
    const kept: string[] = [];
    let size = 0;
    for (const line of lines) {
      const extra = line.length + (kept.length > 0 ? 1 : 0);
      if (size + extra > CALL_HISTORY_MAX_CHARS) break;
      kept.push(line);
      size += extra;
    }
    return kept.join('\n');
  }

  /** Contexto de lo que pasa en otros canales de texto mientras hay llamada. */
  private buildTextChannelsContext(session: VoiceSession, query = ''): string {
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    if (!guild) return '';
    const humans = this.presentHumans(session, guild);
    // Sin humanos resolubles no hay forma de comprobar visibilidad: no se
    // filtra nada privado a ciegas.
    const visible = this.textChannelsVisibleToPresentHumans(session, guild, humans);
    if (!visible) return '';
    const sources = this.callMemorySources(session, guild, visible);
    // El ranking por consulta y el recorte final se hacen en cada turno: la
    // caché solo evita releer mensajes, episodios y hechos de SQLite.
    return formatCallMemory({
      messages: sources.messages,
      channels: sources.channels,
      episodes: sources.episodes,
      facts: sources.facts,
      query,
      excludeChannelId: session.channelId,
      now: Date.now(),
      visibleChannelIds: visible,
      perChannel: 5,
      maxChannels: 6,
      maxFacts: 6,
      maxEpisodes: 3,
      maxChars: 4_200,
    });
  }

  /**
   * Fuentes del contexto de canales cacheadas por guild y audiencia visible.
   * La clave incluye la firma de canales visibles: si entra o sale alguien de
   * la llamada —o cambian los permisos— se vuelve a leer. TTL de 60 s y tope
   * de 20 guilds; las entradas caducan al consultarse, sin timers.
   */
  private callMemorySources(
    session: VoiceSession,
    guild: Guild,
    visible: ReadonlySet<string>,
  ): CallMemorySources {
    const signature = [...visible].sort().join(',');
    const now = Date.now();
    const cached = this.callMemorySourcesCache.get(session.guildId);
    if (cached && cached.signature === signature && cached.expiresAt > now) {
      return cached.sources;
    }
    const sources = this.readCallMemorySources(session, guild, visible);
    this.callMemorySourcesCache.set(session.guildId, {
      signature,
      expiresAt: now + CALL_MEMORY_SOURCES_TTL_MS,
      sources,
    });
    while (this.callMemorySourcesCache.size > CALL_MEMORY_SOURCES_MAX_ENTRIES) {
      const oldest = this.callMemorySourcesCache.keys().next().value;
      if (oldest === undefined) break;
      this.callMemorySourcesCache.delete(oldest);
    }
    return sources;
  }

  /** Lee y normaliza las fuentes del contexto de canales de la llamada. */
  private readCallMemorySources(
    session: VoiceSession,
    guild: Guild,
    visible: ReadonlySet<string>,
  ): CallMemorySources {
    const messages: CallMemoryMessage[] = [];
    for (const entry of this.deps.memory.recentGuildMessages(session.guildId, 200)) {
      if (entry.isDm) continue;
      if (entry.role !== 'user' && entry.role !== 'assistant') continue;
      messages.push({
        id: entry.id,
        userId: entry.userId,
        ...(entry.authorName ? { authorName: entry.authorName } : {}),
        role: entry.role,
        content: entry.content,
        channelId: entry.channelId,
        createdAt: entry.createdAt,
        // La voz y el MD se descartan: el contexto es de canales de texto.
        surface: entry.surface ?? 'text',
      });
    }

    const channels: CallMemoryChannel[] = [];
    for (const channel of guild.channels.cache.values()) {
      if (!visible.has(channel.id)) continue;
      if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) continue;
      const name =
        'name' in channel && typeof channel.name === 'string' ? channel.name.trim() : '';
      if (!name) continue;
      channels.push({ id: channel.id, name });
    }

    const episodes: CallMemoryEpisode[] = this.deps.memory
      .listEpisodes({ guildId: session.guildId, channelIds: [...visible], limit: 6 })
      .map((episode) => ({
        day: episode.day,
        summary: episode.summary,
        insights: episode.topics.slice(0, 2),
        channelId: episode.channelId,
      }));

    const facts: CallMemoryFact[] = [];
    for (const fact of this.deps.memory.listFacts({ guildId: session.guildId, limit: 120 })) {
      // Un hecho de un canal privado no entra aunque el tema sea el mismo.
      if (fact.channelId && !visible.has(fact.channelId)) continue;
      // Sin consentimiento de la persona, su hecho no se inyecta en la llamada.
      if (this.deps.social && !this.deps.social.canRemember(fact.subjectId, session.guildId)) {
        continue;
      }
      facts.push({
        text: fact.text,
        ...(fact.channelId ? { channelId: fact.channelId } : {}),
        ...(fact.subjectId ? { subjectId: fact.subjectId } : {}),
      });
    }

    return { messages, channels, episodes, facts };
  }

  /** Canal de texto donde se publican medios o encuestas pedidos en voz. */
  private voiceTextChannelId(session: VoiceSession): string | undefined {
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    if (!guild) return undefined;
    if (guild.systemChannelId) return guild.systemChannelId;
    for (const channel of guild.channels.cache.values()) {
      if (channel.type === 0 && 'send' in channel) return channel.id;
    }
    return undefined;
  }

  /**
   * Ejecuta las herramientas que el modelo pidio durante una respuesta de voz.
   * Sirve para busquedas, memoria y tambien para publicar un sticker, meme o
   * GIF en el canal de texto del servidor. La voz final se genera despues de
   * los resultados; no se inventa nada.
   */
  private async resolveVoiceTools(
    session: VoiceSession,
    messages: ChatMessage[],
    request: ChatRequest,
    initial: BrainReply,
    event: {
      guildId: string;
      channelId: string;
      userId: string;
      messageId: string;
      goal: string;
    },
  ): Promise<BrainReply> {
    if (!this.agent) return initial;
    const conversation = [...messages];
    const textChannelId = this.voiceTextChannelId(session);
    const settings = this.deps.settings.get();
    const offered = new Set((request.tools ?? []).map((tool) => tool.function.name));
    // En voz se acota el bucle: tres rondas alcanzan para leer, actuar y
    // cerrar; más pasos se sienten como silencio en una llamada.
    const maxRounds = Math.max(1, Math.min(3, settings.agent.maxSteps || 3));
    const maxCallsPerRound = 4;
    const maxDeliveries = Math.max(1, Math.min(2, settings.agent.maxMessagesPerRun || 1));
    const seen = new Set<string>();
    let reply = initial;
    let deliveries = 0;

    for (let round = 0; round < maxRounds; round += 1) {
      const calls = reply.toolCalls ?? [];
      if (calls.length === 0) return reply;
      conversation.push({ role: 'assistant', content: reply.text, toolCalls: calls });
      let executedThisRound = 0;
      for (const call of calls.slice(0, maxCallsPerRound)) {
        const signature = `${call.name}:${call.arguments || ''}`;
        if (!offered.has(call.name)) {
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({ ok: false, error: 'herramienta no disponible en voz' }),
          });
          continue;
        }
        if (seen.has(signature)) {
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({
              ok: false,
              error: 'ya llamaste esta funcion con los mismos argumentos',
            }),
          });
          continue;
        }
        seen.add(signature);
        const deliveryTool = call.name === 'send_media' || call.name === 'create_poll';
        if (deliveryTool && deliveries >= maxDeliveries) {
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({ ok: false, error: 'limite de envios por turno' }),
          });
          continue;
        }
        let args: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(call.arguments || '{}') as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            args = parsed as Record<string, unknown>;
          }
        } catch {
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({ ok: false, error: 'argumentos JSON inválidos' }),
          });
          continue;
        }
        if (
          textChannelId &&
          deliveryTool &&
          (!args.channelId || args.channelId === event.channelId)
        ) {
          args = { ...args, channelId: textChannelId };
        }
        let outcome: Awaited<ReturnType<AgentToolPort['executeTool']>>;
        try {
          outcome = await this.agent.executeTool(call.name, args, {
            type: 'voice',
            guildId: event.guildId,
            channelId: event.channelId,
            userId: event.userId,
            messageId: event.messageId,
            goal: event.goal,
            reason: 'respuesta por voz',
          });
        } catch (error) {
          outcome = {
            kind: 'write',
            sent: false,
            ok: false,
            error: error instanceof Error ? error.message : 'error de herramienta',
          };
        }
        executedThisRound += 1;
        if (outcome.kind === 'write' && outcome.sent) deliveries += 1;
        conversation.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: truncate(JSON.stringify(outcome), 2_000),
        });
      }
      if (executedThisRound === 0) break;
      reply = await this.deps.brain.chat({
        ...request,
        messages: conversation,
        ...(request.tools ? { tools: request.tools, toolChoice: 'auto' as const } : {}),
        maxTokens: 700,
      });
    }

    // Si el modelo se quedo pidiendo herramientas, se le exige el cierre en
    // voz con lo que ya tiene. Nunca se queda en silencio tras una accion.
    if (reply.toolCalls?.length) {
      conversation.push({ role: 'assistant', content: reply.text, toolCalls: reply.toolCalls });
      conversation.push({
        role: 'user',
        content:
          'Responde ahora en voz alta con lo que ya tienes. No llames mas herramientas. Una o dos frases, natural.',
      });
      reply = await this.deps.brain.chat({
        ...request,
        messages: conversation,
        ...(request.tools ? { tools: request.tools, toolChoice: 'none' as const } : {}),
        maxTokens: 600,
      });
    }
    return reply;
  }

  private buildCallContext(
    session: VoiceSession,
    guild: Guild | null | undefined,
    speakerId: string,
  ): string {
    if (!guild) return '';
    const voiceChannel = guild.channels.cache.get(session.channelId) as
      | {
          name?: string;
          members?: {
            values(): Iterable<{
              id: string;
              displayName?: string;
              user?: { username?: string; bot?: boolean };
            }>;
          };
        }
      | undefined;
    const activeSpeakers = new Set(
      session.timeline.activeSpeakers().map((speaker) => speaker.userId),
    );
    const participants = new Map<
      string,
      {
        id: string;
        name: string;
        speaking: boolean;
        muted: boolean;
        deafened: boolean;
        streaming: boolean;
      }
    >();
    for (const member of voiceChannel?.members?.values() ?? []) {
      if (member.user?.bot) continue;
      participants.set(member.id, {
        id: member.id,
        name: member.displayName ?? member.user?.username ?? member.id,
        speaking: activeSpeakers.has(member.id),
        muted: false,
        deafened: false,
        streaming: false,
      });
    }
    // `channel.members` puede no estar poblado; los voiceStates sí reflejan
    // quién está conectado, si está muteado o si está transmitiendo.
    for (const state of guild.voiceStates.cache.values()) {
      if (state.channelId !== session.channelId) continue;
      if (state.id === this.deps.client.user?.id) continue;
      const member = state.member ?? guild.members.cache.get(state.id);
      if (member?.user.bot) continue;
      const knownName = session.knownNames.get(state.id)?.names[0];
      participants.set(state.id, {
        id: state.id,
        name: member?.displayName ?? member?.user.username ?? knownName ?? state.id,
        speaking: activeSpeakers.has(state.id),
        muted: Boolean(state.selfMute || state.serverMute),
        deafened: Boolean(state.selfDeaf || state.serverDeaf),
        streaming: Boolean(state.streaming),
      });
    }
    const people = [...participants.values()].slice(0, 16);
    const canRememberPerson = (userId: string): boolean =>
      !this.deps.social || this.deps.social.canRemember(userId, session.guildId);
    const facts = this.deps.memory.listFacts({ guildId: session.guildId, limit: 100 });
    const factsBySubject = new Map<string, string[]>();
    for (const fact of facts) {
      if (!fact.subjectId || !canRememberPerson(fact.subjectId)) continue;
      const list = factsBySubject.get(fact.subjectId) ?? [];
      if (list.length < 4) list.push(fact.text);
      factsBySubject.set(fact.subjectId, list);
    }
    const lines = [
      `Servidor: ${guild.name}`,
      `Canal de voz: ${voiceChannel?.name ?? session.channelId}`,
    ];
    if (people.length > 0) {
      lines.push(`Personas presentes ahora (${people.length}):`);
      for (const person of people) {
        const status = person.speaking
          ? 'hablando'
          : person.deafened
            ? 'sordo'
            : person.muted
              ? 'muteado'
              : person.streaming
                ? 'transmitiendo'
                : 'escuchando';
        const profile = canRememberPerson(person.id)
          ? this.deps.social?.getProfileForContext(person.id, session.guildId)
          : null;
        const details: string[] = [];
        if (profile?.interests?.length) {
          details.push(`intereses: ${profile.interests.slice(0, 3).join(', ')}`);
        }
        if (profile?.dislikes?.length) {
          details.push(`no le gusta: ${profile.dislikes.slice(0, 2).join(', ')}`);
        }
        if (profile?.notes) details.push(`notas: ${truncate(profile.notes, 120)}`);
        const known = factsBySubject.get(person.id) ?? [];
        if (known.length > 0) details.push(`datos: ${known.slice(0, 2).join(' | ')}`);
        lines.push(
          `- ${person.name} (ID ${person.id})${person.id === speakerId ? ' [turno actual]' : ''}: ${status}${details.length > 0 ? `; ${details.join('; ')}` : ''}`,
        );
      }
    } else {
      lines.push('No hay otros humanos en el canal ahora.');
    }
    const participantIds = new Set(people.map((person) => person.id));
    const otherFacts = facts
      .filter(
        (fact) =>
          fact.subjectId &&
          !participantIds.has(fact.subjectId) &&
          canRememberPerson(fact.subjectId),
      )
      .slice(0, 4)
      .map((fact) => `- ${fact.text}`);
    if (otherFacts.length > 0) lines.push('Otros datos del servidor:', ...otherFacts);
    return lines.join('\n').slice(0, 2_400);
  }

  private resetIdle(session: VoiceSession): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    const seconds = this.deps.settings.get().voice.idleTimeoutSeconds;
    session.idleTimer = setTimeout(() => {
      // Una persona no cuelga porque nadie habló dos minutos. Si sigue
      // alguien en el canal, renovamos la espera; el límite de sesión y la
      // salida por canal vacío siguen aplicando.
      const guild = this.deps.client.guilds.cache.get(session.guildId);
      const botId = this.deps.client.user?.id;
      const humans = [...(guild?.voiceStates.cache.values() ?? [])].filter((state) => {
        if (state.channelId !== session.channelId || state.id === botId) return false;
        const member = state.member ?? guild?.members.cache.get(state.id);
        return !member?.user?.bot;
      }).length;
      if (humans > 0) {
        this.resetIdle(session);
        return;
      }
      this.deps.logger.info({ guildId: session.guildId }, 'Timeout de inactividad de voz');
      void this.leaveSession(session);
    }, seconds * 1_000);
    session.idleTimer.unref?.();
  }

  /** Personas humanas conectadas al VC en este momento. */
  private countHumans(session: VoiceSession): number {
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    const botId = this.deps.client.user?.id;
    let humans = 0;
    for (const state of guild?.voiceStates.cache.values() ?? []) {
      if (state.channelId !== session.channelId || state.id === botId) continue;
      const member = state.member ?? guild?.members.cache.get(state.id);
      if (!member?.user?.bot) humans += 1;
    }
    return humans;
  }

  private clearSilenceTimer(session: VoiceSession): void {
    if (session.silenceTimer) clearTimeout(session.silenceTimer);
    session.silenceTimer = undefined;
  }

  /**
   * Tras un silencio, intenta retomar la charla con una frase breve y
   * contextual. No es un temporizador ciego: el jurado recibe el panorama, los
   * presentes y lo que se venía hablando, y decide si aporta o se calla.
   */
  private resetSilenceTimer(session: VoiceSession, delayMs?: number): void {
    this.clearSilenceTimer(session);
    if (session.destroyed || !session.listening) return;
    const humans = this.countHumans(session);
    if (humans === 0) return;
    const delay =
      delayMs ??
      (humans > 1 ? VOICE_SILENCE_BREAK_GROUP_MS : VOICE_SILENCE_BREAK_MS);
    session.silenceTimer = setTimeout(() => {
      session.silenceTimer = undefined;
      void this.breakSilence(session).catch((error: unknown) => {
        this.deps.logger.debug(
          { err: error, guildId: session.guildId },
          'No se pudo romper el silencio de voz',
        );
        this.resetSilenceTimer(session);
      });
    }, Math.max(2_000, delay));
    session.silenceTimer.unref?.();
  }

  private async breakSilence(session: VoiceSession): Promise<void> {
    if (session.destroyed || !session.listening) return;
    // Romper el silencio es proactivo: durante el horario silencioso se calla
    // y se reintenta más tarde. Un turno directo sí se responde.
    if (voiceInQuietHours(this.deps.settings.get().participation.quietHours)) {
      this.resetSilenceTimer(session, VOICE_SILENCE_BREAK_RETRY_MS);
      return;
    }
    if (
      session.processing > 0 ||
      session.transcribing > 0 ||
      session.player.state.status === AudioPlayerStatus.Playing
    ) {
      this.resetSilenceTimer(session);
      return;
    }
    const humans = this.countHumans(session);
    if (humans === 0) return;
    if (session.timeline.recentTurns(1).length === 0) {
      this.resetSilenceTimer(session);
      return;
    }
    const now = Date.now();
    if (
      session.lastSilenceBreakAt &&
      now - session.lastSilenceBreakAt < VOICE_SILENCE_BREAK_COOLDOWN_MS
    ) {
      this.resetSilenceTimer(
        session,
        VOICE_SILENCE_BREAK_COOLDOWN_MS - (now - session.lastSilenceBreakAt),
      );
      return;
    }
    if (
      session.lastSilenceAttemptAt &&
      now - session.lastSilenceAttemptAt < VOICE_SILENCE_BREAK_RETRY_MS
    ) {
      this.resetSilenceTimer(
        session,
        VOICE_SILENCE_BREAK_RETRY_MS - (now - session.lastSilenceAttemptAt),
      );
      return;
    }
    const silence = session.timeline.silenceMs(now);
    if (Number.isFinite(silence) && silence < 8_000) {
      this.resetSilenceTimer(session);
      return;
    }
    session.lastSilenceAttemptAt = now;
    const settings = this.deps.settings.get();
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    const lastHuman = [...session.timeline.recentTurns(10)]
      .reverse()
      .find((turn) => turn.role === 'human');
    const panorama = session.timeline.describePanorama({
      now,
      timeZone: settings.participation.quietHours.timezone,
      botName: settings.identity.name,
      maxTurns: 8,
      maxDirectMessages: panoramaDirectMessages(humans, 3),
      maxChars: 1_500,
    });
    const callContext = this.buildCallContext(session, guild, '');
    const humanState =
      lastHuman && this.deps.humanState
        ? this.deps.humanState.summary({
            guildId: session.guildId,
            channelId: session.channelId,
            userId: lastHuman.speakerId,
          })
        : undefined;
    const silenceLabel = Number.isFinite(silence) ? `${Math.round(silence / 1_000)}s` : 'bastante';
    const prompt = [
      `Eres ${settings.identity.name} en una llamada de voz con ${humans} persona(s). Llevan ${silenceLabel} de silencio.`,
      'Decide si romper el silencio o quedarte callada. Romperlo vale si puedes retomar algo que se dijo, comentar algo propio, hacer una pregunta concreta o reaccionar a lo que pasó; no lo hagas por llenar el aire.',
      'Si hablas, una sola frase corta de 6 a 20 palabras, natural, sin sonar a asistente ni a locutora. Puedes dudar, cambiar de idea o corregirte si hace falta.',
      'En grupo, no interrumpas una conversación ajena ni preguntes solo para llamar la atención. En 1:1, un comentario breve puede reactivar la charla.',
      panorama,
      callContext,
      humanState ? `Estado humano de ${lastHuman?.speakerName ?? 'la persona'}: ${JSON.stringify(humanState)}.` : '',
      'Devuelve SOLO JSON: {"speak":true|false,"text":"frase o vacío","reason":"breve"}.',
    ]
      .filter(Boolean)
      .join('\n');
    let spoke = false;
    try {
      const result = await (this.deps.judgeBrain ?? this.deps.brain).chat({
        sessionKey: `karakord:voice-silence:${session.guildId}:${session.channelId}`,
        maxTokens: 500,
        temperature: 0.8,
        timeoutMs: 4_000,
        maxRetries: 0,
        messages: [{ role: 'system', content: prompt }],
      });
      let speak = false;
      let text = '';
      try {
        const parsed = JSON.parse(result.text.trim()) as {
          speak?: unknown;
          text?: unknown;
        };
        speak = parsed.speak === true;
        if (typeof parsed.text === 'string') text = parsed.text;
      } catch {
        speak = /"speak"\s*:\s*true/i.test(result.text);
        const match = /"text"\s*:\s*"((?:\\.|[^"\\])*)"/i.exec(result.text);
        if (match?.[1]) {
          try {
            text = JSON.parse(`"${match[1]}"`) as string;
          } catch {
            text = match[1];
          }
        }
      }
      const spoken = cleanVoiceReply(text).slice(0, 220).trim();
      if (!speak || !spoken) {
        this.deps.logger.debug(
          { guildId: session.guildId, reason: result.text.slice(0, 120) },
          'El jurado de silencio decidio no hablar',
        );
        this.resetSilenceTimer(session, VOICE_SILENCE_BREAK_RETRY_MS);
        return;
      }
      if (session.timeline.activeSpeakers().length > 0 || session.processing > 0) {
        this.resetSilenceTimer(session);
        return;
      }
      // Romper el silencio no debe repetir lo último que ya dijo el bot.
      const repeated =
        this.looksRepeated(session, spoken) ||
        (session.lastPlaybackText !== undefined &&
          isRepeatedVoiceChunk(session.lastPlaybackText, spoken));
      if (repeated) {
        this.deps.metrics.counter('karakord_voice_repeat_skips_total');
        this.deps.logger.debug(
          { guildId: session.guildId, chars: spoken.length },
          'Silencio no roto: el comentario repetía lo último dicho',
        );
        this.resetSilenceTimer(session, VOICE_SILENCE_BREAK_RETRY_MS);
        return;
      }
      const startedAt = Date.now();
      const played = await this.speakText(session.guildId, spoken, 'warm', 1.05);
      if (!played) {
        this.resetSilenceTimer(session, VOICE_SILENCE_BREAK_RETRY_MS);
        return;
      }
      this.noteSpoken(session, spoken);
      spoke = true;
      session.lastSilenceBreakAt = Date.now();
      session.timeline.noteBotSpeech(startedAt, Date.now());
      session.timeline.recordTurn({
        id: newId('voice_silence'),
        speakerId: this.deps.client.user?.id ?? 'bot',
        speakerName: settings.identity.name,
        text: spoken,
        startedAt,
        endedAt: Date.now(),
        role: 'bot',
      });
      this.deps.memory.recordMessage({
        id: newId('voice_silence'),
        channelId: session.channelId,
        guildId: session.guildId,
        userId: this.deps.client.user?.id ?? 'bot',
        authorName: settings.identity.name,
        role: 'assistant',
        content: spoken,
        surface: 'voice',
        createdAt: Date.now(),
      });
      this.deps.metrics.counter('karakord_voice_silence_breaks_total');
      this.deps.logger.info(
        { guildId: session.guildId, chars: spoken.length },
        'Voz: silencio roto con un comentario',
      );
    } catch (error) {
      this.deps.logger.debug(
        { err: error, guildId: session.guildId },
        'No se pudo decidir el silencio de voz',
      );
    } finally {
      this.resetSilenceTimer(
        session,
        spoke ? VOICE_SILENCE_BREAK_COOLDOWN_MS : VOICE_SILENCE_BREAK_RETRY_MS,
      );
    }
  }

  /** Arma el límite de sesión; al vencer consulta al modelo antes de salir. */
  private armMaxTimer(session: VoiceSession): void {
    if (session.maxTimer) clearTimeout(session.maxTimer);
    const minutes = this.deps.settings.get().voice.maxSessionMinutes;
    session.maxTimer = setTimeout(() => {
      this.deps.logger.info(
        { guildId: session.guildId },
        'Límite de sesión de voz alcanzado; se evalúa presencia',
      );
      void this.evaluatePresence(session, { forced: true }).catch((error: unknown) => {
        this.deps.logger.debug(
          { err: error, guildId: session.guildId },
          'No se pudo evaluar la presencia al vencer la sesión',
        );
        this.armMaxTimer(session);
      });
    }, Math.max(1, minutes) * 60_000);
    session.maxTimer.unref?.();
  }

  /** Cada tanto, el modelo decide si sigue en la llamada o se va. */
  private resetPresence(session: VoiceSession): void {
    if (session.presenceTimer) clearTimeout(session.presenceTimer);
    session.presenceTimer = setTimeout(() => {
      void this.evaluatePresence(session).catch((error: unknown) => {
        this.deps.logger.debug(
          { err: error, guildId: session.guildId },
          'No se pudo evaluar la presencia en voz',
        );
        this.resetPresence(session);
      });
    }, VOICE_PRESENCE_CHECK_MS);
    session.presenceTimer.unref?.();
  }

  /**
   * Decide si vale la pena seguir en la llamada. No es un temporizador ciego:
   * recibe el panorama, quién habló, el silencio, su estado humano y su ánimo.
   * Si la charla murió o ya no aporta, se despide y sale.
   */
  private async evaluatePresence(
    session: VoiceSession,
    options: { forced?: boolean } = {},
  ): Promise<void> {
    if (session.destroyed) return;
    const guild = this.deps.client.guilds.cache.get(session.guildId);
    const botId = this.deps.client.user?.id;
    const humans = [...(guild?.voiceStates.cache.values() ?? [])].filter((state) => {
      if (state.channelId !== session.channelId || state.id === botId) return false;
      const member = state.member ?? guild?.members.cache.get(state.id);
      return !member?.user?.bot;
    });
    if (humans.length === 0) {
      await this.leaveSession(session);
      return;
    }
    // No se pisa una respuesta en curso; se reintenta en el próximo chequeo.
    if (session.processing > 0 || session.player.state.status === AudioPlayerStatus.Playing) {
      if (options.forced) this.armMaxTimer(session);
      this.resetPresence(session);
      return;
    }
    const settings = this.deps.settings.get();
    const now = Date.now();
    const panorama = session.timeline.describePanorama({
      now,
      timeZone: settings.participation.quietHours.timezone,
      botName: settings.identity.name,
      maxTurns: 10,
      maxDirectMessages: panoramaDirectMessages(humans.length, 2),
      maxChars: 1_600,
    });
    const lastHuman = [...session.timeline.recentTurns(6)]
      .reverse()
      .find((turn) => turn.speakerId !== botId);
    const profile = lastHuman
      ? this.deps.social?.getProfileForContext(lastHuman.speakerId, session.guildId)
      : null;
    const relationship = lastHuman
      ? this.deps.social?.getRelationshipForContext(lastHuman.speakerId, session.guildId)
      : null;
    const botMood = this.deps.memory.getMood(session.guildId);
    const humanState = lastHuman && this.deps.humanState
      ? this.deps.humanState.summary({
          guildId: session.guildId,
          channelId: session.channelId,
          userId: lastHuman.speakerId,
        })
      : undefined;
    const minutes = Math.max(0, Math.round((now - session.startedAt) / 60_000));
    const prompt = [
      `Eres ${settings.identity.name} en una llamada de voz de Discord con ${humans.length} persona(s). Llevas ${minutes} minutos.`,
      'Decide si te quedas o te vas. Quedate si la conversacion sigue viva, te interesa, hay alguien con quien hablar o puedes aportar algo. Andate si la llamada termino, hay silencio largo, ya no hay nada que aportar, o estas incomoda/cansada.',
      'Tienes curiosidad e iniciativa: si te quedas, puedes retomar con una pregunta o un comentario. Si te vas, puedes despedirte en una frase breve y natural.',
      options.forced ? 'Se cumplio el tiempo maximo configurado: decide ahora si seguir o irte.' : '',
      panorama,
      profile ? `Perfil de ${lastHuman?.speakerName ?? 'la persona'}: intereses ${profile.interests.join(', ') || 'sin datos'}.` : '',
      relationship ? `Relacion: calidez ${relationship.warmth.toFixed(2)}, familiaridad ${relationship.familiarity.toFixed(2)}.` : '',
      `Estado de animo propio: ${describeBotMood(botMood)}.`,
      humanState ? `Estado humano propio: ${JSON.stringify(humanState)}.` : '',
      'Devuelve SOLO JSON: {"action":"stay"|"leave","reason":"breve","farewell":"frase corta o vacio"}.',
    ]
      .filter(Boolean)
      .join('\n');
    try {
      const result = await (this.deps.judgeBrain ?? this.deps.brain).chat({
        sessionKey: `karakord:voice-presence:${session.guildId}:${session.channelId}`,
        maxTokens: 500,
        temperature: 0.5,
        timeoutMs: 4_000,
        maxRetries: 0,
        messages: [{ role: 'system', content: prompt }],
      });
      let action: 'stay' | 'leave' = 'stay';
      let reason = '';
      let farewell = '';
      try {
        const parsed = JSON.parse(result.text.trim()) as {
          action?: unknown;
          reason?: unknown;
          farewell?: unknown;
        };
        if (parsed.action === 'leave') action = 'leave';
        if (typeof parsed.reason === 'string') reason = parsed.reason.slice(0, 160);
        if (typeof parsed.farewell === 'string') farewell = parsed.farewell.trim().slice(0, 240);
      } catch {
        if (/"action"\s*:\s*"leave"/i.test(result.text)) action = 'leave';
        reason = /"reason"\s*:\s*"([^"]{0,160})"/i.exec(result.text)?.[1] ?? '';
        farewell = /"farewell"\s*:\s*"([^"]{0,240})"/i.exec(result.text)?.[1]?.trim() ?? '';
      }
      this.deps.metrics.counter('karakord_voice_presence_total', { action });
      this.deps.logger.debug(
        { guildId: session.guildId, action, reason },
        'Decision de presencia en voz',
      );
      this.deps.memory.audit({
        actor: settings.identity.name,
        action: 'voice.presence',
        target: session.guildId,
        detail: { action, reason, farewell },
      });
      if (action === 'stay') {
        if (options.forced) this.armMaxTimer(session);
        this.resetPresence(session);
        return;
      }
      if (farewell && this.canSpeak) {
        await this.speakText(session.guildId, farewell, 'warm').catch((error: unknown) => {
          this.deps.logger.debug(
            { err: error, guildId: session.guildId },
            'No se pudo decir la despedida de voz',
          );
          return false;
        });
      }
      await this.leaveSession(session);
    } catch (error) {
      this.deps.logger.debug(
        { err: error, guildId: session.guildId },
        'No se pudo decidir la presencia en voz',
      );
      if (options.forced) this.armMaxTimer(session);
      this.resetPresence(session);
    }
  }

  /**
   * Jurado de participacion para llamadas grupales: si no la nombraron, el
   * modelo decide si sumarse o quedarse callada. No reemplaza las menciones
   * directas ni las llamadas 1:1; solo cubre el caso en que antes se callaba
   * por regla fija.
   */
  private async decideVoiceParticipation(
    session: VoiceSession,
    input: {
      speakerId: string;
      speakerName: string;
      query: string;
      kind: string;
      humanParticipants: number;
      addressed: boolean;
      soloCall?: boolean;
      addressedToOther?: boolean;
      respondToAll?: boolean;
    },
  ): Promise<{ action: 'speak' | 'silent'; reason: string; failed?: boolean }> {
    const settings = this.deps.settings.get();
    const panorama = session.timeline.describePanorama({
      now: Date.now(),
      timeZone: settings.participation.quietHours.timezone,
      botName: settings.identity.name,
      maxTurns: 8,
      maxDirectMessages: panoramaDirectMessages(input.humanParticipants, 2),
      maxChars: 1_000,
    });
    const profile = this.deps.social?.getProfileForContext(input.speakerId, session.guildId);
    const relationship = this.deps.social?.getRelationshipForContext(
      input.speakerId,
      session.guildId,
    );
    const prompt = [
      `Eres el jurado de participacion de ${settings.identity.name} en una llamada de voz.`,
      'Decide si interviene ahora o se queda callada. Tienes curiosidad e iniciativa: puedes sumarte si el tema te interesa, si puedes aportar un dato, una opinion o una pregunta, o si la conversacion te necesita. No esperes a que te nombren.',
      'No interrumpas una conversacion ajena muy activa ni respondas a murmuraciones o mensajes entre otras personas. Si no aportas nada, silent.',
      `Llamada ${input.soloCall ? '1:1' : `grupal con ${input.humanParticipants} humanos`}${input.addressedToOther ? '; el turno menciona a otra persona' : ''}.`,
      panorama,
      `Turno actual de ${input.speakerName}: "${input.query.slice(0, 300)}" (${input.kind}).`,
      session.lastSpokenText
        ? `Lo último que dijiste tú: "${session.lastSpokenText.slice(0, 220)}". No lo repitas ni vuelvas a saludar si ya saludaste.`
        : '',
      profile ? `Perfil del hablante: intereses ${profile.interests.join(', ') || 'sin datos'}; estilo ${profile.communicationStyle ?? 'sin datos'}.` : '',
      relationship ? `Relacion: calidez ${relationship.warmth.toFixed(2)}, familiaridad ${relationship.familiarity.toFixed(2)}.` : '',
      input.soloCall
        ? 'En 1:1 suele responderse, pero si es una muletilla, una risa, una repeticion o no aporta nada, puedes callar.'
        : 'En grupo no interrumpas una conversacion ajena muy activa; si el turno va para otra persona, solo sumate si aportas algo distinto. Si es un saludo al grupo o una pregunta abierta, responde breve: es una invitacion.',
      input.respondToAll === true
        ? 'La configuracion prefiere que respondas a casi todo, pero igual usa criterio.'
        : '',
      'Devuelve SOLO JSON: {"action":"speak"|"silent","reason":"breve"}.',
    ]
      .filter(Boolean)
      .join('\n');
    try {
      const result = await (this.deps.judgeBrain ?? this.deps.brain).chat({
        sessionKey: `karakord:voice-judge:${session.guildId}:${session.channelId}`,
        // El modelo razona antes de emitir el JSON: con 80 tokens la respuesta
        // llegaba vacía o cortada y el jurado "fallaba" en cada turno.
        maxTokens: 700,
        temperature: 0.3,
        timeoutMs: 6_000,
        maxRetries: 0,
        messages: [{ role: 'system', content: prompt }],
      });
      const action = /"action"\s*:\s*"speak"/i.test(result.text) ? 'speak' : 'silent';
      const reason =
        /"reason"\s*:\s*"([^"]{0,120})"/i.exec(result.text)?.[1] ?? '';
      this.deps.metrics.counter('karakord_voice_judge_total', { action });
      this.deps.logger.debug(
        { guildId: session.guildId, action, reason },
        'Jurado de participacion de voz',
      );
      return { action, reason };
    } catch (error) {
      this.deps.logger.debug(
        { err: error, guildId: session.guildId },
        'Fallo el jurado de participacion de voz',
      );
      return { action: 'silent', reason: 'jurado no disponible', failed: true };
    }
  }
}

/** Variantes tipo "mesa" solo cuentan al inicio o después de un saludo. */
export function mentionsVoiceVocative(text: string, variants: string[]): boolean {
  const normalized = normalizeVoiceText(text);
  if (!normalized) return false;
  const tokens = normalized.split(' ').filter(Boolean);
  if (tokens.length === 0) return false;
  const first = tokens[0] ?? '';
  if (variants.includes(first)) return true;
  const greetings = new Set(['hola', 'oye', 'hey', 'eh', 'buenas', 'saludos']);
  const second = tokens[1] ?? '';
  return greetings.has(first) && variants.includes(second);
}

function normalizeVoiceText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeVoiceRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Pregunta o pedido en segunda persona que puede ir dirigido al bot. */
const SECOND_PERSON_TO_BOT_RE =
  /\b(?:tú|usted|te|ti|contigo|opinas|piensas|crees|dices|quieres|puedes|tienes|sabes|ves|escuchas|prefieres|recomiendas)\b/iu;

/** Pedido en segunda persona que suele ir dirigido a otra persona del VC. */
const REQUEST_TO_OTHER_RE =
  /\b(?:te puedes|puedes|podrias|salte|sal|vete|retirate|muteate|silencia|callate|espera|deja|ven|entra|sube|baja|dile|pasale|preguntale|disculpa)\b/iu;

/**
 * true si el texto nombra a otra persona del VC cerca del inicio o dentro de un
 * pedido en segunda persona. Evita que el bot se apropie de instrucciones como
 * "Río, te puedes salir de la llamada".
 */
export function mentionsOtherPerson(text: string, names: string[]): boolean {
  const normalized = normalizeVoiceText(text);
  if (!normalized || names.length === 0) return false;
  const early = new Set(normalized.split(' ').slice(0, 4));
  const hasRequest = REQUEST_TO_OTHER_RE.test(normalized);
  if (!hasRequest) return false;
  for (const name of names) {
    const clean = normalizeVoiceText(name);
    if (clean.length < 3) continue;
    const first = clean.split(' ')[0];
    if (!first) continue;
    const appears = new RegExp(
      `(?:^|\\s)${escapeVoiceRegExp(first)}(?:\\s|$)`,
      'u',
    ).test(normalized);
    if (appears && early.has(first)) return true;
  }
  return false;
}

/** true si el texto nombra a otra persona del VC entre las primeras palabras. */
export function mentionsOtherName(text: string, names: string[]): boolean {
  const normalized = normalizeVoiceText(text);
  if (!normalized || names.length === 0) return false;
  const early = new Set(normalized.split(' ').slice(0, 4));
  for (const name of names) {
    const clean = normalizeVoiceText(name);
    if (clean.length < 3) continue;
    const first = clean.split(' ')[0];
    if (first && early.has(first)) return true;
  }
  return false;
}

function normalizeSpeculation(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordOverlap(a: string, b: string): number {
  const left = new Set(a.split(' ').filter(Boolean));
  const right = new Set(b.split(' ').filter(Boolean));
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const word of left) if (right.has(word)) intersection += 1;
  return intersection / new Set([...left, ...right]).size;
}

function cleanVoiceReply(text: string): string {
  return text
    .replace(/\[\[[^\]]*\]\]/g, ' ')
    .replace(/\bNO_REPLY\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function serializeSession(session: VoiceSession): VoiceStatus {
  return {
    guildId: session.guildId,
    channelId: session.channelId,
    startedAt: session.startedAt,
    playing: session.player.state.status === AudioPlayerStatus.Playing,
    processing: session.processing,
    activeUsers: session.activeUsers.size,
    listening: session.listening,
  };
}

function cleanDisplayName(displayName?: string): string {
  if (!displayName) return '';
  return displayName
    .replace(/<@!?\d+>/g, ' ')
    .replace(/\bhttps?:\/\/\S+/giu, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[`*_~>#|<>@]/g, ' ')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
}

function greetingFor(displayName: string, guildId: string): string {
  const name = displayName.trim();
  const variants = name
    ? [
        `Hola, ${name}. ¿Cómo va todo?`,
        `Buenas, ${name}. ¿Qué se cuenta?`,
        `Hey, ${name}. ¿Todo bien?`,
      ]
    : ['Hola. ¿Cómo va todo?', 'Buenas. ¿Qué se cuenta?', 'Hey. ¿Todo bien?'];
  let hash = 0;
  for (const char of guildId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return variants[hash % variants.length] ?? 'Hola. ¿Cómo va todo?';
}
