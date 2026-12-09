import { PermissionsBitField, StickerFormatType, type Message } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import {
  ACTION_COOLDOWN_MS,
  canCreateInvite,
  canManageMessages,
  canPin,
  canReact,
  canSend,
  canThread,
  collectGuildEmojiCatalog,
  collectGuildStickers,
  createInvite,
  createNativePoll,
  createThreadForReply,
  evaluateActionPolicy,
  forwardMessage,
  lastActorActionAt,
  pinMessage,
  safeDeleteMessage,
  safeEditMessage,
  sendInThread,
  sendSoloMedia,
  stripActionDirectives,
  unpinMessage,
  type PollSendChannel,
} from '../src/actions/discordActions.js';

function permissionChannel(granted: readonly bigint[]) {
  const me = { id: 'bot-1', user: { bot: true } };
  const channel = {
    guild: { members: { me } },
    permissionsFor: (member: unknown) =>
      member === me
        ? { has: (flag: bigint) => granted.includes(flag) }
        : null,
  };
  return { me, channel };
}

function mockCalls(fn: unknown): Array<Array<unknown>> {
  return (fn as { mock: { calls: Array<Array<unknown>> } }).mock.calls;
}

function policyMessage(options: { permissions?: readonly bigint[]; guild?: boolean } = {}): Message {
  const granted = new Set(options.permissions ?? []);
  const member = {
    id: 'user-1',
    permissions: { has: (flag: bigint) => granted.has(flag) },
  };
  return fakeMessage({
    guild: options.guild === false ? null : { id: 'guild-1', members: { me: { id: 'bot-1' } } },
    channel: {
      permissionsFor: (who: unknown) =>
        who === member ? { has: (flag: bigint) => granted.has(flag) } : null,
    },
    member,
    author: { id: 'user-1' },
  });
}

function fakeMessage(overrides: Record<string, unknown> = {}): Message {
  return {
    id: 'message-1',
    reply: vi.fn(async () => ({ id: 'sent-1' })),
    edit: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    pin: vi.fn(async () => undefined),
    unpin: vi.fn(async () => undefined),
    forward: vi.fn(async () => ({ id: 'forwarded-1' })),
    startThread: vi.fn(async () => ({ id: 'thread-1' })),
    guild: null,
    ...overrides,
  } as unknown as Message;
}

describe('permisos de acciones de Discord', () => {
  it('detecta cada permiso con permissionsFor y el miembro del guild', () => {
    const all = permissionChannel([
      PermissionsBitField.Flags.SendMessages,
      PermissionsBitField.Flags.AddReactions,
      PermissionsBitField.Flags.CreatePublicThreads,
      PermissionsBitField.Flags.PinMessages,
      PermissionsBitField.Flags.ManageMessages,
      PermissionsBitField.Flags.CreateInstantInvite,
    ]);
    expect(canSend(all.channel)).toBe(true);
    expect(canReact(all.channel)).toBe(true);
    expect(canThread(all.channel)).toBe(true);
    expect(canPin(all.channel)).toBe(true);
    expect(canManageMessages(all.channel)).toBe(true);
    expect(canCreateInvite(all.channel)).toBe(true);
  });

  it('acepta hilos privados como alternativa a los publicos', () => {
    const privados = permissionChannel([PermissionsBitField.Flags.CreatePrivateThreads]);
    const publicos = permissionChannel([PermissionsBitField.Flags.CreatePublicThreads]);
    const ninguno = permissionChannel([]);
    expect(canThread(privados.channel)).toBe(true);
    expect(canThread(publicos.channel)).toBe(true);
    expect(canThread(ninguno.channel)).toBe(false);
  });

  it('devuelve false sin cache, sin miembro o si permissionsFor falla', () => {
    expect(canSend({} as never)).toBe(false);
    expect(canSend({ guild: { members: { me: null } } } as never)).toBe(false);
    expect(
      canSend({
        guild: { members: { me: { id: 'bot' } } },
        permissionsFor: () => null,
      }),
    ).toBe(false);
    expect(
      canSend({
        guild: { members: { me: { id: 'bot' } } },
        permissionsFor: () => {
          throw new Error('sin cache');
        },
      }),
    ).toBe(false);
  });
});

