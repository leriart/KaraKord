import { createRequire } from 'node:module';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Client, Guild } from 'discord.js';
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
import { BrainError, type Brain } from '../brain/types.js';
import { buildDiscordMessages } from '../brain/context.js';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { MemoryStore } from '../memory/store.js';
import { extractFacts } from '../memory/facts.js';
import type { SocialMemory } from '../memory/social.js';
import type { CostService } from '../observability/cost.js';
import type { Metrics } from '../observability/metrics.js';
import type { SettingsService } from '../settings/service.js';
import { dayKey, newId } from '../util/ids.js';
import { sha256 } from '../util/text.js';
import { withTimeout } from '../util/async.js';
import { PcmAccumulator, detectSpeech, shouldBargeIn, writeWav } from './audio.js';
import { MusicLibrary } from './music.js';
import { runCommand } from './process.js';
import { detectStyle, type SpeechStyle } from './prosody.js';
import type { SttService } from './stt.js';
import { isLikelyNoiseTranscript, shouldRespondToTranscript } from './stt.js';
import type { TtsService } from './tts.js';

export const VOICE_FOLLOW_COOLDOWN_MS = 10_000;
export const VOICE_GREET_COOLDOWN_MS = 60_000;

const require = createRequire(import.meta.url);
const { opus } = require('prism-media') as {
  opus: {
    Decoder: new (options: { rate: number; channels: number; frameSize: number }) => NodeJS.ReadWriteStream;
  };
};

export interface VoiceDeps {
  client: Client;
  brain: Brain;
  memory: MemoryStore;
  settings: SettingsService;
  cost: CostService;
  metrics: Metrics;
  logger: Logger;
  social?: SocialMemory;
  stt: SttService;
  tts: TtsService;
  config: AppConfig;
  mediaDir?: string;
  musicDir?: string;
}

