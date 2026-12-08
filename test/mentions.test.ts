import { describe, expect, it } from 'vitest';
import type { Message } from 'discord.js';
import {
  describeMentions,
  mentionAudience,
  requestsVoiceNoteForOther,
} from '../src/actions/mentions.js';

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
      channels: { first: () => null },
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

  it('distingue una mención al bot de una mención a otra persona', () => {
    const onlyOther = messageWithMentions([['user-2', 'Astro']]);
    const audience = mentionAudience(onlyOther, 'bot-1');
    expect(audience.onlyOthers).toBe(true);
    expect(audience.self).toBe(false);
    expect(audience.others).toEqual([{ id: 'user-2', name: 'Astro' }]);

    const text = describeMentions(onlyOther, [], { botId: 'bot-1' });
    expect(text).toContain('Astro');
    expect(text).toContain('NO eres tú');
    expect(text).toContain('no van dirigidas a ti');

    const both = messageWithMentions([
      ['bot-1', 'Kara'],
      ['user-2', 'Astro'],
    ]);
    const bothAudience = mentionAudience(both, 'bot-1');
    expect(bothAudience.self).toBe(true);
    expect(bothAudience.onlyOthers).toBe(false);
    const bothText = describeMentions(both, [], { botId: 'bot-1' });
    expect(bothText).toContain('También te menciona a ti');
    expect(bothText).toContain('Astro');
    expect(bothText).toContain('no secuestres la conversación');
  });
});

describe('peticiones de audio para otra persona', () => {
  it('detecta cuando el audio va para alguien más', () => {
    expect(requestsVoiceNoteForOther('Pues mándale un audio esta vez')).toBe(true);
    expect(requestsVoiceNoteForOther('envíale una nota de voz a Héctor')).toBe(true);
    expect(requestsVoiceNoteForOther('mándame un audio a mí')).toBe(false);
    expect(requestsVoiceNoteForOther('mándame un audio')).toBe(false);
    expect(requestsVoiceNoteForOther('¿te gusta el audio?')).toBe(false);
  });
});