describe('hilos', () => {
  it('crea un hilo con nombre saneado y recortado a 100 caracteres', async () => {
    const startThread = vi.fn(async (options: { name: string }) => ({ id: 'thread-1', name: options.name }));
    const message = fakeMessage({ startThread });
    const thread = await createThreadForReply(message, {
      name: `  hola\n${'x'.repeat(150)}  `,
      autoArchiveDuration: 1440,
    });

    expect(thread).toMatchObject({ id: 'thread-1' });
    expect(startThread).toHaveBeenCalledTimes(1);
    const options = mockCalls(startThread)[0]?.[0] as {
      name: string;
      autoArchiveDuration?: number;
    };
    expect(options.name).toHaveLength(100);
    expect(options.name.startsWith('hola xxx')).toBe(true);
    expect(options.name).not.toContain('\n');
    expect(options.autoArchiveDuration).toBe(1440);
  });

  it('usa un nombre por defecto y devuelve null si Discord falla', async () => {
    const emptyName = vi.fn(async () => ({ id: 'thread-1' }));
    await createThreadForReply(fakeMessage({ startThread: emptyName }), { name: '   ' });
    expect((mockCalls(emptyName)[0]?.[0] as { name: string }).name).toBe('Conversación');

    const failing = fakeMessage({
      startThread: vi.fn(async () => {
        throw new Error('missing permissions');
      }),
    });
    expect(await createThreadForReply(failing, { name: 'tema' })).toBeNull();
    expect(await createThreadForReply(fakeMessage({ startThread: undefined }), { name: 'tema' })).toBeNull();
  });

  it('envia los fragmentos en orden y se detiene en el primer fallo', async () => {
    const calls: string[] = [];
    const thread = {
      send: vi.fn(async (payload: { content: string }) => {
        calls.push(payload.content);
        return { id: `thread-${calls.length}` };
      }),
    };
    const result = await sendInThread(thread, ['uno', '   ', 'dos', 'tres']);
    expect(result).toEqual({ ok: true, sent: 3 });
    expect(calls).toEqual(['uno', 'dos', 'tres']);
    expect(mockCalls(thread.send)[0]?.[0]).toMatchObject({ allowedMentions: { parse: [] } });

    let attempts = 0;
    const failing = {
      send: vi.fn(async () => {
        attempts += 1;
        if (attempts === 2) throw new Error('rate limit');
        return { id: 'ok' };
      }),
    };
    const partial = await sendInThread(failing, ['a', 'b', 'c']);
    expect(partial).toMatchObject({ ok: false, sent: 1, error: 'rate limit' });
    expect(attempts).toBe(2);
  });
});

