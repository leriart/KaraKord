import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_MIN_PROACTIVE_SCORE,
  decideContextually,
  isAddressedToBot,
  mentionsPersona,
  parseContextualDecision,
  sanitizeContextualDecision,
  type ContextualDecisionInput,
  type ParticipationCapabilities,
} from '../src/filter/participation.js';
import {
  formatParticipationHistory,
  summarizeChannelActivity,
} from '../src/filter/conversation.js';
import type { ConversationDynamics } from '../src/filter/dynamics.js';
import type { MessageRecord } from '../src/memory/store.js';
import { CostService } from '../src/observability/cost.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { FakeBrain } from './helpers/fakeBrain.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

const noCaps: ParticipationCapabilities = {
  mention: false,
  voice: false,
  reactions: false,
  stickers: false,
  gifs: false,
  memes: false,
};

const allCaps: ParticipationCapabilities = {
  mention: true,
  voice: true,
  reactions: true,
  stickers: true,
  gifs: true,
  memes: true,
};

function parsed(text: string) {
  const decision = parseContextualDecision(text);
  if (!decision) throw new Error('decisión no parseada');
  return decision;
}

describe('evaluador contextual', () => {
  it('parsea JSON aunque venga con texto o bloque markdown', () => {
    const decision = parsed(
      'Claro:\n```json\n{"action":"reply","reason":"me llaman","score":0.8,"mentionAuthor":true,"quote":true,"emoji":"🔥"}\n```',
    );
    expect(decision.action).toBe('reply');
    expect(decision.reason).toBe('me llaman');
    expect(decision.score).toBe(0.8);
    expect(decision.mentionAuthor).toBe(true);
    expect(decision.quote).toBe(true);
    expect(decision.emoji).toBe('🔥');
  });

  it('rechaza respuestas que no son JSON', () => {
    expect(parseContextualDecision('no voy a responder')).toBeNull();
    expect(parseContextualDecision('{"action":')).toBeNull();
  });

  it('normaliza score y deduce action desde shouldReply', () => {
    const decision = parsed('{"shouldReply":true,"score":4}');
    expect(decision.action).toBe('reply');
    expect(decision.score).toBe(1);
  });

  it('acepta acciones intuitivas como mention o voice', () => {
    const mention = parsed('{"action":"mention"}');
    expect(mention.action).toBe('reply');
    expect(mention.mentionAuthor).toBe(true);
    const voice = parsed('{"action":"voice"}');
    expect(voice.action).toBe('reply');
    expect(voice.useVoice).toBe(true);
  });

  it('desactiva mencion, voz y multimedia si la configuración no lo permite', () => {
    const decision = sanitizeContextualDecision(
      parsed(
        '{"action":"reply","score":0.9,"mentionAuthor":true,"useVoice":true,"emoji":"🔥","stickerId":"123456789012345678","gifSearch":"gato","meme":{"template":"drake","topText":"a","bottomText":"b"}}',
      ),
      noCaps,
      [{ id: '123456789012345678', name: 'gato' }],
    );
    expect(decision.mentionAuthor).toBe(false);
    expect(decision.useVoice).toBe(false);
    expect(decision.emoji).toBeNull();
    expect(decision.stickerId).toBeNull();
    expect(decision.gifSearch).toBeNull();
    expect(decision.meme).toBeNull();
  });

  it('solo acepta stickers existentes y deja un único recurso multimedia', () => {
    const decision = sanitizeContextualDecision(
      parsed(
        '{"action":"reply","score":0.8,"stickerId":"123456789012345678","gifSearch":"gato","meme":{"template":"drake","topText":"a","bottomText":"b"}}',
      ),
      allCaps,
      [{ id: '123456789012345678', name: 'gato' }],
    );
    expect(decision.stickerId).toBe('123456789012345678');
    expect(decision.gifSearch).toBeNull();
    expect(decision.meme).toBeNull();

    const missing = sanitizeContextualDecision(
      parsed('{"action":"reply","stickerId":"999999999999999999"}'),
      allCaps,
      [{ id: '123456789012345678', name: 'gato' }],
    );
    expect(missing.stickerId).toBeNull();
  });

  it('no permite una reacción sin emoji válido', () => {
    const decision = sanitizeContextualDecision(parsed('{"action":"react"}'), allCaps);
    expect(decision.action).toBe('silent');
  });

  it('conserva la reacción elegida por la IA', () => {
    const decision = sanitizeContextualDecision(parsed('{"action":"react","emoji":"😂"}'), allCaps);
    expect(decision.action).toBe('react');
    expect(decision.emoji).toBe('😂');
  });

  it('descarta plantillas de meme desconocidas', () => {
    const decision = sanitizeContextualDecision(
      parsed('{"action":"reply","meme":{"template":"inventado","topText":"a","bottomText":"b"}}'),
      allCaps,
    );
    expect(decision.meme).toBeNull();
  });

  it('no consulta al modelo si los límites ya bloquearon la participación', async () => {
    const brain = new FakeBrain('{"action":"reply"}');
    const result = await decideContextually({
      ...baseInput(brain),
      canRespond: false,
    });
    expect(result.action).toBe('silent');
    expect(brain.calls).toHaveLength(0);
  });

  it('devuelve silencio si el evaluador falla', async () => {
    const brain = new FakeBrain('{"action":"reply"}');
    brain.error = new Error('caído');
    const result = await decideContextually(baseInput(brain));
    expect(result.action).toBe('silent');
    expect(result.reason).toContain('falló');
  });

  it('interpreta acciones con mayúsculas sin convertirlas en respuesta', async () => {
    const brain = new FakeBrain('{"action":"Silent","score":0.9,"reason":"ajena"}');
    const result = await decideContextually(baseInput(brain));
    expect(result.action).toBe('silent');
    expect(result.reason).toContain('ajena');
  });

  it('usa la decisión del modelo con historial y capacidades', async () => {
    const brain = new FakeBrain(
      '{"action":"reply","score":0.7,"mentionAuthor":true,"emoji":"✨","gifSearch":"celebración"}',
    );
    const result = await decideContextually({
      ...baseInput(brain),
      history: 'USUARIO (Alex): oye, ¿qué opinas?\nBOT: depende del contexto.',
      capabilities: { ...allCaps, stickers: false },
    });
    expect(result.action).toBe('reply');
    expect(result.mentionAuthor).toBe(true);
    expect(result.emoji).toBe('✨');
    expect(result.gifSearch).toBe('celebración');
    const request = brain.calls[0];
    expect(request?.sessionKey).toBe('karakord:participation:judge:channel-1');
    expect(request?.maxRetries).toBe(0);
    const payload = String(request?.messages[1]?.content);
    expect(payload).toContain('oye, ¿qué opinas?');
    expect(payload).toContain('availableMemeTemplates');
    expect(payload).toContain('drake');
  });

  it('pasa las imágenes al juez para que decida con lo que se ve', async () => {
    const brain = new FakeBrain('{"action":"reply","score":0.8,"reason":"veo un gato"}');
    const parts = [
      { type: 'image' as const, mimeType: 'image/png', data: 'QUJD' },
    ];
    await decideContextually({ ...baseInput(brain), parts });
    expect(brain.calls[0]?.messages[1]?.parts).toEqual(parts);
  });
});

