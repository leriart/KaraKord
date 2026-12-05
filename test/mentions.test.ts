import { describe, expect, it } from 'vitest';
import type { Message } from 'discord.js';
import { describeMentions } from '../src/actions/mentions.js';

function messageWithMentions(users: Array<[string, string]>): Message {
  const map = new Map(
    users.map(([id, name]) => [id, { id, username: name, globalName: name, displayName: name }]),
  );
  return {
    mentions: {
      users: map,
      members: {
        get: (id: string) => {
          const user = map.get(id);
          return user ? { id, displayName: user.displayName } : undefined;
        },
      },
      roles: new Map(),
      everyone: false,
    },
  } as unknown as Message;
}

describe('contexto de menciones', () => {
  it('dice a quién menciona y cuál fue su último mensaje', () => {
    const message = messageWithMentions([['user-2', 'Alex']]);
    const text = describeMentions(message, [
      {
        id: 'm-1',
        channelId: 'channel-1',
        userId: 'user-2',
        authorName: 'Alex',
        role: 'user',
        content: 'Ocupas mencionarla primero',
        createdAt: Date.now(),
        isDm: false,
      },
    ]);
    expect(text).toContain('Alex');
    expect(text).toContain('Ocupas mencionarla primero');
  });

  it('no inventa contexto si no hay menciones', () => {
    expect(describeMentions(messageWithMentions([]), [])).toBeUndefined();
  });
});
