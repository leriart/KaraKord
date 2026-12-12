import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChannelType, type Client } from 'discord.js';
import { OpenClawBrain } from '../src/brain/openclaw.js';
import { handleMessageCreate, type HandlerDeps } from '../src/handlers/messageCreate.js';
import { ResponseService } from '../src/actions/responder.js';
import { logger } from '../src/logger.js';
import { CostService } from '../src/observability/cost.js';
import { Metrics } from '../src/observability/metrics.js';
import { extractFacts } from '../src/memory/facts.js';
import { createFakeMessage } from './helpers/fakeDiscord.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import {
  respondJson,
  respondSse,
  startFakeGateway,
  type FakeGateway,
  type GatewayCall,
} from './helpers/fakeGateway.js';

let env: TestEnv;
let gateway: FakeGateway | undefined;
afterEach(async () => {
  env?.cleanup();
  await gateway?.close();
  gateway = undefined;
});

interface Scenario {
  decision?: Record<string, unknown> | ((call: GatewayCall) => Record<string, unknown>);
  judgeFails?: boolean;
}

const DEFAULT_DECISION = {
  action: 'reply',
  reason: 'se dirigen al bot',
  score: 0.9,
  mentionAuthor: false,
  useVoice: false,
  emoji: null,
  stickerId: null,
  gifSearch: null,
  meme: null,
};

async function buildDeps(
  textChunks: string[],
  overrides: Record<string, string> = {},
  scenario: Scenario = {},
): Promise<{
  deps: HandlerDeps;
  gateway: FakeGateway;
  brain: OpenClawBrain;
  metrics: Metrics;
}> {
  env = createTestEnv(overrides);
  gateway = await startFakeGateway((call, response) => {
    const sessionKey = String(call.headers['x-openclaw-session-key'] ?? '');
    if (sessionKey.includes('participation:judge')) {
      if (scenario.judgeFails) {
        respondJson(response, 500, { error: 'evaluador caído' });
        return;
      }
      const decision =
        typeof scenario.decision === 'function'
          ? scenario.decision(call)
          : (scenario.decision ?? DEFAULT_DECISION);
      respondJson(response, 200, {
        model: 'openclaw/karakord',
        choices: [{ message: { role: 'assistant', content: JSON.stringify(decision) } }],
        usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
      });
      return;
    }
    respondSse(response, textChunks, { usage: true });
  });
  const brain = new OpenClawBrain({
    baseUrl: gateway.url,
    token: 'test-token',
    agentId: 'karakord',
    maxRetries: 0,
    timeoutMs: 2_000,
  });
  const metrics = new Metrics();
  const cost = new CostService(env.memory, env.settings, metrics);
  const responder = new ResponseService({
    brain,
    memory: env.memory,
    settings: env.settings,
    cost,
    metrics,
    logger,
    sessionPrefix: 'karakord',
  });
  const deps: HandlerDeps = {
    client: createFakeMessage().client as unknown as Client,
    brain,
    memory: env.memory,
    social: env.social,
    settings: env.settings,
    cost,
    metrics,
    responder,
    logger,
    config: env.config,
  };
  return { deps, gateway, brain, metrics };
}

function isJudge(call: GatewayCall): boolean {
  return String(call.headers['x-openclaw-session-key'] ?? '').includes('participation:judge');
}

function replyCalls(fakeGateway: FakeGateway): GatewayCall[] {
  return fakeGateway.calls.filter((call) => !isJudge(call));
}