describe('mentionsPersona', () => {
  it('reconoce el nombre con acentos, mayúsculas y puntuación', () => {
    expect(mentionsPersona('KARAKORD, ¿estás ahí?', ['KaraKord'])).toBe(true);
    expect(mentionsPersona('oye karakord!', ['KaraKord'])).toBe(true);
    expect(mentionsPersona('KaraKord, ven un momento', ['karakord'])).toBe(true);
    expect(mentionsPersona('¿Qué opina KaraKord?', ['KaraKord'])).toBe(true);
    expect(mentionsPersona('le pregunté a karakórd', ['KaraKord'])).toBe(true);
  });

  it('no confunde el nombre dentro de otra palabra', () => {
    expect(mentionsPersona('esto es un karakorddo raro', ['KaraKord'])).toBe(false);
    expect(mentionsPersona('lakarakordcion', ['KaraKord'])).toBe(false);
    expect(mentionsPersona('sabía que vendrías', ['ia'])).toBe(false);
    expect(mentionsPersona('nada que ver', ['KaraKord'])).toBe(false);
  });

  it('ignora alias vacíos o demasiado cortos', () => {
    expect(mentionsPersona('hola', ['', 'a', '   '])).toBe(false);
    expect(mentionsPersona('hola', [])).toBe(false);
  });
});

