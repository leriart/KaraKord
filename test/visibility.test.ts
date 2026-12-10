import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearVisibilityCache,
  collectVisibleChannelIds,
  guildVisibleChannelIds,
  isChannelVisibleFrom,
  offPolicyChannelIds,
  type GuildChannelLike,
} from '../src/security/visibility.js';

beforeEach(() => {
  clearVisibilityCache();
});

describe('regla de visibilidad entre canales', () => {
  it('un canal público (@everyone con ViewChannel) es visible desde el actual', () => {
    expect(isChannelVisibleFrom('canal-actual', { id: 'general', viewableByEveryone: true })).toBe(
      true,
    );
    const visible = collectVisibleChannelIds('canal-actual', [
      { id: 'general', viewableByEveryone: true },
    ]);
    expect(visible).toEqual(new Set(['canal-actual', 'general']));
  });

  it('un canal privado no es visible desde el actual', () => {
    expect(isChannelVisibleFrom('canal-actual', { id: 'staff', viewableByEveryone: false })).toBe(
      false,
    );
    const visible = collectVisibleChannelIds('canal-actual', [
      { id: 'staff', viewableByEveryone: false },
    ]);
    expect(visible.has('staff')).toBe(false);
  });

  it('el canal actual siempre cuenta como visible', () => {
    expect(isChannelVisibleFrom('staff', { id: 'staff', viewableByEveryone: false })).toBe(true);
    const visible = collectVisibleChannelIds('staff', [
      { id: 'staff', viewableByEveryone: false },
    ]);
    expect(visible.has('staff')).toBe(true);
  });

  it('un permiso irresoluble no se considera visible', () => {
    expect(isChannelVisibleFrom('canal-actual', { id: 'dudoso' })).toBe(false);
    const visible = collectVisibleChannelIds('canal-actual', [{ id: 'dudoso' }]);
    expect(visible.has('dudoso')).toBe(false);
  });

  it('excluye canales con política off aunque sean públicos', () => {
    const visible = collectVisibleChannelIds(
      'canal-actual',
      [
        { id: 'general', viewableByEveryone: true },
        { id: 'apagado', viewableByEveryone: true },
      ],
      { excludeChannelIds: new Set(['apagado']) },
    );
    expect(visible).toEqual(new Set(['canal-actual', 'general']));
  });
});

describe('adaptador de guild de discord.js', () => {
  function channel(id: string, view: boolean | 'throw'): GuildChannelLike {
    return {
      id,
      isTextBased: () => true,
      permissionsFor: () => {
        if (view === 'throw') throw new Error('sin permisos resolubles');
        return { has: () => view };
      },
    };
  }

  function guildWith(channels: GuildChannelLike[]) {
    return {
      id: 'guild-1',
      roles: { everyone: { id: 'everyone' } },
      channels: { cache: new Map(channels.map((entry) => [entry.id, entry])) },
    };
  }

  it('incluye el canal actual y los públicos, y deja fuera privados e irresolubles', () => {
    const guild = guildWith([
      channel('actual', false),
      channel('publico', true),
      channel('privado', false),
      channel('roto', 'throw'),
    ]);
    const visible = guildVisibleChannelIds(guild, 'actual', {
      excludeChannelIds: new Set(['apagado']),
    });
    expect(visible).toEqual(new Set(['actual', 'publico']));
  });

  it('sin guild resoluble devuelve solo el canal actual', () => {
    expect(guildVisibleChannelIds(null, 'actual')).toEqual(new Set(['actual']));
    expect(guildVisibleChannelIds(undefined, 'actual')).toEqual(new Set(['actual']));
  });

  it('respeta la caché por objeto guild sin mezclar guilds distintos', () => {
    const first = guildWith([channel('actual', false), channel('publico', true)]);
    expect(guildVisibleChannelIds(first, 'actual').has('publico')).toBe(true);

    const second = guildWith([channel('actual', false), channel('publico', false)]);
    expect(guildVisibleChannelIds(second, 'actual').has('publico')).toBe(false);
  });

  it('lee los canales con política off de la base', () => {
    const memory = {
      listChannels: () => [
        { id: 'general', policy: 'social' },
        { id: 'staff', policy: 'off' },
      ],
    };
    expect(offPolicyChannelIds(memory, 'guild-1')).toEqual(new Set(['staff']));
  });
});