describe('handleMessageCreate (integracion con gateway falso)', () => {
  it('puentea un MD a la voz aunque la respuesta de texto sea silenciosa', async () => {
    const { deps } = await buildDeps(['No respondo.'], {}, {
      decision: { action: 'silent', reason: 'test', score: 0.1 },
    });
    const observeDirectMessage = vi.fn().mockResolvedValue(1);
    const expectDirectMessage = vi.fn();
    deps.voice = { observeDirectMessage, expectDirectMessage } as never;
    const fake = createFakeMessage({ id: 'm-dm-bridge', content: 'te mando el archivo', isDM: true });
    await handleMessageCreate(fake.message, deps);
    expect(observeDirectMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'm-dm-bridge',
        userId: 'user-1',
        content: 'te mando el archivo',
      }),
    );
  });

  it('marca la expectativa de un privado anunciado en un canal de texto', async () => {
    const { deps } = await buildDeps(['No respondo.'], {}, {
      decision: { action: 'silent', reason: 'test', score: 0.1 },
    });
    const observeDirectMessage = vi.fn().mockResolvedValue(0);
    const expectDirectMessage = vi.fn();
    deps.voice = { observeDirectMessage, expectDirectMessage } as never;
    const fake = createFakeMessage({ id: 'm-text-expect', content: 'Dale, te lo mando por privado' });
    await handleMessageCreate(fake.message, deps);
    expect(expectDirectMessage).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', text: 'Dale, te lo mando por privado' }),
    );
  });

  it('ignora un mensaje compuesto solo por la mención a otra persona', async () => {
    const { deps, gateway } = await buildDeps(['No debería responder.']);
    const fake = createFakeMessage({
      id: 'm-other-mention',
      content: '<@222>',
      mentionedUsers: [{ id: '222', name: 'Astro' }],
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
    expect(gateway.calls).toHaveLength(0);
  });

  it('manda el chat de un canal de voz al manejador de la llamada, sin responder texto', async () => {
    const { deps, gateway } = await buildDeps(['No debería responder.']);
    const handleTextMessage = vi.fn().mockResolvedValue(true);
    deps.voice = { handleTextMessage } as never;
    const respond = vi.spyOn(deps.responder, 'respond');
    const fake = createFakeMessage({ id: 'm-voice-chat', content: 'hola desde el VC' });
    (fake.message.channel as { type: ChannelType }).type = ChannelType.GuildVoice;

    await handleMessageCreate(fake.message, deps);

    expect(handleTextMessage).toHaveBeenCalledTimes(1);
    expect(handleTextMessage).toHaveBeenCalledWith(fake.message);
    expect(respond).not.toHaveBeenCalled();
    expect(gateway.calls).toHaveLength(0);
    expect(fake.sent).toHaveLength(0);
  });

  it('un canal de texto no pasa por el manejador del chat de voz', async () => {
    const { deps } = await buildDeps(['Hola.']);
    const handleTextMessage = vi.fn().mockResolvedValue(true);
    deps.voice = {
      handleTextMessage,
      expectDirectMessage: vi.fn(),
      status: vi.fn(() => null),
    } as never;
    const fake = createFakeMessage({ id: 'm-text-normal', content: 'hola KaraKord' });

    await handleMessageCreate(fake.message, deps);

    expect(handleTextMessage).not.toHaveBeenCalled();
  });

  it('responde a una mencion, guarda memoria y no duplica el evento', async () => {
    const { deps, gateway } = await buildDeps(['Hola, ', 'Alex.']);
    const fake = createFakeMessage({
      id: 'm-mention',
      content: 'hola KaraKord, como me llamo?',
      mentioned: true,
    });
    env.memory.ensureUser('user-1', 'Alex');
    await env.memory.saveFacts(
      'user-1',
      extractFacts('me llamo Alex'),
      { scope: 'guild', channelId: 'channel-1', subjectName: 'Alex' },
    );
    for (let i = 0; i < 10; i += 1) {
      env.memory.recordMessage({
        id: `history-${i}`,
        channelId: 'channel-1',
        guildId: 'guild-1',
        userId: 'user-1',
        authorName: 'Alex',
        role: 'user',
        content: `mensaje ${i}`,
        createdAt: Date.now() - (10 - i) * 1_000,
      });
    }

    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.content).toBe('Hola, Alex.');
    expect(replyCalls(gateway)).toHaveLength(1);
    expect(String(replyCalls(gateway)[0]?.headers['x-openclaw-session-key'])).toContain('channel-1');
    const body = replyCalls(gateway)[0]?.body as { messages: Array<{ role: string; content: string }> };
    expect(body.messages[0]?.content).toContain('Alex se llama Alex');
    expect(env.memory.getChannel('channel-1')?.replies).toBe(1);
    expect(env.memory.recentMessages('channel-1').some((message) => message.role === 'assistant')).toBe(true);

    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(replyCalls(gateway)).toHaveLength(1);
  });

  it('la IA puede decidir silencio y no se llama a la generación de respuesta', async () => {
    const { deps, gateway } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'no la llaman', score: 0.1 },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const fake = createFakeMessage({ id: 'm-silent', content: 'hola que tal' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
    expect(gateway.calls).toHaveLength(1);
    expect(replyCalls(gateway)).toHaveLength(0);
    expect(env.memory.recentMessages('channel-1')).toHaveLength(1);
  });

  it('responde cuando escriben su nombre sin @', async () => {
    const { deps, gateway } = await buildDeps(['Aquí estoy.']);
    const fake = createFakeMessage({ id: 'm-name', content: 'KaraKord, todo bien?' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.content).toBe('Aquí estoy.');
    expect(replyCalls(gateway)).toHaveLength(1);
  });

  it('responde a una continuación directa aunque el juez diga silent', async () => {
    const { deps, gateway } = await buildDeps(['Sigo aquí.'], {}, {
      decision: { ...DEFAULT_DECISION, action: 'silent' },
    });
    const now = Date.now();
    env.memory.recordMessage({
      id: 'hist-user',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: 'user-1',
      authorName: 'alex',
      role: 'user',
      content: '¿qué querías contarme?',
      createdAt: now - 120_000,
    });
    env.memory.recordMessage({
      id: 'hist-bot',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: '999999999999999999',
      authorName: 'KaraKord',
      role: 'assistant',
      content: 'Cuéntame.',
      createdAt: now - 60_000,
    });
    const fake = createFakeMessage({
      id: 'm-continuation',
      content: 'Pues eres la continuación de Kara, cuentas con todos sus recuerdos',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(gateway.calls.length).toBe(2);
  });

  it('responde siempre en DM', async () => {
    const { deps, gateway } = await buildDeps(['Hola por DM.']);
    const fake = createFakeMessage({ id: 'm-dm', content: 'hola', isDM: true });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(replyCalls(gateway)).toHaveLength(1);
  });

  it('deja que la IA reaccione sin llamar a la generación de respuesta', async () => {
    const { deps, gateway } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'react', reason: 'me hizo gracia', score: 0.8, emoji: '😂' },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const fake = createFakeMessage({ id: 'm-react', content: 'jajaja que bueno' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.reactions).toEqual(['😂']);
    expect(fake.sent).toHaveLength(0);
    expect(replyCalls(gateway)).toHaveLength(0);
    expect(env.memory.getChannel('channel-1')?.lastReactAt).toBeTruthy();
  });

  it('permite una respuesta contextual sin mención si la IA la elige', async () => {
    const { deps, gateway } = await buildDeps(['Claro, sigue contando.']);
    env.memory.setChannelPolicy('channel-1', 'social');
    const fake = createFakeMessage({ id: 'm-context', content: '¿y entonces?' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(replyCalls(gateway)).toHaveLength(1);
  });

  it('razona sin mención también en un canal on-topic', async () => {
    const { deps, gateway } = await buildDeps(['Puede ser útil.'], {}, {
      decision: { ...DEFAULT_DECISION, score: 0.9 },
    });
    env.memory.setChannelPolicy('channel-1', 'on-topic');
    const fake = createFakeMessage({
      id: 'm-on-topic',
      content: '¿alguien tiene experiencia con SQLite en producción?',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(replyCalls(gateway)).toHaveLength(1);
  });

  it('no ignora a otro participante cuando el juez duda', async () => {
    const { deps } = await buildDeps(['Buen punto.'], {}, {
      decision: { action: 'silent', reason: 'duda', score: 0.3 },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const now = Date.now();
    const seed = [
      ['u-alex', 'Alex', 'user', 'hola'],
      ['u-sam', 'Sam', 'user', 'qué se juega'],
      ['b-1', 'KaraKord', 'assistant', 'podemos jugar algo'],
      ['u-alex', 'Alex', 'user', 'eso sí'],
      ['u-sam', 'Sam', 'user', 'tocó ponerle el rol'],
      ['b-2', 'KaraKord', 'assistant', 'buena idea'],
      ['u-alex', 'Alex', 'user', 'jajaja'],
      ['b-3', 'KaraKord', 'assistant', 'sigo aquí'],
    ] as const;
    seed.forEach(([id, name, role, content], index) => {
      env.memory.recordMessage({
        id,
        channelId: 'channel-1',
        guildId: 'guild-1',
        userId: id.startsWith('b-') ? '999999999999999999' : id,
        authorName: name,
        role,
        content,
        createdAt: now - (seed.length - index) * 20_000,
      });
    });
    const fake = createFakeMessage({
      id: 'm-other-participant',
      authorId: 'u-sam',
      authorName: 'Sam',
      content: 'Y otra vez solo responde al creador, sospechoso.',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
  });

  it('no fuerza responder a una respuesta de Discord dirigida a otra persona', async () => {
    const { deps } = await buildDeps(['No debería contestar.'], {}, {
      decision: { action: 'silent', reason: 'la charla es entre ellos', score: 0.2 },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const now = Date.now();
    const seed = [
      ['h-ana-1', 'Ana', 'user', 'u-ana', now - 140_000],
      ['b-1', 'KaraKord', 'assistant', '999999999999999999', now - 120_000],
      ['h-beto-1', 'Beto', 'user', 'u-beto', now - 100_000],
      ['b-2', 'KaraKord', 'assistant', '999999999999999999', now - 80_000],
      ['h-ana-2', 'Ana', 'user', 'u-ana', now - 60_000],
      ['b-3', 'KaraKord', 'assistant', '999999999999999999', now - 40_000],
    ] as const;
    for (const [id, name, role, userId, createdAt] of seed) {
      env.memory.recordMessage({
        id,
        channelId: 'channel-1',
        guildId: 'guild-1',
        userId,
        authorName: name,
        role,
        content: `mensaje ${id}`,
        createdAt,
      });
    }
    const fake = createFakeMessage({
      id: 'm-reply-to-ana',
      authorId: 'u-beto',
      authorName: 'Beto',
      content: 'Sí, Ana, a mí también me pasó lo mismo.',
      reference: { messageId: 'h-ana-1' },
      referenceAuthorId: 'u-ana',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
  });

  it('tampoco responde si el juez quiere hacerlo con score medio a otra persona', async () => {
    const { deps } = await buildDeps(['No debería contestar.'], {}, {
      decision: { action: 'reply', reason: 'aporto', score: 0.7 },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const now = Date.now();
    const seed = [
      ['h-ana-1', 'Ana', 'user', 'u-ana', now - 140_000],
      ['b-1', 'KaraKord', 'assistant', '999999999999999999', now - 120_000],
      ['h-beto-1', 'Beto', 'user', 'u-beto', now - 100_000],
      ['b-2', 'KaraKord', 'assistant', '999999999999999999', now - 80_000],
      ['h-ana-2', 'Ana', 'user', 'u-ana', now - 60_000],
      ['b-3', 'KaraKord', 'assistant', '999999999999999999', now - 40_000],
    ] as const;
    for (const [id, name, role, userId, createdAt] of seed) {
      env.memory.recordMessage({
        id,
        channelId: 'channel-1',
        guildId: 'guild-1',
        userId,
        authorName: name,
        role,
        content: `mensaje ${id}`,
        createdAt,
      });
    }
    const fake = createFakeMessage({
      id: 'm-reply-to-ana-2',
      authorId: 'u-beto',
      authorName: 'Beto',
      content: 'Sí, Ana, a mí también me pasó lo mismo.',
      reference: { messageId: 'h-ana-1' },
      referenceAuthorId: 'u-ana',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
  });

  it('no fuerza una respuesta a un saludo dirigido a otra persona', async () => {
    const { deps, gateway } = await buildDeps(['No debería contestar.'], {}, {
      decision: { action: 'silent', reason: 'saludo a otra persona', score: 0.2 },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const now = Date.now();
    const seed = [
      ['u-alex', 'Alex', 'user', 'buenas'],
      ['b-1', 'KaraKord', 'assistant', 'buenas, ¿todo bien?'],
      ['u-alex', 'Alex', 'user', 'aquí andamos'],
      ['b-2', 'KaraKord', 'assistant', 'me alegra'],
    ] as const;
    seed.forEach(([id, name, role, content], index) => {
      env.memory.recordMessage({
        id,
        channelId: 'channel-1',
        guildId: 'guild-1',
        userId: id.startsWith('b-') ? '999999999999999999' : id,
        authorName: name,
        role,
        content,
        createdAt: now - (seed.length - index) * 20_000,
      });
    });
    const fake = createFakeMessage({
      id: 'm-greeting-other',
      authorId: 'u-alex',
      authorName: 'Alex',
      content: 'hola Ranch!',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
    expect(replyCalls(gateway)).toHaveLength(0);
  });

  it('responde a una mencion aunque el juez falle', async () => {
    const { deps } = await buildDeps(['Hola.'], {}, {
      decision: { action: 'silent', reason: 'falló el evaluador contextual; se mantiene silencio', score: 0 },
    });
    const fake = createFakeMessage({ mentioned: true, content: 'KaraKord, ¿estás ahí?' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
  });

  it('responde a una mencion aunque se haya superado el limite por hora', async () => {
    const { deps } = await buildDeps(['Aqui estoy.'], {}, {
      decision: { action: 'reply', reason: 'mencion', score: 0.9 },
    });
    env.settings.update({ participation: { maxRepliesPerHour: 1 } });
    const now = Date.now();
    for (let index = 0; index < 3; index += 1) {
      env.memory.recordMessage({
        id: `seed-rate-${index}`,
        channelId: 'channel-1',
        guildId: 'guild-1',
        userId: '999999999999999999',
        authorName: 'KaraKord',
        role: 'assistant',
        content: 'respuesta previa',
        createdAt: now - 60_000 + index,
      });
    }
    const fake = createFakeMessage({ mentioned: true, content: 'KaraKord, sigues ahi?' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
  });

  it('responde a un emoji propio si la misma persona sigue la charla', async () => {
    const { deps } = await buildDeps(['Hola.'], {}, {
      decision: { action: 'reply', reason: 'quiere contestar', score: 0.9 },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const now = Date.now();
    const seed = [
      ['u-alex', 'Alex', 'user', 'hola', now - 120_000],
      ['u-sam', 'Sam', 'user', 'hola', now - 110_000],
      ['b-1', 'KaraKord', 'assistant', 'buenas', now - 60_000],
    ] as const;
    for (const [id, name, role, content, createdAt] of seed) {
      env.memory.recordMessage({
        id,
        channelId: 'channel-1',
        guildId: 'guild-1',
        userId: id.startsWith('b-') ? '999999999999999999' : id,
        authorName: name,
        role,
        content,
        createdAt,
      });
    }
    const fake = createFakeMessage({
      id: 'm-only-emoji',
      authorId: 'u-sam',
      authorName: 'Sam',
      content: '<:amogus_37:123456789012345679>',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
  });

  it('no responde a un saludo dirigido a otra persona', async () => {
    const { deps } = await buildDeps(['Buenas.'], {}, {
      decision: { action: 'reply', reason: 'saluda', score: 0.9 },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const now = Date.now();
    env.memory.recordMessage({
      id: 'u-flash',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: 'u-flash',
      authorName: 'Flash',
      role: 'user',
      content: 'SUP?',
      createdAt: now - 60_000,
    });
    const fake = createFakeMessage({
      id: 'm-buenas-bro',
      authorId: 'u-sam',
      authorName: 'Sam',
      content: 'Buenas bro',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
  });

  it('no responde a un emoji suelto de quien no estaba hablando con ella', async () => {
    const { deps } = await buildDeps(['Hola.'], {}, {
      decision: { action: 'reply', reason: 'quiere contestar', score: 0.9 },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const now = Date.now();
    env.memory.recordMessage({
      id: 'b-1',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: '999999999999999999',
      authorName: 'KaraKord',
      role: 'assistant',
      content: 'buenas',
      createdAt: now - 60_000,
    });
    const fake = createFakeMessage({
      id: 'm-lone-emoji',
      authorId: 'u-random',
      authorName: 'Random',
      content: '😂',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
  });

  it('no bloquea un seguimiento por el chime de otra conversacion', async () => {
    const { deps } = await buildDeps(['Aqui sigo.'], {}, {
      decision: { action: 'silent', reason: 'duda', score: 0.2 },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const now = Date.now();
    env.memory.recordMessage({
      id: 'seed-sam-chime',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: 'u-sam',
      authorName: 'Sam',
      role: 'user',
      content: 'que onda',
      createdAt: now - 40_000,
    });
    env.memory.recordMessage({
      id: 'seed-bot-chime',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: '999999999999999999',
      authorName: 'KaraKord',
      role: 'assistant',
      content: 'aqui ando',
      createdAt: now - 30_000,
    });
    env.memory.markChime('channel-1', now - 20_000);
    env.memory.markReply('channel-1', now - 20_000);
    const fake = createFakeMessage({
      id: 'm-chime-followup',
      authorId: 'u-sam',
      authorName: 'Sam',
      content: 'Pues aqui solo viendo que estes encendida xdd',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
  });

  it('respeta el cooldown aunque el autor continue la conversacion', async () => {
    const { deps } = await buildDeps(['Hola otra vez.'], {}, {
      decision: { action: 'reply', reason: 'insiste', score: 0.9 },
    });
    env.memory.setChannelPolicy('channel-1', 'social');
    const now = Date.now();
    env.memory.recordMessage({
      id: 'seed-zack-before',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: 'u-sam',
      authorName: 'Sam',
      role: 'user',
      content: 'sospechoso',
      createdAt: now - 50_000,
    });
    env.memory.recordMessage({
      id: 'seed-bot-last',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: '999999999999999999',
      authorName: 'KaraKord',
      role: 'assistant',
      content: 'ya te respondi',
      createdAt: now - 30_000,
    });
    env.memory.markReply('channel-1', now - 2_000);
    const fake = createFakeMessage({
      id: 'm-cooldown',
      authorId: 'u-sam',
      authorName: 'Sam',
      content: 'Sospechoso otra vez',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
    env.memory.markReply('channel-1', Date.now() - 20_000);
    const later = createFakeMessage({
      id: 'm-cooldown-later',
      authorId: 'u-sam',
      authorName: 'Sam',
      content: 'Sospechoso otra vez',
    });
    await handleMessageCreate(later.message, deps);
    expect(later.sent).toHaveLength(1);
  });

  it('responde a otro participante aunque el bot haya hablado hace minutos', async () => {
    const { deps } = await buildDeps(['Sospechoso.'], {}, {
      decision: { action: 'silent', reason: 'duda', score: 0.2 },
    });
    env.memory.setChannelPolicy('channel-1', 'on-topic');
    const now = Date.now();
    const seed = [
      ['u-alex', 'Alex', 'user', 'hablamos de eso', now - 7 * 60_000],
      ['u-sam', 'Sam', 'user', 'yo digo que si', now - 390_000],
      ['b-1', 'KaraKord', 'assistant', 'vamos', now - 6 * 60_000],
      ['u-alex', 'Alex', 'user', 'ok', now - 5 * 60_000],
    ] as const;
    for (const [id, name, role, content, createdAt] of seed) {
      env.memory.recordMessage({
        id,
        channelId: 'channel-1',
        guildId: 'guild-1',
        userId: id.startsWith('b-') ? '999999999999999999' : id,
        authorName: name,
        role,
        content,
        createdAt,
      });
    }
    const fake = createFakeMessage({
      id: 'm-late-participant',
      authorId: 'u-sam',
      authorName: 'Sam',
      content: 'Y otra vez solo responde al creador, sospechoso.',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
  });

  it('responde a alguien nuevo si entra en una conversación activa', async () => {
    const { deps } = await buildDeps(['Hola, Sam.'], {}, {
      decision: { action: 'silent', reason: 'duda', score: 0.2 },
    });
    env.memory.setChannelPolicy('channel-1', 'on-topic');
    const now = Date.now();
    // Conversación activa con dos humanos y el bot sin dominar la cuota. El
    // último humano habló hace más de 3 min, así que dynamics ve el mensaje
    // como abierto al canal y no como dirigido a una persona concreta.
    const seed = [
      ['seed-new-0', 'Alex', 'user', 'u-alex', now - 600_000],
      ['seed-new-1', 'Alex', 'user', 'u-alex', now - 540_000],
      ['seed-new-2', 'KaraKord', 'assistant', '999999999999999999', now - 480_000],
      ['seed-new-3', 'Beto', 'user', 'u-beto', now - 420_000],
      ['seed-new-4', 'Beto', 'user', 'u-beto', now - 360_000],
      ['seed-new-5', 'Beto', 'user', 'u-beto', now - 270_000],
      ['seed-new-6', 'Beto', 'user', 'u-beto', now - 240_000],
      ['seed-new-7', 'KaraKord', 'assistant', '999999999999999999', now - 10_000],
    ] as const;
    for (const [id, name, role, userId, createdAt] of seed) {
      env.memory.recordMessage({
        id,
        channelId: 'channel-1',
        guildId: 'guild-1',
        userId,
        authorName: name,
        role,
        content: role === 'assistant' ? 'te sigo' : `mensaje ${id}`,
        createdAt,
      });
    }
    const fake = createFakeMessage({
      id: 'm-new-participant',
      authorId: 'u-sam',
      authorName: 'Sam',
      content: 'Tocó ponerle al rol Nebulosa o algo así.',
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
  });

  it('marca las intervenciones proactivas para aplicar su cooldown', async () => {
    const { deps } = await buildDeps(['Hola.']);
    env.memory.setChannelPolicy('channel-1', 'social');
    const fake = createFakeMessage({ id: 'm-proactive', content: '¿y entonces?' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(env.memory.getChannel('channel-1')?.lastChimeAt).toBeTruthy();
  });

  it('respeta el cooldown entre intervenciones proactivas', async () => {
    const { deps, gateway } = await buildDeps(['no deberia']);
    env.memory.setChannelPolicy('channel-1', 'social');
    env.memory.markChime('channel-1', Date.now());
    const fake = createFakeMessage({ id: 'm-cooldown', content: 'algo random' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
    expect(gateway.calls).toHaveLength(1);
    expect(replyCalls(gateway)).toHaveLength(0);
  });

  it('no evalúa canales silenciados sin mención', async () => {
    const { deps, gateway } = await buildDeps(['no deberia']);
    env.memory.setChannelPolicy('channel-1', 'off');
    const fake = createFakeMessage({ id: 'm-off', content: 'hola' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
    expect(gateway.calls).toHaveLength(0);
  });

  it('responde a una mencion aunque el evaluador falle', async () => {
    const { deps, gateway } = await buildDeps(['Aqui estoy.'], {}, { judgeFails: true });
    const fake = createFakeMessage({ id: 'm-judge-fail', content: 'hola KaraKord', mentioned: true });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(replyCalls(gateway)).toHaveLength(1);
  });

  it('modera spam evidente cuando esta habilitado', async () => {
    const { deps, gateway } = await buildDeps(['no deberia']);
    env.settings.update({ behavior: { moderationEnabled: true, moderationDeleteSpam: true } });
    const fake = createFakeMessage({
      id: 'm-spam',
      content:
        'https://discord.gg/uno https://discord.gg/dos https://discord.gg/tres gana nitro gratis',
      mentioned: true,
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.deletes).toContain('m-spam');
    expect(gateway.calls).toHaveLength(0);
    expect(env.memory.listAudit(5).some((entry) => entry.action === 'moderation.delete')).toBe(true);
  });

  it('registra el coste en el ledger tras una respuesta', async () => {
    const { deps } = await buildDeps(['Hola.']);
    const fake = createFakeMessage({ id: 'm-cost', content: 'hola KaraKord', mentioned: true });
    await handleMessageCreate(fake.message, deps);
    expect(env.memory.stats().costTodayCents).toBeGreaterThan(0);
    const costs = env.memory.costByChannel();
    expect(costs.some((row) => row.channelId === 'channel-1')).toBe(true);
  });

  it('ignora guilds fuera de la whitelist sin guardar memoria', async () => {
    const { deps, gateway } = await buildDeps(['no deberia'], {
      KARAKORD_GUILD_POLICY: 'whitelist',
      KARAKORD_GUILD_WHITELIST: 'other-guild',
    });
    const fake = createFakeMessage({ id: 'm-guild-blocked', content: 'hola', mentioned: true });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
    expect(gateway.calls).toHaveLength(0);
    expect(env.memory.recentMessages('channel-1')).toHaveLength(0);
  });

  it('solo responde DMs de usuarios en whitelist o admins', async () => {
    const blocked = await buildDeps(['no deberia'], {
      KARAKORD_DM_POLICY: 'whitelist',
      KARAKORD_DM_WHITELIST: 'otro-usuario',
    });
    const fake = createFakeMessage({ id: 'm-dm-blocked', content: 'hola', isDM: true });
    await handleMessageCreate(fake.message, blocked.deps);
    expect(fake.sent).toHaveLength(0);
    expect(blocked.gateway.calls).toHaveLength(0);
    env.cleanup();
    await blocked.gateway.close();

    const allowed = await buildDeps(['Hola DM.'], {
      KARAKORD_DM_POLICY: 'whitelist',
      KARAKORD_DM_WHITELIST: 'user-1',
    });
    const fakeAllowed = createFakeMessage({ id: 'm-dm-allowed', content: 'hola', isDM: true });
    await handleMessageCreate(fakeAllowed.message, allowed.deps);
    expect(fakeAllowed.sent).toHaveLength(1);
    expect(replyCalls(allowed.gateway)).toHaveLength(1);
    await allowed.gateway.close();
    gateway = undefined;
  });

  it('extrae perfil, compromisos y relación sin llamar a la IA para eso', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'prueba', score: 0.1 },
    });
    env.settings.update({ humanity: { relationship: { extraction: true } } });
    const fake = createFakeMessage({
      id: 'm-profile',
      content:
        'Mi cumpleaños es el 12 de marzo. Me gustan los gatos. No me hables de política. Te aviso mañana cómo me fue con el examen.',
    });
    await handleMessageCreate(fake.message, deps);
    const profile = env.social.getProfile('user-1', 'guild-1');
    expect(profile?.birthday).toBe('03-12');
    expect(profile?.interests).toEqual(expect.arrayContaining(['los gatos']));
    expect(profile?.boundaries).toBe('política');
    expect(env.social.listOpenCommitments({ userId: 'user-1', guildId: 'guild-1' })).toHaveLength(1);
    expect(env.social.getRelationship('user-1', 'guild-1')?.interactions).toBeGreaterThan(0);
  });

  it('registra feedback cuando el autor continúa después de una respuesta del bot', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'prueba', score: 0.1 },
    });
    env.memory.recordMessage({
      id: 'bot-prev',
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: '999999999999999999',
      authorName: 'KaraKord',
      role: 'assistant',
      content: 'Cuéntame más.',
      createdAt: Date.now() - 2_000,
    });
    const fake = createFakeMessage({ id: 'm-feedback', content: 'Pues te cuento.' });
    await handleMessageCreate(fake.message, deps);
    const feedback = env.social.feedbackFor('channel-1');
    expect(feedback.some((entry) => entry.outcome === 'replied')).toBe(true);
  });

  it('envía un GIF local encontrado por la biblioteca', async () => {
    const { deps } = await buildDeps(['Ahí va.'], {}, {
      decision: {
        ...DEFAULT_DECISION,
        gifSearch: 'gato',
      },
    });
    env.settings.update({ behavior: { gifsEnabled: true } });
    (deps as unknown as { gifs: unknown }).gifs = {
      find: async () => ({
        path: '/tmp/karakord-test.gif',
        title: 'Gato',
        source: 'local',
      }),
    };
    const fake = createFakeMessage({ id: 'm-gif', content: 'manda un gif de gato' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.options.files).toHaveLength(1);
  });

  it('fuerza el GIF cuando el usuario lo pide aunque el juez dude', async () => {
    const { deps } = await buildDeps(['Aquí tienes.'], {}, {
      decision: { action: 'silent', reason: 'duda', score: 0.1 },
    });
    env.settings.update({ behavior: { gifsEnabled: true } });
    (deps as unknown as { gifs: unknown }).gifs = {
      find: async () => ({
        path: '/tmp/karakord-test.gif',
        title: 'Gato',
        source: 'local',
      }),
    };
    const fake = createFakeMessage({ id: 'm-gif-force', content: 'manda un gif de gato' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.options.files).toHaveLength(1);
  });

  it('lanza el agente tras responder aunque la autonomía esté apagada', async () => {
    const { deps } = await buildDeps(['Hola.']);
    const runs: Array<Record<string, unknown>> = [];
    (deps as unknown as { agent: unknown }).agent = {
      run: async (event: Record<string, unknown>) => {
        runs.push(event);
        return { planned: 0, executed: 0, sent: false };
      },
    };
    env.settings.update({ agent: { enabled: true, autonomy: false } });
    const fake = createFakeMessage({ id: 'm-agent-off', content: 'hola KaraKord', mentioned: true });
    await handleMessageCreate(fake.message, deps);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.type).toBe('after_reply');
  });

  it('fuerza un meme cuando el usuario lo pide', async () => {
    const { deps } = await buildDeps(['Aquí tienes.'], {}, {
      decision: { action: 'silent', reason: 'duda', score: 0.1 },
    });
    const fake = createFakeMessage({ id: 'm-meme-force', content: 'haz un meme de esto' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    const embeds = fake.sent[0]?.options.embeds as Array<{ image?: { url?: string } }> | undefined;
    expect(embeds?.[0]?.image?.url).toContain('memegen.link');
  });

  it('reenvía un mensaje a otro canal por lenguaje natural', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'accion directa', score: 0.1 },
    });
    env.settings.update({ access: { ownerUsers: ['user-1'] } });
    const fake = createFakeMessage({ id: 'm-forward', content: 'reenvía esto a #general' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.forwarded).toEqual([{ channelId: 'channel-1', messageId: 'm-forward' }]);
    expect(fake.sent[0]?.content).toContain('Reenviado a #general');
  });

  it('crea una invitación por lenguaje natural', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'accion directa', score: 0.1 },
    });
    env.settings.update({
      access: { ownerUsers: ['user-1'] },
      humanity: { actions: { invites: true } },
    });
    const fake = createFakeMessage({ id: 'm-invite', content: 'crea una invitación' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.invites).toHaveLength(1);
    expect(fake.sent[0]?.content).toContain('discord.gg');
  });

  it('fija el mensaje por lenguaje natural', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'accion directa', score: 0.1 },
    });
    env.settings.update({
      access: { ownerUsers: ['user-1'] },
      humanity: { actions: { pins: true } },
    });
    const fake = createFakeMessage({ id: 'm-pin', content: 'fija este mensaje' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.pins).toEqual(['m-pin']);
    expect(fake.sent[0]?.content).toContain('fijé');
  });

  it('crea una encuesta nativa por lenguaje natural', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'accion directa', score: 0.1 },
    });
    env.settings.update({ access: { ownerUsers: ['user-1'] } });
    const fake = createFakeMessage({
      id: 'm-poll-direct',
      content: 'encuesta: ¿qué jugamos? | Minecraft | Terraria',
    });
    await handleMessageCreate(fake.message, deps);
    const poll = fake.sent[0]?.options.poll as
      | { question?: { text?: string }; answers?: Array<{ text?: string }> }
      | undefined;
    expect(poll?.question?.text).toBe('¿qué jugamos?');
    expect(poll?.answers?.map((answer) => answer.text)).toEqual(['Minecraft', 'Terraria']);
  });

  it('un miembro normal no puede reenviar, fijar, invitar ni crear encuestas', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'accion directa', score: 0.1 },
    });
    env.settings.update({
      humanity: { actions: { invites: true, pins: true, polls: true, forwards: true } },
    });
    const fake = createFakeMessage({ id: 'm-forward-viewer', content: 'reenvía esto a #general' });
    await handleMessageCreate(fake.message, deps);
    const invite = createFakeMessage({ id: 'm-invite-viewer', content: 'crea una invitación' });
    await handleMessageCreate(invite.message, deps);
    const pin = createFakeMessage({ id: 'm-pin-viewer', content: 'fija este mensaje' });
    await handleMessageCreate(pin.message, deps);
    const poll = createFakeMessage({
      id: 'm-poll-viewer',
      content: 'encuesta: ¿qué jugamos? | Minecraft | Terraria',
    });
    await handleMessageCreate(poll.message, deps);

    expect(fake.forwarded).toHaveLength(0);
    expect(invite.invites).toHaveLength(0);
    expect(pin.pins).toHaveLength(0);
    expect(poll.sent[0]?.options.poll).toBeUndefined();
    expect(poll.sent[0]?.content).toContain('permisos');
    expect(
      env.memory.listAudit(20).filter((entry) => entry.action === 'action.denied'),
    ).toHaveLength(4);
  });

  it('no ejecuta acciones en un canal apagado aunque quien pida sea owner', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'accion directa', score: 0.1 },
    });
    env.settings.update({ access: { ownerUsers: ['user-1'] } });
    env.memory.setChannelPolicy('channel-1', 'off');
    const fake = createFakeMessage({ id: 'm-forward-off', content: 'reenvía esto a #general' });
    await handleMessageCreate(fake.message, deps);
    expect(fake.forwarded).toHaveLength(0);
    expect(fake.sent).toHaveLength(0);
  });

  it('en pausa global registra el mensaje pero no responde ni llama al juez', async () => {
    const { deps, gateway } = await buildDeps(['No debería responder.']);
    env.settings.update({ behavior: { paused: true } });
    const fake = createFakeMessage({
      id: 'm-paused-mention',
      content: 'hola KaraKord',
      mentioned: true,
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(0);
    expect(fake.reactions).toHaveLength(0);
    expect(gateway.calls).toHaveLength(0);
    expect(env.memory.recentMessages('channel-1').some((entry) => entry.id === 'm-paused-mention')).toBe(
      true,
    );
  });

  it('en pausa global el owner sí recibe respuesta por MD', async () => {
    const { deps, gateway } = await buildDeps(['Aquí estoy.']);
    env.settings.update({
      access: { ownerUsers: ['user-1'] },
      behavior: { paused: true },
    });
    const fake = createFakeMessage({ id: 'm-paused-owner-dm', content: 'hola', isDM: true });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.content).toBe('Aquí estoy.');
    expect(replyCalls(gateway)).toHaveLength(1);
  });

  it('sin pausa sigue respondiendo a una mención como siempre', async () => {
    const { deps, gateway } = await buildDeps(['Hola.']);
    const fake = createFakeMessage({
      id: 'm-no-pause-mention',
      content: 'hola KaraKord',
      mentioned: true,
    });
    await handleMessageCreate(fake.message, deps);
    expect(fake.sent).toHaveLength(1);
    expect(replyCalls(gateway)).toHaveLength(1);
  });

  it('un «olvídalo» coloquial no borra la memoria', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'prueba', score: 0.1 },
    });
    env.memory.ensureUser('user-1', 'Alex', 'Alex');
    await env.memory.saveFacts('user-1', extractFacts('me llamo Alex'), {
      scope: 'guild',
      channelId: 'channel-1',
      subjectName: 'Alex',
    });
    env.social.upsertProfile({ userId: 'user-1', guildId: 'guild-1', memoryConsent: true });

    for (const [id, content] of [
      ['m-dismiss-1', 'jaja olvídalo, no importa'],
      ['m-dismiss-2', 'olvida eso, da igual'],
      ['m-dismiss-3', 'no importa, olvídalo'],
    ] as const) {
      const fake = createFakeMessage({ id, content });
      await handleMessageCreate(fake.message, deps);
    }

    expect(env.memory.listFacts({ userId: 'user-1' })).toHaveLength(1);
    expect(env.social.getProfile('user-1', 'guild-1')?.memoryConsent).toBe(true);
    expect(
      env.memory.listAudit(50).filter((entry) => entry.action === 'privacy.memory_purge'),
    ).toHaveLength(0);
  });

  it('un opt-out no dirigido al bot no borra ni cambia el consentimiento', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'prueba', score: 0.1 },
    });
    await env.memory.saveFacts('user-1', extractFacts('me llamo Alex'), {
      scope: 'guild',
      channelId: 'channel-1',
      subjectName: 'Alex',
    });
    env.social.upsertProfile({ userId: 'user-1', guildId: 'guild-1', memoryConsent: true });

    const fake = createFakeMessage({ id: 'm-undirected-optout', content: 'olvídate de mí' });
    await handleMessageCreate(fake.message, deps);

    expect(env.memory.listFacts({ userId: 'user-1' })).toHaveLength(1);
    expect(env.social.getProfile('user-1', 'guild-1')?.memoryConsent).toBe(true);
  });

  it('el contenido de un embed no dispara la purga de memoria', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'prueba', score: 0.1 },
    });
    await env.memory.saveFacts('user-1', extractFacts('me llamo Alex'), {
      scope: 'guild',
      channelId: 'channel-1',
      subjectName: 'Alex',
    });
    env.social.upsertProfile({ userId: 'user-1', guildId: 'guild-1', memoryConsent: true });
    const fake = createFakeMessage({ id: 'm-embed-forget', content: 'mira este enlace' });
    (fake.message as unknown as { embeds: unknown[] }).embeds = [
      { title: 'olvida lo que sabes de mí', description: 'no guardes nada de mí' },
    ];

    await handleMessageCreate(fake.message, deps);

    expect(env.memory.listFacts({ userId: 'user-1' })).toHaveLength(1);
    expect(env.social.getProfile('user-1', 'guild-1')?.memoryConsent).toBe(true);
    expect(
      env.memory.listAudit(50).filter((entry) => entry.action === 'privacy.memory_purge'),
    ).toHaveLength(0);
  });

  it('no reintenta la respuesta si el primer intento ya ejecutó herramientas', async () => {
    const { deps } = await buildDeps(['no deberia']);
    const calls: unknown[] = [];
    (deps as unknown as { responder: unknown }).responder = {
      respond: async () => {
        calls.push(1);
        return {
          sent: false,
          text: '',
          latencyMs: 1,
          messageIds: [],
          voiceNote: false,
          proposals: 0,
          toolsUsed: ['remember'],
          acted: true,
        };
      },
    };
    const fake = createFakeMessage({ id: 'm-tool-no-retry', content: 'hola KaraKord', mentioned: true });
    await handleMessageCreate(fake.message, deps);
    expect(calls).toHaveLength(1);
  });

  it('no reintenta una respuesta retenida a propósito', async () => {
    const { deps } = await buildDeps(['no deberia']);
    const calls: unknown[] = [];
    (deps as unknown as { responder: unknown }).responder = {
      respond: async () => {
        calls.push(1);
        return {
          sent: false,
          text: '',
          latencyMs: 1,
          messageIds: [],
          voiceNote: false,
          proposals: 0,
          held: true,
        };
      },
    };
    const fake = createFakeMessage({ id: 'm-held-no-retry', content: 'hola KaraKord', mentioned: true });
    await handleMessageCreate(fake.message, deps);
    expect(calls).toHaveLength(1);
  });

  it('el reintento conserva el callback de retención', async () => {
    const { deps } = await buildDeps(['no deberia']);
    const calls: Array<{ beforeSend?: unknown }> = [];
    (deps as unknown as { responder: unknown }).responder = {
      respond: async (_message: unknown, _verdict: unknown, options: { beforeSend?: unknown }) => {
        calls.push({ beforeSend: options.beforeSend });
        return {
          sent: false,
          text: '',
          latencyMs: 1,
          messageIds: [],
          voiceNote: false,
          proposals: 0,
        };
      },
    };
    const fake = createFakeMessage({ id: 'm-retry-options', content: 'hola KaraKord', mentioned: true });
    await handleMessageCreate(fake.message, deps);
    expect(calls).toHaveLength(2);
    expect(typeof calls[0]?.beforeSend).toBe('function');
    expect(typeof calls[1]?.beforeSend).toBe('function');
  });

  it('solo quien está en voz o es moderador puede cambiar la música', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'prueba', score: 0.1 },
    });
    const playMusic = vi.fn(async () => ({ ok: true, title: 'Jazz' }));
    const playSoundboard = vi.fn(async () => true);
    (deps as unknown as { voice: unknown }).voice = {
      isConnected: () => true,
      status: () => ({ guildId: 'guild-1', channelId: 'voice-1' }),
      playMusic,
      playSoundboard,
      expectDirectMessage: () => undefined,
      observeDirectMessage: async () => 0,
    };

    const outsider = createFakeMessage({ id: 'm-music-outsider', content: 'pon música de jazz' });
    await handleMessageCreate(outsider.message, deps);
    expect(playMusic).not.toHaveBeenCalled();
    expect(outsider.sent[0]?.content).toContain('canal de voz');

    env.settings.update({ access: { ownerUsers: ['user-1'] } });
    const admin = createFakeMessage({ id: 'm-music-admin', content: 'pon música de jazz' });
    await handleMessageCreate(admin.message, deps);
    expect(playMusic).toHaveBeenCalledWith('guild-1', 'jazz');
  });

  it('deja pasar al flujo normal «no quiero reenviar esto»', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'prueba', score: 0.1 },
    });
    env.settings.update({
      access: { ownerUsers: ['user-1'] },
      humanity: { actions: { forwards: true, invites: true } },
    });
    const forward = createFakeMessage({
      id: 'm-forward-negative',
      content: 'no quiero reenviar esto a #general',
    });
    await handleMessageCreate(forward.message, deps);
    expect(forward.forwarded).toHaveLength(0);
    expect(forward.sent.map((entry) => entry.content).join(' ')).not.toContain('permisos');

    const invite = createFakeMessage({
      id: 'm-invite-negative',
      content: 'no quiero crear una invitación ahora',
    });
    await handleMessageCreate(invite.message, deps);
    expect(invite.invites).toHaveLength(0);
  });

  it('el bypass adulto del owner conserva la imagen adjunta como referencia', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'prueba', score: 0.1 },
    });
    env.settings.update({ access: { ownerUsers: ['user-1'] } });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const fake = createFakeMessage({
      id: 'm-adult-redo',
      isDM: true,
      authorId: 'user-1',
      content: 'Neisa, puedes rehacer esta imagen, pero con un micro bikini y muy erótica?',
    });
    (fake.message.attachments as unknown as Map<string, unknown>).set('ref-1', {
      name: 'referencia.png',
      contentType: 'image/png',
      size: png.byteLength,
      url: 'https://93.184.216.34/referencia.png',
      proxyURL: 'https://93.184.216.34/referencia-proxy.png',
    });
    deps.fetchImpl = (async () =>
      new Response(png.buffer as ArrayBuffer, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })) as unknown as typeof fetch;
    const forceDraw = vi.fn(() => ({ id: 'job-adulto' }));
    deps.agent = {
      forceDraw,
      lastDrawingId: vi.fn(async () => undefined),
    } as unknown as NonNullable<HandlerDeps['agent']>;

    await handleMessageCreate(fake.message, deps);

    expect(forceDraw).toHaveBeenCalledTimes(1);
    expect(forceDraw).toHaveBeenCalledWith(
      expect.objectContaining({
        nsfw: false,
        references: [
          { mime: 'image/png', base64: Buffer.from(png).toString('base64') },
        ],
      }),
    );

    // Solo la palabra NSFW activa el bloque de anatomía explícita.
    (fake.message as unknown as { content: string }).content =
      'Neisa, rehaz esta imagen con un micro bikini, NSFW';
    await handleMessageCreate(fake.message, deps);
    expect(forceDraw).toHaveBeenCalledTimes(2);
    expect(forceDraw).toHaveBeenLastCalledWith(
      expect.objectContaining({ nsfw: true }),
    );
  });

  it('si había una imagen y no se pudo abrir, lo dice en vez de dibujar otro personaje', async () => {
    const { deps } = await buildDeps(['no deberia'], {}, {
      decision: { action: 'silent', reason: 'prueba', score: 0.1 },
    });
    env.settings.update({ access: { ownerUsers: ['user-1'] } });
    const fake = createFakeMessage({
      id: 'm-adult-rota',
      isDM: true,
      authorId: 'user-1',
      content: 'Neisa, rehaz esta imagen con un micro bikini y muy erótica',
    });
    (fake.message.attachments as unknown as Map<string, unknown>).set('ref-1', {
      name: 'referencia.png',
      contentType: 'image/png',
      size: 100,
      url: 'https://93.184.216.34/referencia-rota.png',
    });
    deps.fetchImpl = (async () =>
      new Response(null, { status: 404 })) as unknown as typeof fetch;
    const forceDraw = vi.fn(() => ({ id: 'job-adulto' }));
    deps.agent = {
      forceDraw,
      lastDrawingId: vi.fn(async () => undefined),
    } as unknown as NonNullable<HandlerDeps['agent']>;

    await handleMessageCreate(fake.message, deps);

    expect(forceDraw).not.toHaveBeenCalled();
    expect(fake.sent.map((entry) => entry.content).join(' ')).toContain(
      'No pude abrir la imagen',
    );
  });
});