describe('isAddressedToBot', () => {
  const aliases = ['KaraKord', 'KaraKord'];

  it('combina mención directa, respuesta y nombre', () => {
    expect(isAddressedToBot({ content: 'hola', aliases, isMentioned: true })).toBe(true);
    expect(isAddressedToBot({ content: 'hola', aliases, isReplyToBot: true })).toBe(true);
    expect(isAddressedToBot({ content: 'KaraKord, ¿qué opinas?', aliases })).toBe(true);
  });

  it('detecta referencias indirectas claras', () => {
    expect(isAddressedToBot({ content: '¿qué piensa el bot?', aliases })).toBe(true);
    expect(isAddressedToBot({ content: 'la IA no sabe nada', aliases })).toBe(true);
    expect(isAddressedToBot({ content: 'preguntémosle a la bot', aliases })).toBe(true);
    expect(isAddressedToBot({ content: 'hablando del asistente', aliases })).toBe(true);
  });

  it('solo interpreta vos/ustedes si el historial habla del bot', () => {
    expect(isAddressedToBot({ content: 'vos podés ayudarme', aliases })).toBe(false);
    expect(
      isAddressedToBot({
        content: 'vos podés ayudarme',
        aliases,
        history: 'USUARIO (Ana): ¿le preguntamos al bot?\nBOT (KaraKord): claro',
      }),
    ).toBe(true);
    expect(
      isAddressedToBot({
        content: 'ustedes dos',
        aliases,
        history: 'USUARIO (Ana): hola\nBOT (KaraKord): hola',
      }),
    ).toBe(false);
  });

  it('no marca mensajes ajenos', () => {
    expect(isAddressedToBot({ content: 'qué buen día', aliases })).toBe(false);
    expect(isAddressedToBot({ content: 'el robot de la fábrica', aliases })).toBe(false);
  });
});