describe('encuestas nativas', () => {
  it('construye el payload poll con duracion, respuestas y sin multiseleccion', async () => {
    const send = vi.fn(async () => ({ id: 'poll-1' }));
    const channel = { send } as unknown as PollSendChannel;
    const result = await createNativePoll(channel, {
      question: '  ¿Qué hacemos el viernes?  ',
      answers: ['Cine', '  Jugar  ', 'Salir'],
      durationHours: 12,
    });

    expect(result).toEqual({ id: 'poll-1' });
    const payload = mockCalls(send)[0]?.[0] as {
      poll?: {
        question: { text: string };
        answers: Array<{ text: string }>;
        duration: number;
        allowMultiselect: boolean;
      };
    };
    expect(payload.poll).toEqual({
      question: { text: '¿Qué hacemos el viernes?' },
      answers: [{ text: 'Cine' }, { text: 'Jugar' }, { text: 'Salir' }],
      duration: 12,
      allowMultiselect: false,
    });
  });

  it('usa 24 horas por defecto y acota la duracion', async () => {
    const send = vi.fn(async () => ({ id: 'poll-1' }));
    const channel = { send } as unknown as PollSendChannel;
    await createNativePoll(channel, { question: '¿Sí o no?', answers: ['Sí', 'No'] });
    expect((mockCalls(send)[0]?.[0] as { poll: { duration: number } }).poll.duration).toBe(24);

    await createNativePoll(channel, {
      question: '¿Sí o no?',
      answers: ['Sí', 'No'],
      durationHours: 99_999,
    });
    expect((mockCalls(send)[1]?.[0] as { poll: { duration: number } }).poll.duration).toBe(768);
  });

  it('rechaza preguntas y respuestas fuera de rango sin enviar nada', async () => {
    const send = vi.fn(async () => ({ id: 'poll-1' }));
    const channel = { send } as unknown as PollSendChannel;
    expect(await createNativePoll(channel, { question: '', answers: ['a', 'b'] })).toBeNull();
    expect(
      await createNativePoll(channel, { question: 'q'.repeat(301), answers: ['a', 'b'] }),
    ).toBeNull();
    expect(await createNativePoll(channel, { question: '¿?', answers: ['solo'] })).toBeNull();
    expect(
      await createNativePoll(channel, {
        question: '¿?',
        answers: Array.from({ length: 11 }, (_value, index) => `opcion ${index}`),
      }),
    ).toBeNull();
    expect(await createNativePoll(channel, { question: '¿?', answers: ['a', 'b'.repeat(56)] })).toBeNull();
    expect(await createNativePoll(channel, { question: '¿?', answers: ['a', ''] })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('devuelve null si el canal o la version no soportan encuestas', async () => {
    const failing = {
      send: vi.fn(async () => {
        throw new Error('unknown field poll');
      }),
    } as unknown as PollSendChannel;
    expect(await createNativePoll(failing, { question: '¿?', answers: ['a', 'b'] })).toBeNull();
    expect(await createNativePoll({} as PollSendChannel, { question: '¿?', answers: ['a', 'b'] })).toBeNull();
  });
});

describe('pins, reenvios e invitaciones', () => {
  it('fija y desfija mensajes', async () => {
    const message = fakeMessage();
    expect(await pinMessage(message)).toEqual({ ok: true, id: 'message-1' });
    expect(await unpinMessage(message)).toEqual({ ok: true, id: 'message-1' });
    expect(message.pin).toHaveBeenCalledTimes(1);
    expect(message.unpin).toHaveBeenCalledTimes(1);
  });

  it('devuelve error en vez de lanzar si pin o unpin fallan', async () => {
    const failing = fakeMessage({
      pin: vi.fn(async () => {
        throw new Error('missing access');
      }),
      unpin: vi.fn(async () => {
        throw new Error('unknown message');
      }),
    });
    expect(await pinMessage(failing)).toEqual({ ok: false, error: 'missing access' });
    expect(await unpinMessage(failing)).toEqual({ ok: false, error: 'unknown message' });
  });

  it('reenvia al canal destino y tolera IDs vacios o fallos', async () => {
    const message = fakeMessage();
    expect(await forwardMessage(message, ' 123456789012345678 ')).toEqual({
      ok: true,
      id: 'forwarded-1',
    });
    expect(message.forward).toHaveBeenCalledWith('123456789012345678');

    const empty = fakeMessage();
    expect(await forwardMessage(empty, '   ')).toEqual({ ok: false, error: 'canal destino invalido' });
    expect(empty.forward).not.toHaveBeenCalled();

    const failing = fakeMessage({
      forward: vi.fn(async () => {
        throw new Error('cannot forward');
      }),
    });
    expect(await forwardMessage(failing, '123')).toEqual({ ok: false, error: 'cannot forward' });
  });

  it('crea invitaciones con limites de Discord y devuelve codigo y url', async () => {
    const createInviteFn = vi.fn(async () => ({
      code: 'abc123',
      url: 'https://discord.gg/abc123',
    }));
    const result = await createInvite(
      { createInvite: createInviteFn },
      { maxAge: 99_999_999, maxUses: 5_000 },
    );
    expect(result).toEqual({
      ok: true,
      code: 'abc123',
      url: 'https://discord.gg/abc123',
    });
    expect(createInviteFn).toHaveBeenCalledWith({ maxAge: 604_800, maxUses: 100 });

    const defaults = vi.fn(async () => ({ code: 'x' }));
    await createInvite({ createInvite: defaults });
    expect(defaults).toHaveBeenCalledWith({ maxAge: 3_600, maxUses: 0 });
  });

  it('devuelve error si el canal no crea invitaciones o Discord falla', async () => {
    expect(await createInvite({} as never)).toMatchObject({ ok: false });
    const failing = {
      createInvite: vi.fn(async () => {
        throw new Error('missing permissions');
      }),
    };
    expect(await createInvite(failing)).toEqual({ ok: false, error: 'missing permissions' });
  });
});

describe('catalogos de emojis y stickers', () => {
  it('copia solo lo que existe en cache y construye menciones', () => {
    const emojis = new Map<string, unknown>([
      ['1', { id: '1', name: 'feliz', animated: true, available: true }],
      ['2', { id: '2', name: 'triste', animated: false, available: false }],
      ['3', { id: '3', name: '', animated: false }],
    ]);
    const stickers = new Map<string, unknown>([
      ['10', { id: '10', name: 'gatito', format: StickerFormatType.APNG }],
      ['11', { id: '11', name: 'firma', format: StickerFormatType.PNG }],
      ['12', { id: '12', name: 'oculto', available: false, format: StickerFormatType.GIF }],
    ]);
    const message = fakeMessage({
      guild: { emojis: { cache: emojis }, stickers: { cache: stickers } },
    });

    expect(collectGuildEmojiCatalog(message)).toEqual([
      { id: '1', name: 'feliz', animated: true, mention: '<a:feliz:1>' },
    ]);
    expect(collectGuildStickers(message)).toEqual([
      { id: '10', name: 'gatito', animated: true, mention: 'gatito' },
      { id: '11', name: 'firma', animated: false, mention: 'firma' },
    ]);
  });

  it('devuelve listas vacias sin guild o con caches rotas', () => {
    expect(collectGuildEmojiCatalog(fakeMessage())).toEqual([]);
    expect(collectGuildStickers(fakeMessage())).toEqual([]);
    const broken = fakeMessage({
      guild: {
        get emojis() {
          throw new Error('cache no lista');
        },
        get stickers() {
          throw new Error('cache no lista');
        },
      },
    });
    expect(collectGuildEmojiCatalog(broken)).toEqual([]);
    expect(collectGuildStickers(broken)).toEqual([]);
  });
});

describe('respuestas solo multimedia', () => {
  it('manda un sticker valido sin texto y sin menciones', async () => {
    const message = fakeMessage();
    const result = await sendSoloMedia(message, { stickerId: '123456789012345678' });
    expect(result).toEqual({ ok: true, id: 'sent-1' });
    expect(mockCalls(message.reply)[0]?.[0]).toMatchObject({
      stickers: ['123456789012345678'],
      allowedMentions: { parse: [], repliedUser: false },
    });
  });

  it('prefiere meme sobre gif y valida las URLs con media.ts', async () => {
    const message = fakeMessage();
    await sendSoloMedia(message, {
      gifUrl: 'https://media.tenor.com/feliz.gif',
      memeUrl: 'https://api.memegen.link/images/drake/a/b.jpg',
    });
    expect(mockCalls(message.reply)[0]?.[0]).toMatchObject({
      embeds: [{ image: { url: 'https://api.memegen.link/images/drake/a/b.jpg' } }],
    });

    const gif = fakeMessage();
    await sendSoloMedia(gif, { gifUrl: 'https://media.tenor.com/feliz.gif' });
    expect(mockCalls(gif.reply)[0]?.[0]).toMatchObject({
      embeds: [{ image: { url: 'https://media.tenor.com/feliz.gif' } }],
    });
  });

  it('rechaza media no permitida sin lanzar y tolera fallos de envio', async () => {
    const message = fakeMessage();
    expect(await sendSoloMedia(message, { gifUrl: 'https://evil.example/x.gif' })).toEqual({
      ok: false,
      error: 'sin multimedia valida',
    });
    expect(message.reply).not.toHaveBeenCalled();

    const failing = fakeMessage({
      reply: vi.fn(async () => {
        throw new Error('missing permissions');
      }),
    });
    expect(await sendSoloMedia(failing, { stickerId: '123456789012345678' })).toEqual({
      ok: false,
      error: 'missing permissions',
    });
  });
});

describe('edicion y borrado seguros', () => {
  it('edita sin menciones y recorta el contenido', async () => {
    const message = fakeMessage();
    expect(await safeEditMessage(message, '  hola  ')).toEqual({ ok: true, id: 'message-1' });
    expect(message.edit).toHaveBeenCalledWith({
      content: 'hola',
      allowedMentions: { parse: [] },
    });
    expect(await safeEditMessage(message, '   ')).toEqual({ ok: false, error: 'contenido vacio' });
  });

  it('devuelve error en vez de lanzar si editar o borrar falla', async () => {
    const failing = fakeMessage({
      edit: vi.fn(async () => {
        throw new Error('unknown message');
      }),
      delete: vi.fn(async () => {
        throw new Error('unknown message');
      }),
    });
    expect(await safeEditMessage(failing, 'hola')).toEqual({ ok: false, error: 'unknown message' });
    expect(await safeDeleteMessage(failing)).toEqual({ ok: false, error: 'unknown message' });

    const message = fakeMessage();
    expect(await safeDeleteMessage(message)).toEqual({ ok: true, id: 'message-1' });
    expect(message.delete).toHaveBeenCalledTimes(1);
  });
});

describe('política de acciones sensibles', () => {
  it('solo owner/admin o moderadores pueden publicar, reenviar o fijar', () => {
    const owner = evaluateActionPolicy({
      action: 'publish',
      message: policyMessage(),
      ownerUsers: ['user-1'],
    });
    const admin = evaluateActionPolicy({
      action: 'publish',
      message: policyMessage(),
      adminUsers: ['user-1'],
    });
    const viewer = evaluateActionPolicy({
      action: 'publish',
      message: policyMessage(),
    });
    const moderator = evaluateActionPolicy({
      action: 'publish',
      message: policyMessage({ permissions: [PermissionsBitField.Flags.ManageMessages] }),
    });

    expect(owner.allowed).toBe(true);
    expect(admin.allowed).toBe(true);
    expect(viewer).toMatchObject({ allowed: false, reason: 'missing-permission' });
    expect(moderator.allowed).toBe(true);
  });

  it('nunca permite acciones en un canal apagado, ni siquiera al owner', () => {
    const decision = evaluateActionPolicy({
      action: 'publish',
      message: policyMessage(),
      ownerUsers: ['user-1'],
      channelPolicy: 'off',
    });
    expect(decision).toMatchObject({ allowed: false, reason: 'channel-off' });
  });

  it('invitaciones y encuestas exigen permiso y cooldown para no admins', () => {
    const viewerInvite = evaluateActionPolicy({
      action: 'invite',
      message: policyMessage({ permissions: [PermissionsBitField.Flags.SendMessages] }),
    });
    const inviter = evaluateActionPolicy({
      action: 'invite',
      message: policyMessage({ permissions: [PermissionsBitField.Flags.CreateInstantInvite] }),
    });
    const poller = evaluateActionPolicy({
      action: 'poll',
      message: policyMessage({ permissions: [PermissionsBitField.Flags.SendMessages] }),
    });
    expect(viewerInvite).toMatchObject({ allowed: false, reason: 'missing-permission' });
    expect(inviter.allowed).toBe(true);
    expect(poller.allowed).toBe(true);

    const now = 1_000_000;
    const cooling = evaluateActionPolicy({
      action: 'invite',
      message: policyMessage({ permissions: [PermissionsBitField.Flags.CreateInstantInvite] }),
      lastActionAt: now - 5_000,
      now,
    });
    expect(cooling).toMatchObject({ allowed: false, reason: 'cooldown' });
    const ready = evaluateActionPolicy({
      action: 'invite',
      message: policyMessage({ permissions: [PermissionsBitField.Flags.CreateInstantInvite] }),
      lastActionAt: now - ACTION_COOLDOWN_MS - 1,
      now,
    });
    expect(ready.allowed).toBe(true);
  });

  it('los hilos requieren permiso de hilos y el owner queda exento', () => {
    expect(
      evaluateActionPolicy({
        action: 'thread',
        message: policyMessage({ permissions: [PermissionsBitField.Flags.SendMessages] }),
      }),
    ).toMatchObject({ allowed: false, reason: 'missing-permission' });
    expect(
      evaluateActionPolicy({
        action: 'thread',
        message: policyMessage({ permissions: [PermissionsBitField.Flags.CreatePublicThreads] }),
      }).allowed,
    ).toBe(true);
    expect(
      evaluateActionPolicy({
        action: 'thread',
        message: policyMessage(),
        ownerUsers: ['user-1'],
      }).allowed,
    ).toBe(true);
  });

  it('solo acepta acciones en servidores, no en MD', () => {
    expect(
      evaluateActionPolicy({
        action: 'publish',
        message: policyMessage({ guild: false }),
        ownerUsers: ['user-1'],
      }),
    ).toMatchObject({ allowed: false, reason: 'dm' });
  });

  it('lee el último uso auditado por actor y canal', () => {
    const entries = [
      { action: 'invite.create', detail: { userId: 'user-1', channelId: 'channel-1' }, createdAt: 100 },
      { action: 'invite.create', detail: { userId: 'user-1', channelId: 'channel-1' }, createdAt: 200 },
      { action: 'invite.create', detail: { userId: 'user-2', channelId: 'channel-1' }, createdAt: 300 },
      { action: 'invite.create', detail: { userId: 'user-1', channelId: 'channel-2' }, createdAt: 400 },
    ];
    expect(lastActorActionAt(entries, 'invite.create', 'user-1', 'channel-1')).toBe(200);
    expect(lastActorActionAt(entries, 'poll.create', 'user-1', 'channel-1')).toBeUndefined();
  });

  it('quita directivas internas del historial sin tocar el texto normal', () => {
    const clean = stripActionDirectives(
      'Hola.\n[[send:#general|publica esto]]\n[[pin]]\n[[forward:#otro]]\n[[send_voice_note text="secreto" userId="123"]]\nSeguimos.',
    );
    expect(clean).toBe('Hola.\n\nSeguimos.');
    expect(stripActionDirectives('texto normal')).toBe('texto normal');
  });
});