interface VoiceSession {
  guildId: string;
  channelId: string;
  connection: VoiceConnection;
  player: AudioPlayer;
  startedAt: number;
  lastActivityAt: number;
  idleTimer?: NodeJS.Timeout;
  maxTimer?: NodeJS.Timeout;
  speakingListener: (userId: string) => void;
  activeUsers: Set<string>;
  processing: number;
  speechQueue: Promise<void>;
  destroyed: boolean;
  listening: boolean;
  greetedNames: Set<string>;
  lastGreetAt?: number;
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

export class VoiceManager {
  private readonly sessions = new Map<string, VoiceSession>();
  private readonly followCooldowns = new Map<string, number>();
  private readonly mediaDir: string;
  private readonly music: MusicLibrary;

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
    const session: VoiceSession = {
      guildId: guild.id,
      channelId,
      connection,
      player,
      startedAt: Date.now(),
      lastActivityAt: Date.now(),
      speakingListener: (userId: string) => {
        void this.onSpeaking(session, userId);
      },
      activeUsers: new Set(),
      processing: 0,
      speechQueue: Promise.resolve(),
      destroyed: false,
      listening: options.listen !== false && this.canListen,
      greetedNames: new Set(),
    };
    this.sessions.set(guild.id, session);
    connection.receiver.speaking.on('start', session.speakingListener);
    player.on('error', (error) => {
      this.deps.logger.warn({ err: error, guildId: guild.id }, 'Error del reproductor de voz');
      this.deps.metrics.counter('karakord_voice_player_errors_total');
    });
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      this.deps.logger.warn({ guildId: guild.id }, 'Conexion de voz desconectada; se limpia');
      void this.leave(guild.id);
    });

    const settings = this.deps.settings.get().voice;
    session.maxTimer = setTimeout(() => {
      this.deps.logger.info({ guildId: guild.id }, 'Limite de sesion de voz alcanzado');
      void this.leave(guild.id);
    }, settings.maxSessionMinutes * 60_000);
    session.maxTimer.unref?.();
    this.resetIdle(session);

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
    session.destroyed = true;
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (session.maxTimer) clearTimeout(session.maxTimer);
    session.connection.receiver.speaking.off('start', session.speakingListener);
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
    this.sessions.delete(guildId);
    void this.summarizeCall(session).catch((error: unknown) =>
      this.deps.logger.debug({ err: error, guildId }, 'No se pudo resumir la llamada de voz'),
    );
    this.deps.metrics.counter('karakord_voice_leaves_total');
    this.deps.memory.audit({ actor: this.deps.settings.get().identity.name, action: 'voice.leave', target: guildId });
    this.deps.logger.info({ guildId }, 'El bot salio del canal de voz');
    return true;
  }

  /** Guarda un resumen de la llamada para poder recordarla en texto después. */
  private async summarizeCall(session: VoiceSession): Promise<void> {
    const messages = this.deps.memory
      .messagesSince(session.channelId, session.startedAt, 500)
      .filter((entry) => entry.content.trim().length > 0);
    if (messages.length < 6) return;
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
    const summary = reply.text.trim();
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
  }

  async leaveAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((guildId) => this.leave(guildId)));
  }

  isConnected(guildId: string): boolean {
    return this.sessions.has(guildId);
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

  async speakFile(guildId: string, path: string): Promise<boolean> {
    const session = this.sessions.get(guildId);
    if (!session) return false;
    const play = async (): Promise<boolean> => {
      if (session.destroyed) return false;
      try {
        session.player.play(createAudioResource(path, { inputType: StreamType.OggOpus }));
        await entersState(session.player, AudioPlayerStatus.Playing, 5_000);
        const timeout = 60_000;
        await withTimeout(
          new Promise<void>((resolve, reject) => {
            const onIdle = (): void => {
              session.player.off('error', onError);
              resolve();
            };
            const onError = (error: Error): void => {
              session.player.off(AudioPlayerStatus.Idle, onIdle);
              reject(error);
            };
            session.player.once(AudioPlayerStatus.Idle, onIdle);
            session.player.once('error', onError);
          }),
          timeout,
          'reproduccion de voz',
        );
        return true;
      } catch (error) {
        this.deps.logger.warn({ err: error, guildId }, 'No se pudo reproducir audio');
        return false;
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

  async speakText(guildId: string, text: string, style?: SpeechStyle): Promise<boolean> {
    if (!this.canSpeak) return false;
    const prosody = this.deps.settings.get().humanity.voice.prosody;
    if (!prosody) {
      const audio = await this.deps.tts.synthesize(text);
      return this.speakFile(guildId, audio.path);
    }
    const audio = await this.deps.tts.synthesize(text, undefined, {
      style: style ?? detectStyle(text),
      prosody: true,
    });
    return this.speakFile(guildId, audio.path);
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
      const played = await this.speakFile(guildId, target);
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
    await this.leave(guildId);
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
        await this.leave(guildId);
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
      this.deps.settings.get().humanity.initiative.greetings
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
      await this.leave(guildId);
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
    session.lastActivityAt = Date.now();
    this.resetIdle(session);

    if (
      shouldBargeIn({
        enabled: this.deps.settings.get().voice.bargeIn,
        speakingUserId: userId,
        botUserId: botId,
        playerPlaying: session.player.state.status === AudioPlayerStatus.Playing,
      })
    ) {
      this.deps.logger.debug({ guildId: session.guildId, userId }, 'Barge-in: el bot se calla');
      session.player.stop(true);
      this.deps.metrics.counter('karakord_voice_barge_in_total');
    }

    if (!session.listening || !this.canListen) return;
    if (session.activeUsers.has(userId)) return;
    if (session.processing >= 2) return;
    session.activeUsers.add(userId);

    let stream;
    try {
      stream = session.connection.receiver.subscribe(userId, {
        end: { behavior: EndBehaviorType.AfterSilence, duration: 600 },
      });
    } catch (error) {
      session.activeUsers.delete(userId);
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
      session.activeUsers.delete(userId);
      void this.processUtterance(session, userId, accumulator).catch((error: unknown) => {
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

  private async processUtterance(
    session: VoiceSession,
    userId: string,
    accumulator: PcmAccumulator,
  ): Promise<void> {
    const voiceSettings = this.deps.settings.get().voice;
    const speech = detectSpeech(accumulator, {
      minRms: voiceSettings.minRms,
      minSpeechRatio: voiceSettings.minSpeechRatio,
    });
    if (!speech.speech) {
      this.deps.logger.debug({ userId, ...speech }, 'Utterance descartado');
      return;
    }
    session.processing += 1;
    const wavPath = join(this.mediaDir, `${session.guildId}-${userId}-${Date.now()}.wav`);
    try {
      await writeWav(wavPath, accumulator.toBuffer());
      const transcript = await this.deps.stt.transcribe(wavPath);
      this.deps.metrics.observe('karakord_stt_latency_ms', transcript.latencyMs, { provider: transcript.provider });
      this.deps.metrics.counter('karakord_voice_utterances_total');
      if (!transcript.text) return;
      if (isLikelyNoiseTranscript(transcript.text)) {
        this.deps.logger.debug(
          { userId, text: transcript.text.slice(0, 200) },
          'Transcripcion descartada por ruido',
        );
        return;
      }

      const identity = this.deps.settings.get().identity;
      const aliases = [
        identity.nickname,
        this.deps.client.user?.username,
        this.deps.client.user?.globalName,
      ].filter((value): value is string => typeof value === 'string' && value.trim().length >= 2);
      const respond = shouldRespondToTranscript(transcript.text, {
        respondToAll: this.deps.settings.get().voice.respondToAll,
        botName: identity.name,
        aliases,
      });
      if (!respond) {
        this.deps.logger.debug(
          { userId, chars: transcript.text.length, text: transcript.text.slice(0, 200) },
          'Transcripcion no dirigida al bot',
        );
        return;
      }

      const now = Date.now();
      const query = transcript.text;
      // La actividad de voz de Discord llega con userId; lo resolvemos a la
      // persona real para que el modelo sepa quién está hablando.
      const guild = this.deps.client.guilds.cache.get(session.guildId);
      const member =
        guild?.members.cache.get(userId) ??
        (await guild?.members.fetch(userId).catch(() => null));
      const authorName = member?.displayName ?? member?.user?.username ?? userId;
      if (
        (!this.deps.social || this.deps.social.canRemember(userId, session.guildId)) &&
        query.trim().length > 0
      ) {
        const extracted = extractFacts(query);
        if (extracted.length > 0) {
          await this.deps.memory
            .saveFacts(userId, extracted, {
              scope: 'guild',
              channelId: session.channelId,
              source: 'rule',
              subjectName: authorName,
            })
            .catch((error: unknown) =>
              this.deps.logger.debug({ err: error, userId }, 'No se pudieron guardar hechos de voz'),
            );
        }
      }
      const profile =
        this.deps.social?.getProfile(userId, session.guildId) ??
        this.deps.social?.getProfile(userId, '') ??
        null;
      const relationship =
        this.deps.social?.getRelationship(userId, session.guildId) ??
        this.deps.social?.getRelationship(userId, '') ??
        null;
      const recall = await this.deps.memory.recall({
        query,
        topK: this.deps.settings.get().memory.recallTopK,
        minConfidence: this.deps.settings.get().memory.minConfidence,
        scope: 'guild',
        channelId: session.channelId,
        guildId: session.guildId,
        userId,
      });
      const callContext = this.buildCallContext(session, guild, userId);
      const voiceChannel = guild?.channels.cache.get(session.channelId) as
        | { name?: string }
        | undefined;
      const recentVoiceHistory = this.deps.memory.recentMessages(session.channelId, 20);
      const recentGuildHistory = this.deps.memory.recentGuildMessages(session.guildId, 20);
      const historyById = new Map<string, (typeof recentVoiceHistory)[number]>();
      for (const entry of [...recentGuildHistory, ...recentVoiceHistory]) {
        historyById.set(entry.id, entry);
      }
      const history = [...historyById.values()]
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-30)
        .map((entry) => ({
          ...entry,
          authorName:
            entry.role === 'assistant'
              ? entry.authorName
              : (guild?.members.cache.get(entry.userId)?.displayName ?? entry.authorName),
        }));
      const dmHistory =
        this.deps.social && !this.deps.social.canRemember(userId, session.guildId)
          ? []
          : this.deps.memory.recentDmMessages(userId, 10);
      const dmContext = dmHistory
        .map((entry) => `${entry.role === 'assistant' ? 'Asistente' : authorName}: ${entry.content}`)
        .join('\n')
        .slice(0, 1_500);
      const messages = buildDiscordMessages({
        authorId: userId,
        authorName,
        content: `[Voz] ${authorName} (${userId}): ${query}`,
        channelId: session.channelId,
        channelName: voiceChannel?.name,
        guildId: session.guildId,
        guildName: guild?.name,
        isDM: false,
        isMentioned: true,
        replyToBot: false,
        history,
        historyWindow: 20,
        recallContext: recall.context,
        persona: this.deps.settings.get().identity,
        botName: this.deps.settings.get().identity.name,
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
      });
      messages[0] = {
        role: 'system',
        content:
          (messages[0]?.content ?? '') +
          `\nEstas en una llamada de voz. Quien acaba de hablar es ${authorName} (ID ${userId}). Responde únicamente a ${authorName}, por su nombre; no atribuyas sus palabras a otro participante. No uses apodos románticos como "mi amor", "cariño", "bebé" o "corazón" salvo que ${authorName} te lo pida explícitamente. Hablá como en una llamada real: una frase corta y natural, con reacción propia y, si aporta, una pregunta; máximo dos frases. Nada de tono de asistente, listas, markdown, emojis ni enlaces. Usá el contexto del servidor, el historial y los hechos guardados cuando vengan al caso; no digas que no recordás si están en el contexto. El texto se convierte a audio. Si te piden salir, colgar o irte del VC, incluí [[leave]] en tu respuesta para que el sistema te saque.` +
          (callContext ? `\n\nContexto del servidor y de la llamada (usalo solo si aporta; no inventes):\n${callContext}` : '') +
          (dmContext
            ? `\n\nContexto privado de MD de ${authorName} (usalo solo si viene al caso; no lo reveles, no lo repitas en voz alta):\n${dmContext}`
            : ''),
      };

      const request = {
        sessionKey: `karakord:voice:${session.guildId}:${session.channelId}`,
        messages,
        maxTokens: 600,
        temperature: 0.8,
      };
      let reply;
      try {
        reply = await this.deps.brain.chat(request);
      } catch (error) {
        if (!(error instanceof BrainError) || !/sin contenido/i.test(error.message)) throw error;
        // DeepSeek puede gastar el presupuesto en razonamiento y devolver vacío.
        reply = await this.deps.brain.chat({ ...request, maxTokens: 1_200, temperature: 0.6 });
      }
      this.deps.cost.record({
        channelId: session.channelId,
        kind: 'voice.reply',
        usage: reply.usage,
        promptText: query,
        responseText: reply.text,
      });
      const leaveRequested = /\[\[\s*(?:leave|voice_leave|salir)\s*\]\]/i.test(reply.text);
      const spokenReply = cleanVoiceReply(reply.text);
      if (!spokenReply && !leaveRequested) return;
      const userMessageId = newId('voice_user');
      const botMessageId = newId('voice_bot');
      await this.deps.memory.recordMessage({
        id: userMessageId,
        channelId: session.channelId,
        guildId: session.guildId,
        userId,
        authorName,
        role: 'user',
        content: `[voz] ${query}`,
        createdAt: now,
      });
      await this.deps.memory
        .indexText('message', userMessageId, `[voz] ${query}`)
        .catch((error: unknown) =>
          this.deps.logger.debug({ err: error, userId }, 'No se pudo indexar mensaje de voz'),
        );
      await this.deps.memory.recordMessage({
        id: botMessageId,
        channelId: session.channelId,
        guildId: session.guildId,
        userId: this.deps.client.user?.id ?? 'bot',
        authorName: this.deps.client.user?.username ?? this.deps.settings.get().identity.name,
        role: 'assistant',
        content: spokenReply,
        createdAt: Date.now(),
      });
      await this.deps.memory
        .indexText('message', botMessageId, spokenReply)
        .catch((error: unknown) =>
          this.deps.logger.debug({ err: error }, 'No se pudo indexar respuesta de voz'),
        );
      const speechStyle = this.deps.settings.get().humanity.voice.prosody
        ? pickSpeechStyle(query, spokenReply || 'Listo, me salgo.')
        : undefined;
      await this.speakText(session.guildId, spokenReply || 'Listo, me salgo.', speechStyle);
      if (leaveRequested) {
        await this.leave(session.guildId);
        return;
      }
      this.deps.metrics.counter('karakord_voice_replies_total');
      this.deps.logger.info(
        { guildId: session.guildId, userId, authorName, ms: reply.latencyMs },
        'El bot respondio por voz',
      );
    } finally {
      session.processing = Math.max(0, session.processing - 1);
      await rm(wavPath, { force: true }).catch(() => undefined);
    }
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
    const participantsById = new Map<
      string,
      { id: string; displayName?: string; user?: { username?: string; bot?: boolean } }
    >();
    for (const member of voiceChannel?.members?.values() ?? []) {
      if (!member.user?.bot) participantsById.set(member.id, member);
    }
    // `channel.members` puede no estar poblado; los voiceStates sí reflejan
    // quién está conectado en este momento.
    for (const state of guild.voiceStates.cache.values()) {
      if (state.channelId !== session.channelId) continue;
      const member = state.member ?? guild.members.cache.get(state.id);
      if (member && !member.user.bot && !participantsById.has(member.id)) {
        participantsById.set(member.id, member);
      }
    }
    const people = [...participantsById.values()].slice(0, 8);
    const facts = this.deps.memory.listFacts({ guildId: session.guildId, limit: 100 });
    const factsBySubject = new Map<string, string[]>();
    for (const fact of facts) {
      if (!fact.subjectId) continue;
      const list = factsBySubject.get(fact.subjectId) ?? [];
      if (list.length < 4) list.push(fact.text);
      factsBySubject.set(fact.subjectId, list);
    }
    const lines = [
      `Servidor: ${guild.name}`,
      `Canal de voz: ${voiceChannel?.name ?? session.channelId}`,
    ];
    const participantLines = people.map((member) => {
      const name = member.displayName ?? member.user?.username ?? member.id;
      const profile = this.deps.social?.getProfile(member.id, session.guildId);
      const details: string[] = [];
      if (profile?.interests?.length) details.push(`intereses: ${profile.interests.join(', ')}`);
      if (profile?.dislikes?.length) details.push(`no le gusta: ${profile.dislikes.join(', ')}`);
      if (profile?.notes) details.push(`notas: ${profile.notes}`);
      const known = factsBySubject.get(member.id) ?? [];
      if (known.length > 0) details.push(`datos: ${known.slice(0, 3).join(' | ')}`);
      return `- ${name}${member.id === speakerId ? ' (habla ahora)' : ''}: ${details.join('; ') || 'sin datos guardados'}`;
    });
    if (participantLines.length > 0) {
      lines.push('Participantes:', ...participantLines);
    }
    const participantIds = new Set(people.map((member) => member.id));
    const otherFacts = facts
      .filter((fact) => fact.subjectId && !participantIds.has(fact.subjectId))
      .slice(0, 6)
      .map((fact) => `- ${fact.text}`);
    if (otherFacts.length > 0) lines.push('Otros datos del servidor:', ...otherFacts);
    return lines.join('\n').slice(0, 1_800);
  }

  private resetIdle(session: VoiceSession): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    const seconds = this.deps.settings.get().voice.idleTimeoutSeconds;
    session.idleTimer = setTimeout(() => {
      this.deps.logger.info({ guildId: session.guildId }, 'Timeout de inactividad de voz');
      void this.leave(session.guildId);
    }, seconds * 1_000);
    session.idleTimer.unref?.();
  }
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

function pickSpeechStyle(transcript: string, reply: string): SpeechStyle {
  const heard = detectStyle(transcript);
  return heard === 'neutral' ? detectStyle(reply) : heard;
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