describe('participación proactiva', () => {
  it('incluye las señales nuevas en el payload del juez', async () => {
    const brain = new FakeBrain('{"action":"silent","score":0.1}');
    await decideContextually({
      ...baseInput(brain),
      content: 'KaraKord, ¿qué opinas?',
      isMentioned: false,
      botAliases: ['KaraKord'],
      lastBotReplyAgeMs: 42_000,
      recentBotReplies: 3,
      channelActivity: 'active',
    });
    const payload = JSON.parse(String(brain.calls[0]?.messages[1]?.content)) as Record<string, unknown>;
    expect(payload.addressedByName).toBe(true);
    expect(payload.addressedToBot).toBe(true);
    expect(payload.botAliases).toEqual(expect.arrayContaining(['KaraKord']));
    expect(payload.lastBotReplyAgeMs).toBe(42_000);
    expect(payload.recentBotReplies).toBe(3);
    expect(payload.channelActivity).toBe('active');
    expect(payload.minProactiveScore).toBe(DEFAULT_MIN_PROACTIVE_SCORE);
  });

  it('degrada a silent una respuesta proactiva con score bajo', async () => {
    const brain = new FakeBrain('{"action":"reply","reason":"aporto","score":0.3}');
    const result = await decideContextually({
      ...baseInput(brain),
      content: 'hoy llueve bastante',
      isMentioned: false,
      isReplyToBot: false,
      addressedByName: false,
    });
    expect(result.action).toBe('silent');
    expect(result.reason).toContain('proactivo');
    expect(result.score).toBe(0.3);
  });

  it('no se mete cuando el mensaje menciona solo a otra persona', async () => {
    const brain = new FakeBrain('{"action":"reply","reason":"aporto","score":0.7}');
    const result = await decideContextually({
      ...baseInput(brain),
      content: '<@222>',
      isMentioned: false,
      isReplyToBot: false,
      addressedByName: false,
      addressedToOthers: ['Astro'],
    });
    expect(result.action).toBe('silent');
    expect(result.reason).toContain('otras personas');
    const payload = JSON.parse(String(brain.calls[0]?.messages[1]?.content)) as Record<string, unknown>;
    expect(payload.addressedToOthers).toEqual(['Astro']);
  });

  it('deja responder si el mensaje menciona a otra persona pero invita al canal', async () => {
    const brain = new FakeBrain('{"action":"reply","reason":"pregunta al grupo","score":0.9}');
    const result = await decideContextually({
      ...baseInput(brain),
      content: '¿Ustedes qué opinan de lo de Astro?',
      isMentioned: false,
      isReplyToBot: false,
      addressedByName: false,
      addressedToOthers: ['Astro'],
    });
    expect(result.action).toBe('reply');
  });

  it('permite una respuesta proactiva con score alto', async () => {
    const brain = new FakeBrain('{"action":"reply","score":0.8}');
    const result = await decideContextually({
      ...baseInput(brain),
      content: '¿alguien sabe de python?',
      isMentioned: false,
      addressedByName: false,
    });
    expect(result.action).toBe('reply');
  });

  it('aplica el umbral por defecto y permite configurarlo', async () => {
    expect(DEFAULT_MIN_PROACTIVE_SCORE).toBe(0.38);
    const low = new FakeBrain('{"action":"reply","score":0.37}');
    expect(
      (
        await decideContextually({
          ...baseInput(low),
          content: 'comentario suelto',
          isMentioned: false,
          addressedByName: false,
        })
      ).action,
    ).toBe('silent');

    const custom = new FakeBrain('{"action":"reply","score":0.5}');
    const passed = await decideContextually(
      {
        ...baseInput(custom),
        content: 'comentario suelto',
        isMentioned: false,
        addressedByName: false,
      },
      { minProactiveScore: 0.4 },
    );
    expect(passed.action).toBe('reply');

    const numeric = await decideContextually(
      {
        ...baseInput(custom),
        content: 'comentario suelto',
        isMentioned: false,
        addressedByName: false,
      },
      0.7,
    );
    expect(numeric.action).toBe('silent');
  });

  it('baja el umbral para quien ya participa en la conversación', async () => {
    const brain = new FakeBrain('{"action":"reply","score":0.5}');
    const result = await decideContextually(
      {
        ...baseInput(brain),
        content: 'sigo el tema, ¿y ustedes qué opinan?',
        isMentioned: false,
        addressedByName: false,
        conversationParticipant: true,
      },
      { minProactiveScore: 0.55 },
    );
    expect(result.action).toBe('reply');
  });

  it('responde cuando lo llaman por nombre aunque el score sea bajo', async () => {
    const brain = new FakeBrain('{"action":"reply","score":0.1}');
    const result = await decideContextually({
      ...baseInput(brain),
      content: 'KaraKord, ¿qué opinas?',
      isMentioned: false,
      botAliases: ['KaraKord'],
    });
    expect(result.action).toBe('reply');
  });

  it('no aplica el umbral si addressedByName viene marcado', async () => {
    const brain = new FakeBrain('{"action":"reply","score":0.2}');
    const result = await decideContextually({
      ...baseInput(brain),
      content: 'consulta directa',
      isMentioned: false,
      addressedByName: true,
    });
    expect(result.action).toBe('reply');
  });

  it('no responde cuando dynamics marca una respuesta dirigida a otra persona', async () => {
    const brain = new FakeBrain('{"action":"reply","reason":"aporto","score":0.7}');
    const result = await decideContextually({
      ...baseInput(brain),
      content: 'te preguntaba si al final vienes',
      isMentioned: false,
      addressedByName: false,
      dynamics: dynamics({
        addressee: { target: 'human', confidence: 'explicit', name: 'Beto', userId: 'user-2' },
        minProactiveScore: 0.8,
        pressure: 0.4,
      }),
    });
    expect(result.action).toBe('silent');
    expect(result.reason).toContain('otra persona');
  });

  it('usa el umbral dinámico de dynamics para decidir sin mención', async () => {
    const low = new FakeBrain('{"action":"reply","reason":"aporto","score":0.7}');
    const below = await decideContextually({
      ...baseInput(low),
      content: 'comentario suelto',
      isMentioned: false,
      addressedByName: false,
      dynamics: dynamics({ minProactiveScore: 0.8 }),
    });
    expect(below.action).toBe('silent');
    expect(below.reason).toContain('proactivo');

    const high = new FakeBrain('{"action":"reply","reason":"aporto","score":0.85}');
    const above = await decideContextually({
      ...baseInput(high),
      content: 'comentario suelto',
      isMentioned: false,
      addressedByName: false,
      dynamics: dynamics({ minProactiveScore: 0.8 }),
    });
    expect(above.action).toBe('reply');
  });

  it('ignora el umbral dinámico cuando lo llaman directamente', async () => {
    const brain = new FakeBrain('{"action":"reply","reason":"me llaman","score":0.1}');
    const result = await decideContextually({
      ...baseInput(brain),
      content: 'KaraKord, ¿qué opinas?',
      isMentioned: true,
      dynamics: dynamics({
        addressee: { target: 'bot', confidence: 'explicit' },
        minProactiveScore: 0.9,
      }),
    });
    expect(result.action).toBe('reply');
  });

  it('solo trata la continuación como dirigida si dynamics apunta al bot', async () => {
    const humanBrain = new FakeBrain('{"action":"reply","reason":"sigo","score":0.5}');
    const toHuman = await decideContextually({
      ...baseInput(humanBrain),
      content: 'sigo con lo que decía Beto',
      isMentioned: false,
      addressedByName: false,
      continuingConversation: true,
      dynamics: dynamics({
        addressee: { target: 'human', confidence: 'inferred', name: 'Beto' },
        minProactiveScore: 0.7,
      }),
    });
    expect(toHuman.action).toBe('silent');

    const botBrain = new FakeBrain('{"action":"reply","reason":"sigo","score":0.5}');
    const toBot = await decideContextually({
      ...baseInput(botBrain),
      content: 'sigo con lo que decíamos',
      isMentioned: false,
      addressedByName: false,
      continuingConversation: true,
      dynamics: dynamics({
        addressee: { target: 'bot', confidence: 'inferred' },
        minProactiveScore: 0.7,
      }),
    });
    expect(toBot.action).toBe('reply');
  });

  it('envía la dinámica al juez sin el userId del destinatario', async () => {
    const brain = new FakeBrain('{"action":"silent","score":0.1}');
    const notes = ['el mensaje responde a Beto, no a ti', 'llevas 3 turnos seguidos contestando'];
    await decideContextually({
      ...baseInput(brain),
      content: 'te preguntaba si al final vienes',
      isMentioned: false,
      addressedByName: false,
      dynamics: dynamics({
        addressee: { target: 'human', confidence: 'explicit', name: 'Beto', userId: 'user-2' },
        notes,
        minProactiveScore: 0.78,
        pressure: 0.6,
      }),
    });
    const payload = JSON.parse(String(brain.calls[0]?.messages[1]?.content)) as Record<string, unknown>;
    expect(payload.minProactiveScore).toBe(0.78);
    const sentDynamics = payload.dynamics as Record<string, unknown>;
    expect(sentDynamics.notes).toEqual(notes);
    expect(sentDynamics.addressee).toEqual({
      target: 'human',
      confidence: 'explicit',
      name: 'Beto',
    });
    expect(JSON.stringify(sentDynamics)).not.toContain('userId');
  });
});

