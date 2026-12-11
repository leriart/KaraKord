import { afterEach, describe, expect, it } from 'vitest';
import { incomingAttachments } from '../src/util/incomingAttachments.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

const CH = '900000000000000100';
const DM = '900000000000000101';
const GUILD = '900000000000000001';

function seed(id: string, channelId: string, content: string, createdAt: number, extra: Record<string, unknown> = {}) {
  env.memory.recordMessage({
    id,
    channelId,
    ...(channelId === CH ? { guildId: GUILD } : {}),
    userId: id.endsWith('b') ? 'bot' : 'u1',
    authorName: 'Ana',
    role: id.endsWith('b') ? 'assistant' : 'user',
    content,
    createdAt,
    isDm: channelId === DM,
    ...extra,
  } as never);
}

describe('API de chats del panel', () => {
  it('lista chats de servidor y MD con su último mensaje', () => {
    env = createTestEnv();
    seed('800000000000000001', CH, 'hola canal', 1000);
    seed('800000000000000002', DM, 'hola privado', 2000);
    const all = env.memory.listChatSummaries();
    expect(all.map((chat) => chat.channelId)).toEqual([DM, CH]);
    expect(all[0]?.isDm).toBe(true);
    expect(env.memory.listChatSummaries({ dmOnly: true })).toHaveLength(1);
    expect(env.memory.listChatSummaries({ guildId: GUILD })).toHaveLength(1);
  });

  it('pagina hacia atrás y busca texto, conservando los adjuntos', () => {
    env = createTestEnv();
    for (let index = 1; index <= 5; index += 1) {
      seed(`80000000000000${String(index).padStart(4, '0')}`, CH, `mensaje ${index}`, index * 1000, index === 5
        ? { attachments: [{ kind: 'gif', url: 'https://cdn.example.com/a.gif' }] }
        : {});
    }
    const last = env.memory.messagesPage(CH, { limit: 2 });
    expect(last.map((message) => message.content)).toEqual(['mensaje 4', 'mensaje 5']);
    expect(last[1]?.attachments?.[0]?.kind).toBe('gif');
    const older = env.memory.messagesPage(CH, { limit: 2, before: last[0]!.createdAt });
    expect(older.map((message) => message.content)).toEqual(['mensaje 2', 'mensaje 3']);
    expect(env.memory.messagesPage(CH, { query: 'mensaje 1' }).map((message) => message.content)).toEqual(['mensaje 1']);
    expect(env.memory.messagesPage(CH, { query: '100%' })).toEqual([]);
  });
});

describe('adjuntos entrantes', () => {
  it('recoge archivos, stickers y embeds sin duplicar', () => {
    const result = incomingAttachments({
      attachments: { values: () => [
        { url: 'https://cdn/x.png', name: 'x.png', contentType: 'image/png' },
        { url: 'https://cdn/v.mp4', name: 'v.mp4', contentType: 'video/mp4' },
        { url: 'https://cdn/n.ogg', name: 'n.ogg', contentType: 'audio/ogg' },
        { url: 'https://cdn/d.pdf', name: 'd.pdf', contentType: 'application/pdf' },
      ] },
      stickers: { values: () => [{ url: 'https://cdn/s.png', name: 'gato' }] },
      embeds: [{ image: { url: 'https://tenor/g.gif' } }, { image: { url: 'https://cdn/x.png' } }],
    });
    expect(result.map((item) => item.kind)).toEqual(['image', 'video', 'audio', 'file', 'sticker', 'gif']);
  });
  it('un mensaje sin adjuntos devuelve vacío', () => {
    expect(incomingAttachments({})).toEqual([]);
  });
});

describe('envíos fallidos en la auditoría', () => {
  it('la consulta de fallos encuentra solo los de ese chat y con ok:false', () => {
    env = createTestEnv();
    env.memory.audit({ actor: 'Neisa', action: 'agent.send_image', target: CH, detail: { ok: false, error: 'canal no disponible' } });
    env.memory.audit({ actor: 'Neisa', action: 'agent.send_message', target: CH, detail: { ok: true, sent: true } });
    env.memory.audit({ actor: 'Neisa', action: 'agent.send_image', target: DM, detail: { ok: false, error: 'otro chat' } });
    const rows = env.db
      .prepare(
        `SELECT action, detail FROM audit_log WHERE target = ? AND action LIKE 'agent.%' AND detail LIKE '%"ok":false%'`,
      )
      .all(CH) as Array<{ action: string; detail: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.action).toBe('agent.send_image');
    expect(JSON.parse(rows[0]!.detail).error).toBe('canal no disponible');
  });
});
