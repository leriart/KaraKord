import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'discord.js';
import { AgentService, parseAgentPlan, shouldRunConversationCheck, type AgentTtsPort } from '../src/agent/service.js';
import { AGENT_TOOLS } from '../src/agent/tools.js';
import { HumanStateService } from '../src/human/state.js';
import type { GifService } from '../src/actions/gifs.js';
import type { MemeService } from '../src/actions/memes.js';
import type { WebSearchPort } from '../src/actions/webSearch.js';
import type { VoiceManager } from '../src/voice/manager.js';
import type { ImageGenerationService } from '../src/actions/imageGeneration.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { logger } from '../src/logger.js';
import { FakeBrain } from './helpers/fakeBrain.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

function fakeVoice() {
  const calls: string[] = [];
  const spoken: string[] = [];
  const played: string[] = [];
  const soundboard: string[] = [];
  let connected = false;
  let listening = true;
  const sessionStatus = (guildId: string) => ({
    guildId,
    channelId: 'voice-1',
    startedAt: 1,
    playing: false,
    processing: 0,
    activeUsers: 1,
    listening,
  });
  const status = (guildId?: string) => {
    if (!guildId) return connected ? [sessionStatus('guild-1')] : [];
    return connected ? sessionStatus(guildId) : null;
  };
  return {
    get available() {
      return true;
    },
    get canSpeak() {
      return true;
    },
    get canListen() {
      return true;
    },
    calls,
    spoken,
    played,
    soundboard,
    setConnected(value: boolean) {
      connected = value;
    },
    isConnected() {
      return connected;
    },
    status,
    async join(_guild: unknown, channelId: string, options?: { listen?: boolean }) {
      connected = true;
      listening = options?.listen !== false;
      calls.push(`join:${channelId}:${listening}`);
      return sessionStatus('guild-1');
    },
    async leave() {
      connected = false;
      calls.push('leave');
      return true;
    },
    setListening(_guildId: string, enabled: boolean) {
      listening = enabled;
      calls.push(`listen:${enabled}`);
      return true;
    },
    async speakText(_guildId: string, text: string) {
      spoken.push(text);
      return true;
    },
    async playMusic(_guildId: string, query?: string) {
      played.push(query ?? '');
      return { ok: true, title: 'pista' };
    },
    async playSoundboard(_guildId: string, name: string) {
      soundboard.push(name);
      return true;
    },
  };
}

function build(
  sent: Array<Record<string, unknown>>,
  plan: string,
  scheduleIntent?: (input: { at: number; goal: string }) => { id: string; at: number },
  options: {
    brain?: FakeBrain;
    webSearch?: WebSearchPort;
    gifs?: GifService;
    memes?: MemeService;
    tenorApiKey?: string;
    voice?: VoiceManager;
    tts?: AgentTtsPort;
    humanState?: HumanStateService;
    image?: ImageGenerationService;
  } = {},
) {
  env = createTestEnv();
  const humanState = options.humanState ?? new HumanStateService(env.db, 'UTC');
  const reactions: Array<{ messageId: string; emoji: string }> = [];
  const replies: Array<Record<string, unknown>> = [];
  const channel = {
    id: 'channel-1',
    name: 'general',
    type: 0,
    guildId: 'guild-1',
    isVoiceBased: () => false,
    send: async (payload: Record<string, unknown>) => {
      sent.push(payload);
      return { id: `sent-${sent.length}`, channelId: 'channel-1' };
    },
    messages: {
      fetch: async (messageId: string) => ({
        id: messageId,
        author: { id: 'user-1', username: 'Alex', globalName: 'Alex' },
        react: async (emoji: string) => {
          reactions.push({ messageId, emoji });
          return { emoji };
        },
        reply: async (payload: Record<string, unknown>) => {
          replies.push({ messageId, ...payload });
          return { id: `reply-${replies.length}`, channelId: 'channel-1' };
        },
      }),
    },
  };
  const voiceChannel = {
    id: 'voice-1',
    name: 'General',
    type: 2,
    isVoiceBased: () => true,
    members: { size: 2 },
  };
  const guild = {
    id: 'guild-1',
    name: 'Test Guild',
    channels: {
      cache: new Map<string, unknown>([
        ['channel-1', channel],
        ['voice-1', voiceChannel],
      ]),
    },
    members: {
      cache: new Map([
        ['user-1', { voice: { channelId: 'voice-1' } }],
        [
          '222',
          {
            id: '222',
            displayName: 'Héctor',
            user: { id: '222', username: 'hector', globalName: 'Héctor' },
          },
        ],
      ]),
      fetch: async (id: string) => {
        if (id === '222') {
          return {
            id: '222',
            displayName: 'Héctor',
            user: { id: '222', username: 'hector', globalName: 'Héctor' },
          };
        }
        return null;
      },
    },
    voiceStates: {
      cache: new Map([['user-1', { channelId: 'voice-1' }]]),
    },
    stickers: {
      cache: new Map([
        ['123456789012345678', { id: '123456789012345678', name: 'feliz', available: true }],
      ]),
    },
    emojis: {
      cache: new Map([
        [
          '111111111111111111',
          { id: '111111111111111111', name: 'pog', animated: false, available: true },
        ],
      ]),
    },
  };
  const dms: Array<{ userId: string; content: unknown }> = [];
  const dmPayloads: Array<Record<string, unknown>> = [];
  const dmChannel = {
    id: 'dm-channel-1',
    type: 1,
    isDMBased: () => true,
    send: async (payload: Record<string, unknown>) => {
      sent.push(payload);
      return { id: `dm-sent-${sent.length}`, channelId: 'dm-channel-1' };
    },
  };
  const client = {
    user: { id: 'bot', username: 'KaraKord' },
    guilds: { cache: new Map([['guild-1', guild]]) },
    channels: {
      fetch: async (id: string) => (id === 'dm-channel-1' ? dmChannel : channel),
    },
    users: {
      fetch: async (id: string) => ({
        id,
        username: 'Alex',
        displayName: 'Alex',
        send: async (payload: Record<string, unknown>) => {
          dms.push({ userId: id, content: payload.content });
          dmPayloads.push(payload);
          return { id: `dm-${dms.length}`, channelId: `dm-channel-${id}` };
        },
      }),
    },
  } as unknown as Client;
  env.settings.update({
    agent: { enabled: true, autonomy: true, maxSteps: 2, maxActionsPerHour: 6, maxMessagesPerRun: 1 },
  });
  const brain = options.brain ?? new FakeBrain(plan);
  const agent = new AgentService({
    client,
    brain,
    memory: env.memory,
    social: env.social,
    settings: env.settings,
    cost: new CostService(env.memory, env.settings, new Metrics()),
    metrics: new Metrics(),
    logger,
    webSearch: options.webSearch,
    gifs: options.gifs,
    memes: options.memes,
    tenorApiKey: options.tenorApiKey,
    voice: options.voice,
    tts: options.tts,
    humanState,
    image: options.image,
    scheduleIntent: scheduleIntent
      ? (input) => scheduleIntent({ at: input.at, goal: input.goal })
      : undefined,
  });
  return { agent, brain, reactions, dms, dmPayloads, replies, humanState, guild };
}