describe('señales del historial', () => {
  it('resume actividad y últimas respuestas del bot', () => {
    const now = 1_000_000;
    const history: MessageRecord[] = [
      record('user', now - 300_000, 'a'),
      record('user', now - 240_000, 'b'),
      record('user', now - 180_000, 'c'),
      record('assistant', now - 120_000),
      record('user', now - 60_000, 'a'),
    ];
    const summary = summarizeChannelActivity(history, { now });
    expect(summary.channelActivity).toBe('active');
    expect(summary.recentBotReplies).toBe(1);
    expect(summary.lastBotReplyAgeMs).toBe(120_000);
  });

  it('marca un canal vacío o casi vacío como quiet', () => {
    const now = 1_000_000;
    const summary = summarizeChannelActivity([record('user', now - 1_000)], { now });
    expect(summary.channelActivity).toBe('quiet');
    expect(summary.recentBotReplies).toBe(0);
    expect(summary.lastBotReplyAgeMs).toBeUndefined();
  });

  it('formatea historial con nombre del bot y antigüedad opcional', () => {
    const history = [record('user', 1_180_000), record('assistant', 1_240_000)];
    const text = formatParticipationHistory(history, 12, {
      now: 1_300_000,
      botLabel: 'KaraKord',
    });
    expect(text).toContain('[hace 2 min] USUARIO');
    expect(text).toContain('[hace 1 min] KaraKord (KaraKord): hola');
    expect(formatParticipationHistory(history)).toContain('BOT (KaraKord): hola');
  });

  it('marca a quién responde una entrada si el citado está en el historial', () => {
    const target: MessageRecord = {
      ...record('user', 1_000, 'user-2'),
      id: 'h-beto',
      authorName: 'Beto',
    };
    const reply: MessageRecord = {
      ...record('user', 2_000, 'user-1'),
      id: 'h-ana',
      authorName: 'Ana',
      replyToId: 'h-beto',
    };
    const bot: MessageRecord = {
      ...record('assistant', 3_000),
      id: 'b-1',
      authorName: 'KaraKord',
    };
    const answerToBot: MessageRecord = {
      ...record('user', 4_000, 'user-1'),
      id: 'h-ana-2',
      authorName: 'Ana',
      replyToId: 'b-1',
    };
    const text = formatParticipationHistory([target, reply, bot, answerToBot], 12, {
      botLabel: 'KaraKord',
    });
    expect(text).toContain('USUARIO (Ana → responde a Beto): hola');
    expect(text).toContain('USUARIO (Ana → responde a KaraKord): hola');
  });

  it('no cambia el historial sin referencia o con una referencia ausente', () => {
    const plain = record('user', 1_000, 'user-1');
    expect(formatParticipationHistory([plain])).toBe('USUARIO (Usuario user-1): hola');
    const dangling: MessageRecord = {
      ...record('user', 2_000, 'user-1'),
      replyToId: 'h-fantasma',
    };
    expect(formatParticipationHistory([dangling])).toBe('USUARIO (Usuario user-1): hola');
  });
});