function addGuildVisibilityChannel(
  guild: { channels: { cache: Map<string, unknown> }; roles?: unknown },
  id: string,
  name: string,
  viewableByEveryone: boolean,
): void {
  guild.channels.cache.set(id, {
    id,
    name,
    type: 0,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => viewableByEveryone }),
  });
  guild.roles = { everyone: { id: 'role-everyone' } };
}

function recordHistory(
  channelId: string,
  role: 'user' | 'assistant',
  content: string,
  id: string,
  createdAt: number,
  guildId = 'guild-1',
): void {
  env.memory.recordMessage({
    id,
    channelId,
    guildId,
    userId: role === 'assistant' ? 'bot' : 'user-1',
    authorName: role === 'assistant' ? 'KaraKord' : 'Alex',
    role,
    content,
    createdAt,
  });
}

describe('agente autónomo', () => {
  it('parsea un plan con acciones y rechaza texto sin JSON', () => {
    expect(parseAgentPlan('{"thought":"x","actions":[{"tool":"no_action","args":{}}]}')).toMatchObject({
      thought: 'x',
      actions: [{ tool: 'no_action' }],
    });
    expect(parseAgentPlan('hola')).toBeNull();
    expect(parseAgentPlan('{"actions":"nada"}')).toBeNull();
  });

  it('envía un mensaje cuando el agente decide actuar', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"aporto algo","actions":[{"tool":"send_message","args":{"text":"Se me ocurrió una pregunta."}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(true);
    expect(sent[0]?.content).toContain('Se me ocurrió');
  });

  it('no cita en el canal público lo que el autor dijo en un canal privado del mismo servidor', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, brain, guild } = build(
      sent,
      '{"thought":"nada que aportar","actions":[{"tool":"no_action","args":{}}]}',
    );
    env.memory.ensureChannel('channel-2', 'guild-1', 'staff');
    env.memory.ensureChannel('channel-3', 'guild-1', 'anuncios');
    env.memory.recordMessage({
      id: 'privado-staff',
      channelId: 'channel-2',
      guildId: 'guild-1',
      userId: 'user-1',
      authorName: 'Alex',
      role: 'user',
      content: 'En staff hablamos del secreto 4242',
      createdAt: Date.now() - 40_000,
    });
    env.memory.recordMessage({
      id: 'publico-anuncios',
      channelId: 'channel-3',
      guildId: 'guild-1',
      userId: 'user-1',
      authorName: 'Alex',
      role: 'user',
      content: 'En anuncios hablamos de Terraria',
      createdAt: Date.now() - 30_000,
    });
    addGuildVisibilityChannel(guild, 'channel-2', 'staff', false);
    addGuildVisibilityChannel(guild, 'channel-3', 'anuncios', true);

    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });

    const prompt = (brain.calls[0]?.messages ?? [])
      .map((entry) => entry.content)
      .join('\n');
    expect(prompt).toContain('Terraria');
    expect(prompt).not.toContain('secreto 4242');
  });

  it('no actúa mientras la pausa global está activa', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"aporto algo","actions":[{"tool":"send_message","args":{"text":"Hola."}}]}',
    );
    env.settings.update({ behavior: { paused: true } }, 'test');
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(false);
    expect(result.skipped).toBe('pausa global');
    expect(sent).toHaveLength(0);
  });

  it('envía 2-3 mensajes seguidos con send_consecutive', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"pruebo seguidos","actions":[{"tool":"send_consecutive","args":{"texts":["Uno","Dos","Tres"]}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
      goal: 'mándame tres mensajes seguidos',
    });
    expect(result.sent).toBe(true);
    expect(sent.map((payload) => payload.content)).toEqual(['Uno', 'Dos', 'Tres']);
  });

  it('manda un segundo mensaje propio con send_followup', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"me interesa el tema","actions":[{"tool":"send_followup","args":{"text":"Se me quedó dando vueltas lo de los shaders."}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toContain('shaders');
  });

  it('cita el mensaje al hacer un seguimiento', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, replies } = build(
      sent,
      '{"thought":"cito","actions":[{"tool":"send_followup","args":{"text":"Sobre esto, se me ocurrió algo.","replyToMessageId":"123456789012345678"}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(true);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.messageId).toBe('123456789012345678');
    expect(String(replies[0]?.content)).toContain('se me ocurrió');
  });

  it('menciona a la persona al hacer un seguimiento', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"menciono","actions":[{"tool":"send_followup","args":{"text":"¿Seguimos?","mentionUserId":"222"}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(true);
    expect(String(sent[0]?.content)).toContain('<@222>');
  });

  it('no repite el seguimiento dentro del cooldown', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const plan =
      '{"thought":"aporto otra cosa","actions":[{"tool":"send_followup","args":{"text":"Otra idea suelta."}}]}';
    const { agent } = build(sent, plan);
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    const second = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-2',
    });
    expect(second.sent).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('no manda un seguimiento viejo si ya hay un mensaje humano nuevo', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"respondo","actions":[{"tool":"send_followup","args":{"text":"Sigo con lo mío."}}]}',
    );
    env.memory.recordMessage({
      id: 'human-new',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: 'user-2',
      authorName: 'Otra persona',
      role: 'user',
      content: 'Espera, te pregunto otra cosa',
    });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('manda el segundo mensaje también por MD', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"me interesa","actions":[{"tool":"send_followup","args":{"text":"Se me ocurrió otra cosa."}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      channelId: 'dm-channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(true);
    expect(sent[0]?.content).toContain('otra cosa');
  });

  it('incluye señales de interés en el contexto de continuación', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const brain = new FakeBrain(
      '{"thought":"no aporta","actions":[{"tool":"no_action","args":{}}]}',
    );
    const { agent } = build(sent, '', undefined, { brain });
    env.memory.recordMessage({
      id: 'bot-reply',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: 'bot',
      authorName: 'KaraKord',
      role: 'assistant',
      content: 'Te respondo.',
    });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    const context = JSON.parse(String(brain.calls[0]?.messages[1]?.content)) as {
      recent?: Array<{ id?: string; authorId?: string }>;
      silence?: {
        botSpokeLast?: boolean;
        lastMessage?: { id?: string; authorId?: string };
        lastHumanMessage?: unknown;
      };
      continuation?: { allowed?: boolean; interest?: { humanMessagesRecently?: number } };
    };
    expect(context.continuation?.allowed).toBe(true);
    expect(context.continuation?.interest?.humanMessagesRecently).toBe(0);
    expect(context.recent?.[0]?.id).toBe('bot-reply');
    expect(context.recent?.[0]?.authorId).toBe('bot');
    expect(context.silence?.botSpokeLast).toBe(true);
    expect(context.silence?.lastMessage?.id).toBe('bot-reply');
    expect(context.silence?.lastMessage?.authorId).toBe('bot');
  });

  it('cita un mensaje concreto con reply_message', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, replies } = build(
      sent,
      '{"thought":"le contesto a eso","actions":[{"tool":"reply_message","args":{"messageId":"otro-msg","text":"Eso mismo pienso","ping":false}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(true);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.messageId).toBe('otro-msg');
    expect(String(replies[0]?.content)).toContain('Eso mismo');
    expect((replies[0]?.allowedMentions as { repliedUser?: boolean })?.repliedUser).toBe(false);
  });

  it('escribe por MD a alguien autorizado sin pedir aprobación', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, dms } = build(
      sent,
      '{"thought":"retomo el MD","actions":[{"tool":"send_message","args":{"userId":"111","text":"Oye, ¿cómo va lo del examen?"}}]}',
    );
    env.settings.update({ access: { dmWhitelist: ['111'] } });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: '111',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(true);
    expect(dms).toHaveLength(1);
    expect(dms[0]?.userId).toBe('111');
    expect(String(dms[0]?.content)).toContain('examen');
  });

  it('también envía directo con request_dm si ya está autorizado', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, dms } = build(
      sent,
      '{"thought":"retomo","actions":[{"tool":"request_dm","args":{"userId":"222","text":"¿Seguimos mañana?","reason":"retomar"}}]}',
    );
    env.settings.update({ access: { dmWhitelist: ['222'] } });
    const result = await agent.run({
      type: 'scheduled',
      guildId: undefined,
      channelId: 'dm-channel-222',
      userId: '222',
    });
    expect(result.sent).toBe(true);
    expect(dms.map((entry) => entry.userId)).toEqual(['222']);
  });

  it('manda un dibujo por MD a una persona de la whitelist', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const image = {
      findImage: async () => ({ id: 'img-1', path: '/tmp/fake.png' }),
      claimDelivery: async () => true,
      releaseDelivery: () => undefined,
      markDelivered: async () => undefined,
      gallery: async () => [],
    } as unknown as ImageGenerationService;
    const { agent, dms, dmPayloads } = build(
      sent,
      '{"thought":"entrego","actions":[{"tool":"send_image","args":{"imageId":"img-1","recipientUserId":"222","caption":"Ahí va"}}]}',
      undefined,
      { image },
    );
    env.settings.update({
      access: { dmWhitelist: ['222'] },
      humanity: { actions: { imageGeneration: true } },
    });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(true);
    expect(dms.map((entry) => entry.userId)).toEqual(['222']);
    expect(dmPayloads[0]?.files).toHaveLength(1);
  });

  it('expone los contactos autorizados de MD al owner', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const brain = new FakeBrain('{"thought":"no aporta","actions":[]}');
    const { agent } = build(sent, '', undefined, { brain });
    env.settings.update({
      access: { ownerUsers: ['user-1'], dmWhitelist: ['222'] },
    });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    const payload = JSON.parse(String(brain.calls[0]?.messages[1]?.content)) as {
      dmContacts?: Array<{ id: string }>;
    };
    expect(payload.dmContacts).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: '222' })]),
    );
  });

  it('pide aprobación al owner para un MD a alguien no autorizado', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, dms } = build(
      sent,
      '{"thought":"pido permiso","actions":[{"tool":"request_dm","args":{"userId":"333","text":"Hola, ¿te escribo?","reason":"retomar"}}]}',
    );
    env.settings.update({
      agent: { allowDm: true },
      access: { ownerUsers: ['owner-1'], dmPolicy: 'whitelist', dmWhitelist: [] },
    });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(result.sent).toBe(false);
    expect(result.executed).toBe(1);
    // El mensaje al owner es la solicitud de aprobación, no el MD al destino.
    expect(dms.map((entry) => entry.userId)).toEqual(['owner-1']);
  });

  it('envía por MD aunque el modelo devuelva el userId como número', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, dms } = build(
      sent,
      '{"thought":"retomo","actions":[{"tool":"send_message","args":{"userId":111,"text":"Hola por MD"}}]}',
    );
    env.settings.update({ access: { dmWhitelist: ['111'] } });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: '111',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(true);
    expect(sent).toHaveLength(0);
    expect(dms).toEqual([{ userId: '111', content: 'Hola por MD' }]);
  });

  it('no publica en el canal si el userId del MD es inválido', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, dms } = build(
      sent,
      '{"thought":"retomo","actions":[{"tool":"send_message","args":{"userId":"no-es-un-id","text":"Hola por MD"}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(false);
    expect(sent).toHaveLength(0);
    expect(dms).toHaveLength(0);
  });

  it('no escribe por MD a alguien de la whitelist si los MD están apagados', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, dms } = build(
      sent,
      '{"thought":"retomo","actions":[{"tool":"send_message","args":{"userId":"222","text":"Hola"}}]}',
    );
    env.settings.update({
      agent: { allowDm: true },
      access: { dmPolicy: 'off', dmWhitelist: ['222'] },
    });
    const result = await agent.run({
      type: 'scheduled',
      guildId: undefined,
      channelId: 'dm-channel-222',
      userId: '222',
    });
    expect(result.sent).toBe(false);
    expect(dms).toHaveLength(0);
  });

  it('respeta no_action y no envía nada', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(sent, '{"thought":"no aporta","actions":[{"tool":"no_action"}]}');
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(result.sent).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('no permite que un no-admin cambie la persona del servidor', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"cambio","actions":[{"tool":"set_persona","args":{"name":"Hack"}}]}',
    );
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(env.memory.getGuildPersona('guild-1')).toBeNull();
  });

  it('permite a un admin cambiar la persona solo en su servidor', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"cambio","actions":[{"tool":"set_persona","args":{"name":"Kara","tone":"amable"}}]}',
    );
    env.settings.update({ access: { ownerUsers: ['user-1'] } });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(env.memory.getGuildPersona('guild-1')).toMatchObject({ name: 'Kara', tone: 'amable' });
  });

  it('puede programar un intento futuro con el momento que elige', async () => {
    const scheduled: Array<{ at: number; goal: string }> = [];
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"luego","actions":[{"tool":"schedule_intent","args":{"when":"en 2 horas","goal":"preguntar cómo salió"}}]}',
      (input) => {
        scheduled.push(input);
        return { id: 'job-1', at: input.at };
      },
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(result.sent).toBe(false);
    expect(sent).toHaveLength(0);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.goal).toContain('preguntar');
  });

  it('busca en internet y usa el resultado para responder', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const brain = new FakeBrain('');
    let step = 0;
    vi.spyOn(brain, 'chat').mockImplementation(async () => {
      step += 1;
      return {
        text:
          step === 1
            ? '{"thought":"necesito datos actuales","actions":[{"tool":"web_search","args":{"query":"última versión de node","freshness":"month"}}]}'
            : '{"thought":"ya tengo el dato","actions":[{"tool":"send_message","args":{"text":"La última LTS es Node 24."}}]}',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        latencyMs: 1,
        model: 'fake',
        streamed: false,
      };
    });
    const searches: Array<{ query: string; limit?: number; timeRange?: string }> = [];
    const webSearch: WebSearchPort = {
      async search(input) {
        searches.push(input);
        return {
          ok: true,
          query: input.query,
          answers: [],
          results: [
            {
              title: 'Node.js',
              url: 'https://nodejs.org/en',
              snippet: 'Node 24 es la versión LTS actual.',
            },
          ],
        };
      },
    };
    const { agent } = build(sent, '', undefined, { brain, webSearch });
    env.settings.update({
      search: { enabled: true, url: 'http://search.local:8080', maxResults: 4 },
    });

    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });

    expect(result.executed).toBe(2);
    expect(result.sent).toBe(true);
    expect(sent[0]?.content).toContain('Node 24');
    expect(searches[0]).toMatchObject({
      query: 'última versión de node',
      limit: 4,
      timeRange: 'month',
    });
  });

  it('envía un sticker del servidor con la herramienta send_media', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"cumplo lo prometido","actions":[{"tool":"send_media","args":{"kind":"sticker","query":"feliz"}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(result.sent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.stickers).toEqual(['123456789012345678']);
  });

  it('envía un GIF con la herramienta send_media', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const gifs = {
      find: async () => ({ path: '/tmp/fake.gif', title: 'Gato', source: 'local' }),
    } as unknown as GifService;
    const { agent } = build(
      sent,
      '{"thought":"busco GIF","actions":[{"tool":"send_media","args":{"kind":"gif","query":"gato"}}]}',
      undefined,
      { gifs },
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(result.sent).toBe(true);
    expect(sent[0]?.files).toHaveLength(1);
  });

  it('envía un meme con la herramienta send_media', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const memes = {
      create: async (spec: { template: string }) => ({
        kind: 'url',
        url: 'https://api.memegen.link/images/drake/pide/recibe.jpg',
        template: spec.template,
        source: 'memegen',
      }),
    } as unknown as MemeService;
    const { agent } = build(
      sent,
      '{"thought":"hago el meme","actions":[{"tool":"send_media","args":{"kind":"meme","template":"drake","topText":"pide","bottomText":"recibe"}}]}',
      undefined,
      { memes },
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(result.sent).toBe(true);
    const embeds = sent[0]?.embeds as Array<{ image?: { url?: string } }> | undefined;
    expect(embeds?.[0]?.image?.url).toContain('memegen.link');
  });

  it('reacciona al mensaje actual con un emoji personalizado por nombre', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, reactions } = build(
      sent,
      '{"thought":"reacciono","actions":[{"tool":"react","args":{"emoji":"pog"}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.executed).toBe(1);
    expect(reactions).toEqual([
      { messageId: 'message-1', emoji: '<:pog:111111111111111111>' },
    ]);
  });

  it('no permite a un usuario normal controlar la voz', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    const { agent } = build(
      sent,
      '{"thought":"hablo","actions":[{"tool":"voice_speak","args":{"text":"Hola por voz"}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    env.settings.update({ agent: { allowVoice: true } });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(result.sent).toBe(false);
    expect(voice.spoken).toHaveLength(0);
  });

  it('habla por voz y entra al canal del usuario si no está conectado', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    const { agent } = build(
      sent,
      '{"thought":"hablo","actions":[{"tool":"voice_speak","args":{"text":"Hola por voz","style":"warm"}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    env.settings.update({ agent: { allowVoice: true }, access: { ownerUsers: ['user-1'] } });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.executed).toBe(1);
    expect(voice.calls).toContain('join:voice-1:true');
    expect(voice.spoken).toEqual(['Hola por voz']);
  });

  it('entra a un canal de voz concreto y permite desactivar la escucha', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    const { agent } = build(
      sent,
      '{"thought":"entro","actions":[{"tool":"voice_join","args":{"channelId":"voice-1","listen":false}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    env.settings.update({ agent: { allowVoice: true }, access: { ownerUsers: ['user-1'] } });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(voice.calls).toContain('join:voice-1:false');
  });

  it('activa y desactiva la escucha por voz con una herramienta', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    voice.setConnected(true);
    const { agent } = build(
      sent,
      '{"thought":"dejo de escuchar","actions":[{"tool":"voice_listen","args":{"enabled":false}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    env.settings.update({ agent: { allowVoice: true }, access: { ownerUsers: ['user-1'] } });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(voice.calls).toContain('listen:false');
  });

  it('reproduce música local en el canal de voz', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    voice.setConnected(true);
    const { agent } = build(
      sent,
      '{"thought":"reproduzco","actions":[{"tool":"voice_play","args":{"query":"fondo"}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    env.settings.update({
      agent: { allowVoice: true },
      access: { ownerUsers: ['user-1'] },
      humanity: { voice: { music: true } },
    });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(voice.played).toEqual(['fondo']);
  });

  it('reproduce un sonido del soundboard', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    voice.setConnected(true);
    const { agent } = build(
      sent,
      '{"thought":"suena","actions":[{"tool":"voice_soundboard","args":{"name":"aplauso"}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    env.settings.update({
      agent: { allowVoice: true },
      access: { ownerUsers: ['user-1'] },
      humanity: { voice: { soundboard: true } },
    });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(voice.soundboard).toEqual(['aplauso']);
  });

  it('permite voice_join desde un MD indicando guildId y channelId', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    const { agent } = build(
      sent,
      '{"thought":"entro al VC","actions":[{"tool":"voice_join","args":{"guildId":"guild-1","channelId":"voice-1"}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    env.settings.update({ agent: { allowVoice: true }, access: { ownerUsers: ['user-1'] } });

    const result = await agent.run({
      type: 'after_reply',
      channelId: 'dm-1',
      userId: 'user-1',
    });

    expect(result.executed).toBe(1);
    expect(voice.calls).toContain('join:voice-1:true');
  });

  it('en MD entra al VC donde está la persona sin indicar canal', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    const { agent } = build(
      sent,
      '{"thought":"entro donde está Alex","actions":[{"tool":"voice_join","args":{}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    env.settings.update({ agent: { allowVoice: true }, access: { ownerUsers: ['user-1'] } });

    const result = await agent.run({
      type: 'after_reply',
      channelId: 'dm-1',
      userId: 'user-1',
    });

    expect(result.executed).toBe(1);
    expect(voice.calls).toContain('join:voice-1:true');
  });

  it('sale del canal de voz con voice_leave', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    voice.setConnected(true);
    const { agent } = build(
      sent,
      '{"thought":"salgo","actions":[{"tool":"voice_leave","args":{}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    env.settings.update({ agent: { allowVoice: true }, access: { ownerUsers: ['user-1'] } });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(voice.calls).toContain('leave');
  });

  it('puede entrar a voz por iniciativa propia aunque el usuario no sea admin', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    const { agent } = build(
      sent,
      '{"thought":"entro","actions":[{"tool":"voice_join","args":{}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    env.settings.update({ agent: { allowVoice: true, autonomy: true } });
    await agent.run({
      type: 'scheduled',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      autonomous: true,
    });
    expect(voice.calls).toContain('join:voice-1:true');
  });

  it('expone los canales de voz y el estado de voz al agente', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const voice = fakeVoice();
    const { agent, brain } = build(
      sent,
      '{"thought":"no aporta","actions":[{"tool":"no_action","args":{}}]}',
      undefined,
      { voice: voice as unknown as VoiceManager },
    );
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    const context = JSON.parse(brain.calls[0]?.messages[1]?.content ?? '{}') as {
      availableVoiceChannels?: Array<{ id: string; name: string }>;
      voiceStatus?: { available?: boolean; connected?: boolean };
    };
    expect(context.availableVoiceChannels?.[0]).toMatchObject({
      id: 'voice-1',
      name: 'General',
    });
    expect(context.voiceStatus).toMatchObject({ available: true, connected: false });
  });

  it('expone los catálogos de medios al agente', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, brain } = build(
      sent,
      '{"thought":"no aporta","actions":[{"tool":"no_action","args":{}}]}',
    );
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    const context = JSON.parse(brain.calls[0]?.messages[1]?.content ?? '{}') as {
      availableStickers?: Array<{ id: string; name: string }>;
      availableEmojis?: Array<{ name: string; mention: string }>;
      availableMemeTemplates?: string[];
      limits?: Record<string, unknown>;
    };
    expect(context.availableStickers?.[0]).toMatchObject({
      id: '123456789012345678',
      name: 'feliz',
    });
    expect(context.availableEmojis?.[0]).toMatchObject({
      name: 'pog',
      mention: '<:pog:111111111111111111>',
    });
    expect(context.availableMemeTemplates).toContain('drake');
    expect(context.limits).toMatchObject({
      gifsEnabled: true,
      memesEnabled: true,
      stickersEnabled: true,
      customEmojis: true,
    });
  });

  it('usa herramientas reactivas aunque la autonomía esté desactivada', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"cumplo la petición","actions":[{"tool":"send_media","args":{"kind":"sticker","query":"feliz"}}]}',
    );
    env.settings.update({ agent: { autonomy: false } });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(result.sent).toBe(true);
    expect(sent[0]?.stickers).toEqual(['123456789012345678']);
  });

  it('no programa intenciones sin autonomía', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const scheduled: Array<{ at: number; goal: string }> = [];
    const { agent } = build(
      sent,
      '{"thought":"luego","actions":[{"tool":"schedule_intent","args":{"when":"en 2 horas","goal":"retomar"}}]}',
      (input) => {
        scheduled.push(input);
        return { id: 'job-1', at: input.at };
      },
    );
    env.settings.update({ agent: { autonomy: false } });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(scheduled).toHaveLength(0);
  });

  it('no busca si la búsqueda web está desactivada', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const webSearch: WebSearchPort = {
      async search() {
        throw new Error('no debería llamarse');
      },
    };
    const { agent } = build(
      sent,
      '{"thought":"busco","actions":[{"tool":"web_search","args":{"query":"node"}}]}',
      undefined,
      { webSearch },
    );
    env.settings.update({ search: { enabled: false } });

    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(sent).toHaveLength(0);
  });

  it('ejecuta una tool call nativa aunque el modelo no devuelva JSON', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const brain = new FakeBrain('');
    brain.replies = [
      {
        text: '',
        toolCalls: [
          {
            id: 'call_1',
            name: 'send_message',
            arguments: '{"text":"Te respondo desde una herramienta real."}',
          },
        ],
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        latencyMs: 1,
        model: 'fake',
        streamed: false,
      },
    ];
    const { agent } = build(sent, '', undefined, { brain });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(result.executed).toBe(1);
    expect(result.sent).toBe(true);
    expect(sent[0]?.content).toContain('herramienta real');
    expect(brain.calls[0]?.tools?.some((tool) => tool.function.name === 'send_message')).toBe(true);
  });

  it('usa el resultado de una lectura antes de la acción final', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const brain = new FakeBrain('');
    brain.replies = [
      {
        text: '',
        toolCalls: [
          {
            id: 'call_read',
            name: 'search_memory',
            arguments: '{"query":"Alex"}',
          },
        ],
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        latencyMs: 1,
        model: 'fake',
        streamed: false,
      },
      {
        text: '',
        toolCalls: [
          {
            id: 'call_send',
            name: 'send_message',
            arguments: '{"text":"Me acordé de eso."}',
          },
        ],
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        latencyMs: 1,
        model: 'fake',
        streamed: false,
      },
    ];
    const { agent } = build(sent, '', undefined, { brain });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(brain.calls).toHaveLength(2);
    expect(result.sent).toBe(true);
    const toolMessage = brain.calls[1]?.messages.find(
      (entry) => entry.role === 'tool' && entry.toolCallId === 'call_read',
    );
    expect(toolMessage?.content).toContain('search_memory');
  });

  it('no repite una herramienta que ya usó la respuesta', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const brain = new FakeBrain('{"thought":"no aporta","actions":[{"tool":"no_action","args":{}}]}');
    const { agent } = build(sent, '', undefined, { brain });
    env.settings.update({ agent: { allowMedia: true }, voice: { ttsEnabled: true } });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      actions: ['send_voice_note'],
    });
    const names = brain.calls[0]?.tools?.map((tool) => tool.function.name) ?? [];
    expect(names).not.toContain('send_voice_note');
    expect(names).toContain('send_media');
  });

  it('envía una nota de voz real con send_voice_note', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const tts: AgentTtsPort = {
      async synthesize() {
        return {
          path: '/tmp/fake.ogg',
          durationMs: 1_000,
          voiceMessage: true,
          provider: 'fake',
        };
      },
    };
    const { agent } = build(
      sent,
      '{"thought":"mando el audio","actions":[{"tool":"send_voice_note","args":{"text":"Hola, aquí va el audio"}}]}',
      undefined,
      { tts },
    );
    env.settings.update({ agent: { allowMedia: true }, voice: { ttsEnabled: true } });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    expect(result.sent).toBe(true);
    expect(sent[0]?.files).toHaveLength(1);
    expect(sent[0]?.flags).toBeTruthy();
  });

  it('manda la nota de voz por MD a la persona indicada', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const tts: AgentTtsPort = {
      async synthesize() {
        return {
          path: '/tmp/fake.ogg',
          durationMs: 1_000,
          voiceMessage: true,
          provider: 'fake',
        };
      },
    };
    const { agent, dms, dmPayloads } = build(
      sent,
      '{"thought":"mando el audio","actions":[{"tool":"send_voice_note","args":{"text":"Hola, Héctor","userId":"222"}}]}',
      undefined,
      { tts },
    );
    env.settings.update({ agent: { allowMedia: true }, voice: { ttsEnabled: true } });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      goal: 'mándale un audio a Héctor',
    });
    expect(result.sent).toBe(true);
    expect(sent).toHaveLength(0);
    expect(dms.map((entry) => entry.userId)).toEqual(['222']);
    expect(dmPayloads[0]?.flags).toBeTruthy();
    expect(dmPayloads[0]?.files).toHaveLength(1);
  });

  it('dirige la nota en el canal mencionando a la persona', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const tts: AgentTtsPort = {
      async synthesize() {
        return {
          path: '/tmp/fake.ogg',
          durationMs: 1_000,
          voiceMessage: true,
          provider: 'fake',
        };
      },
    };
    const { agent } = build(
      sent,
      '{"thought":"mando el audio","actions":[{"tool":"send_voice_note","args":{"text":"Hola, Héctor","mentionUserId":"222"}}]}',
      undefined,
      { tts },
    );
    env.settings.update({ agent: { allowMedia: true }, voice: { ttsEnabled: true } });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      goal: 'mándale un audio a Héctor en el canal',
    });
    expect(result.sent).toBe(true);
    expect(sent.some((payload) => payload.content === '<@222>')).toBe(true);
    expect(sent[0]?.content).toBeUndefined();
  });

  it('no publica en el canal un audio pedido para otra persona sin destinatario', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const tts: AgentTtsPort = {
      async synthesize() {
        return {
          path: '/tmp/fake.ogg',
          durationMs: 1_000,
          voiceMessage: true,
          provider: 'fake',
        };
      },
    };
    const { agent, dms } = build(
      sent,
      '{"thought":"mando el audio","actions":[{"tool":"send_voice_note","args":{"text":"Hola, Héctor"}}]}',
      undefined,
      { tts },
    );
    env.settings.update({ agent: { allowMedia: true }, voice: { ttsEnabled: true } });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      goal: 'mándale un audio a Héctor',
    });
    expect(result.sent).toBe(false);
    expect(sent).toHaveLength(0);
    expect(dms).toHaveLength(0);
  });

  it('expone medios, voz y reacciones como herramientas de respuesta', () => {
    const replyTools = AGENT_TOOLS.filter((tool) => tool.reply === true).map((tool) => tool.name);
    expect(replyTools).toEqual(
      expect.arrayContaining(['send_media', 'send_voice_note', 'react']),
    );
  });

  it('expone herramientas de agente para voz sin las de texto', () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(sent, '{"thought":"no aporta","actions":[]}');
    env.settings.update({
      agent: {
        enabled: true,
        autonomy: true,
        allowMedia: true,
        allowVoice: true,
        allowWeb: true,
      },
      search: { enabled: true },
    });
    const names = agent.voiceTools().map((tool) => tool.function.name);
    expect(names).toEqual(
      expect.arrayContaining(['web_search', 'search_memory', 'send_media', 'voice_leave']),
    );
    expect(names).not.toContain('send_message');
    expect(names).not.toContain('send_voice_note');
    expect(names).not.toContain('voice_join');
    expect(names).not.toContain('voice_backchannel');
  });

  it('expone las herramientas humanas al modelo', () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(sent, '{"thought":"no aporta","actions":[]}');
    const names = agent.replyTools().map((tool) => tool.function.name);
    expect(names).toContain('get_human_state');
    expect(names).toContain('set_focus');
    expect(names).toContain('remember_moment');
    expect(names).toContain('recall_moments');
    expect(names).toContain('note_thought');
    expect(names).toContain('set_energy');
    expect(names).toContain('group_snapshot');
    expect(names).toContain('save_reflection');
    expect(names).toContain('repair_moment');
  });

  it('usa las herramientas humanas para foco, memoria emocional y pensamientos', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(sent, '{"thought":"no aporta","actions":[]}');
    const event = {
      type: 'after_reply' as const,
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    };
    const focus = await agent.executeTool(
      'set_focus',
      {
        topic: 'el examen de Alex',
        openQuestions: ['¿cómo le fue?'],
        emotionalTemperature: 'warm',
      },
      event,
    );
    expect(focus.kind).toBe('write');
    const state = await agent.executeTool('get_human_state', {}, event);
    expect(state.kind).toBe('read');
    if (state.kind === 'read') {
      expect((state.value.focus as { topic?: string }).topic).toContain('examen');
    }
    const moment = await agent.executeTool(
      'remember_moment',
      { userId: 'user-1', text: 'Le importaba mucho el examen', kind: 'emotion', salience: 0.9 },
      event,
    );
    expect(moment.kind).toBe('write');
    const recall = await agent.executeTool('recall_moments', { userId: 'user-1' }, event);
    expect(recall.kind).toBe('read');
    if (recall.kind === 'read') {
      expect(JSON.stringify(recall.value)).toContain('examen');
    }
    const thought = await agent.executeTool(
      'note_thought',
      { text: 'Preguntarle cómo le fue', userId: 'user-1', motive: 'se lo prometí' },
      event,
    );
    expect(thought.kind).toBe('write');
    const thoughts = await agent.executeTool('list_thoughts', {}, event);
    expect(thoughts.kind).toBe('read');
    if (thoughts.kind === 'read') {
      expect(JSON.stringify(thoughts.value)).toContain('Preguntarle');
    }
  });

  it('actualiza energía, guarda una reflexión y genera un informe humano', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(sent, '{"thought":"no aporta","actions":[]}');
    env.settings.update({ access: { ownerUsers: ['user-1'] } });
    const event = {
      type: 'after_reply' as const,
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    };
    const energy = await agent.executeTool(
      'set_energy',
      { energy: 0.2, availability: 'resting', note: 'después de una charla intensa' },
      event,
    );
    expect(energy.kind).toBe('write');
    const reflection = await agent.executeTool(
      'save_reflection',
      { summary: 'Hoy hablé de más', insights: ['esperar el turno'] },
      event,
    );
    expect(reflection.kind).toBe('write');
    const report = await agent.executeTool('get_human_report', {}, event);
    expect(report.kind).toBe('read');
    if (report.kind === 'read') {
      expect(JSON.stringify(report.value)).toContain('Hoy hablé de más');
    }
  });

  it('encola dos turnos del agente en el mismo canal en vez de descartarlos', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const brain = new FakeBrain('');
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(brain, 'chat').mockImplementation(async () => {
      await gate;
      return {
        text: '{"thought":"no aporta","actions":[{"tool":"no_action","args":{}}]}',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        latencyMs: 1,
        model: 'fake',
        streamed: false,
      };
    });
    const { agent } = build(sent, '', undefined, { brain });
    const first = agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    const second = agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
    });
    release?.();
    const results = await Promise.all([first, second]);
    expect(results.every((result) => !result.skipped)).toBe(true);
  });
});

describe('retomes y segundos mensajes', () => {
  it('bloquea send_followup si ya escribió dos mensajes tras la respuesta', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(sent, '');
    const now = Date.now();
    recordHistory('channel-1', 'user', 'Hablemos de trenes.', 'human-1', now - 10 * 60_000);
    recordHistory('channel-1', 'assistant', 'Buena idea.', 'bot-1', now - 9 * 60_000);
    recordHistory('channel-1', 'assistant', '¿Te gustan los de juguete?', 'bot-2', now - 8 * 60_000);
    const outcome = await agent.executeTool(
      'send_followup',
      { text: 'Los trenes de juguete siempre me parecieron hipnóticos.' },
      {
        type: 'after_reply',
        guildId: 'guild-1',
        channelId: 'channel-1',
        userId: 'user-1',
        messageId: 'human-1',
      },
    );
    expect(outcome.kind).toBe('write');
    if (outcome.kind === 'write') {
      expect(outcome.sent).toBe(false);
      expect(outcome.ok).toBe(false);
      expect(outcome.error).toContain('ya escribiste 2 mensajes');
    }
    expect(sent).toHaveLength(0);
  });

  it('permite send_followup con un texto nuevo', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(sent, '');
    const now = Date.now();
    recordHistory('channel-1', 'user', 'Hablemos de trenes.', 'human-1', now - 10 * 60_000);
    recordHistory('channel-1', 'assistant', 'Claro, suena bien.', 'bot-1', now - 8 * 60_000);
    const outcome = await agent.executeTool(
      'send_followup',
      { text: 'Los trenes de juguete siempre me parecieron hipnóticos.' },
      {
        type: 'after_reply',
        guildId: 'guild-1',
        channelId: 'channel-1',
        userId: 'user-1',
        messageId: 'human-1',
      },
    );
    expect(outcome.kind).toBe('write');
    if (outcome.kind === 'write') {
      expect(outcome.ok).toBe(true);
      expect(outcome.sent).toBe(true);
    }
    expect(sent).toHaveLength(1);
    expect(String(sent[0]?.content)).toContain('trenes de juguete');
  });

  it('rechaza un falso fallo técnico para justificar el retome', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(sent, '');
    const now = Date.now();
    recordHistory('channel-1', 'user', 'Hablemos de trenes.', 'human-1', now - 10 * 60_000);
    recordHistory('channel-1', 'assistant', 'Claro, suena bien.', 'bot-1', now - 8 * 60_000);
    const outcome = await agent.executeTool(
      'send_followup',
      { text: 'Se me cortó la pregunta y la dejo entera: ¿y los trenes de juguete?' },
      {
        type: 'after_reply',
        guildId: 'guild-1',
        channelId: 'channel-1',
        userId: 'user-1',
        messageId: 'human-1',
      },
    );
    expect(outcome.kind).toBe('write');
    if (outcome.kind === 'write') {
      expect(outcome.ok).toBe(false);
      expect(outcome.error).toContain('No inventes');
    }
    expect(sent).toHaveLength(0);
  });

  it('bloquea el chequeo cuando ya hubo un retome sin respuesta', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(sent, '');
    const now = Date.now();
    recordHistory('channel-1', 'user', 'Hablemos de trenes.', 'human-1', now - 170 * 60_000);
    recordHistory('channel-1', 'assistant', 'Claro, suena bien.', 'bot-1', now - 165 * 60_000);
    recordHistory('channel-1', 'assistant', '¿Seguimos con eso?', 'bot-2', now - 120 * 60_000);
    const event = {
      type: 'scheduled' as const,
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      reason: 'chequeo de conversación',
    };
    const reply = await agent.executeTool(
      'reply_message',
      { messageId: 'human-1', text: '¿Retomamos lo de los trenes?' },
      event,
    );
    const send = await agent.executeTool(
      'send_message',
      { text: 'Los trenes siguen dando vueltas en mi cabeza.' },
      event,
    );
    expect(reply.kind === 'write' ? reply.sent : true).toBe(false);
    expect(send.kind === 'write' ? send.sent : true).toBe(false);
    if (reply.kind === 'write') expect(reply.error).toContain('insististe');
    if (send.kind === 'write') expect(send.error).toContain('insististe');
    expect(sent).toHaveLength(0);
  });

  it('permite el chequeo con espera cumplida pero rechaza repetir la pregunta', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(sent, '');
    const now = Date.now();
    recordHistory('channel-1', 'user', 'Hablemos de trenes.', 'human-1', now - 40 * 60_000);
    recordHistory(
      'channel-1',
      'assistant',
      'Claro. ¿Y tú qué opinas de los trenes de juguete?',
      'bot-1',
      now - 30 * 60_000,
    );
    const event = {
      type: 'scheduled' as const,
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      reason: 'chequeo de conversación',
    };
    const repeated = await agent.executeTool(
      'send_message',
      { text: '¿Y tú qué opinas de los trenes de juguete?' },
      event,
    );
    expect(repeated.kind).toBe('write');
    if (repeated.kind === 'write') {
      expect(repeated.ok).toBe(false);
      // Ya no insiste: si nadie contestó, el mensaje se queda así.
      expect(repeated.error).toContain('nadie contestó');
    }
    expect(sent).toHaveLength(0);
    const fresh = await agent.executeTool(
      'send_message',
      { text: 'Los trenes de juguete me hicieron pensar en el museo del juguete.' },
      event,
    );
    expect(fresh.kind).toBe('write');
    if (fresh.kind === 'write') {
      // Nadie contestó: tampoco manda un mensaje nuevo.
      expect(fresh.ok).toBe(false);
      expect(fresh.sent).toBe(false);
    }
    expect(sent).toHaveLength(0);
  });

  it('no aplica la decisión cuando el turno escribe en otro canal', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"otro canal","actions":[{"tool":"send_message","args":{"channelId":"100000000000000001","text":"Esto va para el otro canal."}}]}',
    );
    const now = Date.now();
    recordHistory('channel-1', 'user', 'Hablemos de trenes.', 'human-2', now - 170 * 60_000);
    recordHistory('channel-1', 'assistant', 'Claro, suena bien.', 'bot-2a', now - 165 * 60_000);
    recordHistory('channel-1', 'assistant', '¿Seguimos con eso?', 'bot-2b', now - 120 * 60_000);
    const result = await agent.run({
      type: 'scheduled',
      guildId: 'guild-1',
      channelId: 'channel-2',
      autonomous: true,
      reason: 'pulso de iniciativa',
    });
    expect(result.sent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(String(sent[0]?.content)).toContain('otro canal');
  });

  it('deja pasar una petición directa de una persona', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"cumplo el pedido","actions":[{"tool":"send_message","args":{"text":"Aquí va el resumen."}}]}',
    );
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'human-1',
      goal: 'mándame un mensaje con el resumen',
    });
    expect(result.sent).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('expone el bloque followUp y limita continuation con la decisión', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const brain = new FakeBrain('{"thought":"callo","actions":[{"tool":"no_action","args":{}}]}');
    const { agent } = build(sent, '', undefined, { brain });
    const now = Date.now();
    recordHistory('channel-1', 'user', 'Hablemos de trenes.', 'human-1', now - 10 * 60_000);
    recordHistory('channel-1', 'assistant', 'Buena idea.', 'bot-1', now - 9 * 60_000);
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'human-1',
    });
    const context = JSON.parse(String(brain.calls[0]?.messages[1]?.content)) as {
      followUp?: { allowed?: boolean; mode?: string; notes?: string[]; maxAttempts?: number };
      continuation?: { allowed?: boolean };
    };
    expect(context.followUp?.allowed).toBe(true);
    expect(context.followUp?.mode).toBe('new_thought');
    expect(context.followUp?.maxAttempts).toBe(1);
    expect(Array.isArray(context.followUp?.notes)).toBe(true);
    expect(context.continuation?.allowed).toBe(true);
  });

  it('marca continuation.allowed como false cuando la decisión no permite', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const brain = new FakeBrain('{"thought":"callo","actions":[{"tool":"no_action","args":{}}]}');
    const { agent } = build(sent, '', undefined, { brain });
    const now = Date.now();
    recordHistory('channel-1', 'user', 'Hablemos de trenes.', 'human-1', now - 10 * 60_000);
    recordHistory('channel-1', 'assistant', 'Buena idea.', 'bot-1', now - 9 * 60_000);
    recordHistory('channel-1', 'assistant', '¿Te gustan los de juguete?', 'bot-2', now - 8 * 60_000);
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'human-1',
    });
    const context = JSON.parse(String(brain.calls[0]?.messages[1]?.content)) as {
      followUp?: { allowed?: boolean; reason?: string; notes?: string[] };
      continuation?: { allowed?: boolean };
    };
    expect(context.followUp?.allowed).toBe(false);
    expect(context.followUp?.reason).toBe('already_said_enough');
    expect(context.followUp?.notes?.length).toBeGreaterThan(0);
    expect(context.continuation?.allowed).toBe(false);
  });

  it('decide el chequeo de conversación con una función pura', async () => {
    const sent: Array<Record<string, unknown>> = [];
    build(sent, '');
    const now = Date.now();
    recordHistory('channel-1', 'user', 'Hablemos de trenes.', 'human-1', now - 40 * 60_000);
    recordHistory('channel-1', 'assistant', 'Claro, suena bien.', 'bot-1', now - 30 * 60_000);
    const history = env.memory.recentMessages('channel-1', 40);
    const allowed = shouldRunConversationCheck(history, { now, isDM: false });
    // El bot habló y nadie contestó: se deja así, no se insiste.
    expect(allowed.allowed).toBe(false);
    expect(allowed.reason).toBe('left_unanswered');
    const closed = shouldRunConversationCheck(history, { now, isDM: false, closed: true });
    expect(closed.allowed).toBe(false);
  });
});