let recordSeq = 0;
function record(role: MessageRecord['role'], createdAt: number, userId = 'u1'): MessageRecord {
  recordSeq += 1;
  return {
    id: 'm' + recordSeq,
    channelId: 'channel-1',
    userId: role === 'assistant' ? 'bot' : userId,
    authorName: role === 'assistant' ? 'KaraKord' : 'Usuario ' + userId,
    role,
    content: 'hola',
    createdAt,
    isDm: false,
  };
}

function baseInput(brain: FakeBrain): ContextualDecisionInput {
  env = createTestEnv();
  return {
    brain,
    personaName: 'KaraKord',
    content: 'KaraKord, ¿qué opinas?',
    authorName: 'Alex',
    isDM: false,
    isMentioned: true,
    isReplyToBot: false,
    history: '',
    canRespond: true,
    cost: new CostService(env.memory, env.settings),
    channelId: 'channel-1',
    capabilities: allCaps,
    availableStickers: [],
    availableMemeTemplates: ['drake', 'distracted'],
  };
}

function dynamics(overrides: Partial<ConversationDynamics> = {}): ConversationDynamics {
  return {
    addressee: { target: 'open', confidence: 'inferred' },
    humans: 2,
    botShare: 0.3,
    fairShare: 0.33,
    botStreak: 0,
    botMessages: 1,
    engagement: 0.5,
    humanExchange: false,
    directInvitation: false,
    pressure: 0,
    minProactiveScore: 0.45,
    notes: [],
    ...overrides,
  };
}