describe('dibujos restringidos al MD del owner', () => {
  it('niega dibujar en un servidor aunque sea el owner', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"dibujo","actions":[{"tool":"draw_image","args":{"prompt":"un gato"}}]}',
    );
    env.settings.update({
      access: { ownerUsers: ['user-1'] },
      humanity: { actions: { imageGeneration: true } },
    });
    const result = await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('niega dibujar a quien no es el owner', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"dibujo","actions":[{"tool":"draw_image","args":{"prompt":"un gato"}}]}',
    );
    env.settings.update({
      access: { ownerUsers: ['owner-1'] },
      humanity: { actions: { imageGeneration: true } },
    });
    const result = await agent.run({
      type: 'after_reply',
      channelId: 'dm-channel-1',
      userId: 'intruso',
      messageId: 'message-1',
    });
    expect(result.sent).toBe(false);
    expect(sent).toHaveLength(0);
  });
});

describe('texto saliente sin directivas internas', () => {
  it('send_message limpia [[...]] antes de publicar', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"hablo","actions":[{"tool":"send_message","args":{"text":"[[reply_to_current]] Hola mundo"}}]}',
    );
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(sent[0]?.content).toBe('Hola mundo');
  });

  it('send_followup limpia [[...]] antes de publicar', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"sigo","actions":[{"tool":"send_followup","args":{"text":"[[reply_to_current]] Se me ocurrió algo."}}]}',
    );
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(sent[0]?.content).toBe('Se me ocurrió algo.');
  });

  it('reply_message limpia [[...]] antes de citar', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent, replies } = build(
      sent,
      '{"thought":"cito","actions":[{"tool":"reply_message","args":{"messageId":"otro-msg","text":"[[reply_to_current]] Eso mismo"}}]}',
    );
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(replies[0]?.content).toBe('Eso mismo');
  });

  it('send_consecutive limpia [[...]] y respeta el pedido de varios', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"parto","actions":[{"tool":"send_consecutive","args":{"texts":["[[reply_to_current]] Uno","[[reply_to_current]] Dos"]}}]}',
    );
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
      goal: 'mándame dos mensajes',
    });
    expect(sent.map((payload) => payload.content)).toEqual(['Uno', 'Dos']);
  });

  it('send_consecutive en after_reply sin pedido explícito manda solo uno', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { agent } = build(
      sent,
      '{"thought":"parto","actions":[{"tool":"send_consecutive","args":{"texts":["Uno","Dos","Tres"]}}]}',
    );
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(sent.map((payload) => payload.content)).toEqual(['Uno']);
  });

  it('send_voice_note limpia [[...]] antes del TTS', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const spoken: string[] = [];
    const tts: AgentTtsPort = {
      async synthesize(text: string) {
        spoken.push(text);
        return {
          path: '/tmp/fake.ogg',
          durationMs: 1_000,
          voiceMessage: true,
          provider: 'fake',
        };
      },
    };
    const { agent } = build(
      sent,
      '{"thought":"audio","actions":[{"tool":"send_voice_note","args":{"text":"[[reply_to_current]] Hola, aquí va el audio"}}]}',
      undefined,
      { tts },
    );
    env.settings.update({ agent: { allowMedia: true }, voice: { ttsEnabled: true } });
    await agent.run({
      type: 'after_reply',
      guildId: 'guild-1',
      channelId: 'channel-1',
      userId: 'user-1',
      messageId: 'message-1',
    });
    expect(spoken[0]).toBe('Hola, aquí va el audio');
  });
});
