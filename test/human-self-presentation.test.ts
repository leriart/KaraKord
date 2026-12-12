import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SelfPresentation } from '../src/human/selfPresentation.js';
import { logger } from '../src/logger.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

let env: TestEnv;
afterEach(() => env?.cleanup());

function build(options: { now?: () => number; drawings?: boolean; rejectAvatar?: boolean } = {}) {
  env = createTestEnv();
  env.settings.update({ presence: { selfExpression: { enabled: true } } }, 'test');
  const setAvatar = vi.fn(async () => {
    if (options.rejectAvatar) throw new Error('You are changing your avatar too fast');
  });
  const setBanner = vi.fn(async () => undefined);
  const user = {
    setAvatar,
    setBanner,
    displayAvatarURL: () => 'https://cdn.invalid/avatar.png',
    bannerURL: () => null,
    fetch: async () => user,
  };
  const refreshPresence = vi.fn();
  const drawingPath = join(env.dir, 'dibujo.png');
  writeFileSync(drawingPath, PNG);
  const image = options.drawings
    ? ({
        gallery: async () => [{ id: 'img1', prompt: 'un gato en la luna', createdAt: 5, path: drawingPath }],
        findImage: async (id: string) =>
          id === 'img1' ? { id, prompt: 'un gato en la luna', createdAt: 5, path: drawingPath } : undefined,
      } as never)
    : undefined;
  const service = new SelfPresentation({
    client: { user } as never,
    settings: env.settings,
    memory: env.memory,
    logger,
    getDir: () => env.dir,
    refreshPresence,
    ...(image ? { image } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  return { service, setAvatar, setBanner, refreshPresence };
}

describe('SelfPresentation: armario', () => {
  it('guarda, lista, lee y quita imágenes; rechaza lo que no es imagen', async () => {
    const { service } = build();
    const added = await service.addToWardrobe({ name: 'Luna ✨', data: PNG });
    expect(added.mime).toBe('image/png');
    expect((await service.listWardrobe()).map((item) => item.id)).toEqual([added.id]);
    expect((await service.readWardrobe(added.id))?.data.equals(PNG)).toBe(true);
    await expect(service.addToWardrobe({ name: 'x', data: Buffer.from('no soy imagen') })).rejects.toThrow(/PNG, JPEG o WEBP/);
    await expect(service.addToWardrobe({ name: 'x', data: Buffer.alloc(0) })).rejects.toThrow(/vacía/);
    expect(await service.removeFromWardrobe(added.id)).toBe(true);
    expect(await service.listWardrobe()).toEqual([]);
    expect(await service.removeFromWardrobe(added.id)).toBe(false);
  });

  it('ofrece como candidatos el armario y sus dibujos', async () => {
    const { service } = build({ drawings: true });
    const stored = await service.addToWardrobe({ name: 'Foto', data: PNG });
    const ids = (await service.candidates()).map((item) => item.id);
    expect(ids).toEqual([`wardrobe:${stored.id}`, 'drawing:img1']);
    expect((await service.readCandidate('drawing:img1'))?.label).toContain('gato');
    expect(await service.readCandidate('drawing:nada')).toBeNull();
    expect(await service.readCandidate('basura')).toBeNull();
  });
});

describe('SelfPresentation: foto y banner', () => {
  it('cambia la foto con una imagen suya y lo deja auditado', async () => {
    const { service, setAvatar } = build({ drawings: true });
    const result = await service.setImage('avatar', 'drawing:img1', { actor: 'Neisa', reason: 'me gusta la luna' });
    expect(result).toEqual({ ok: true });
    expect(setAvatar).toHaveBeenCalledTimes(1);
    const audit = env.memory.listAudit(5).find((row) => row.action === 'self.avatar');
    expect(audit?.detail).toMatchObject({ ok: true, reason: 'me gusta la luna' });
  });

  it('respeta el tiempo mínimo entre cambios y avisa cuánto falta', async () => {
    let now = 1_800_000_000_000;
    const { service, setAvatar } = build({ drawings: true, now: () => now });
    expect((await service.setImage('avatar', 'drawing:img1', { actor: 'Neisa' })).ok).toBe(true);
    now += 2 * 3_600_000;
    const early = await service.setImage('avatar', 'drawing:img1', { actor: 'Neisa' });
    expect(early.ok).toBe(false);
    expect(early.waitMinutes).toBe(4 * 60);
    expect(early.error).toContain('240 min');
    expect(setAvatar).toHaveBeenCalledTimes(1);
    now += 5 * 3_600_000;
    expect((await service.setImage('avatar', 'drawing:img1', { actor: 'Neisa' })).ok).toBe(true);
  });

  it('el operador puede forzar el cambio desde el panel', async () => {
    const { service, setAvatar } = build({ drawings: true });
    await service.setImage('avatar', 'drawing:img1', { actor: 'Neisa' });
    expect((await service.setImage('avatar', 'drawing:img1', { actor: 'owner', force: true })).ok).toBe(true);
    expect(setAvatar).toHaveBeenCalledTimes(2);
  });

  it('limita los cambios de imagen por día', async () => {
    let now = 1_800_000_000_000;
    const { service } = build({ drawings: true, now: () => now });
    env.settings.update({ presence: { selfExpression: { minHoursBetweenImageChanges: 0, dailyImageChanges: 2 } } }, 'test');
    expect((await service.setImage('avatar', 'drawing:img1', { actor: 'Neisa' })).ok).toBe(true);
    now += 1000;
    expect((await service.setImage('banner', 'drawing:img1', { actor: 'Neisa' })).ok).toBe(true);
    now += 1000;
    const third = await service.setImage('avatar', 'drawing:img1', { actor: 'Neisa' });
    expect(third.ok).toBe(false);
    expect(third.error).toContain('máximo');
  });

  it('respeta los interruptores del operador', async () => {
    const { service, setBanner } = build({ drawings: true });
    env.settings.update({ presence: { selfExpression: { banner: false } } }, 'test');
    const result = await service.setImage('banner', 'drawing:img1', { actor: 'Neisa' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('desactiv');
    expect(setBanner).not.toHaveBeenCalled();
    env.settings.update({ presence: { selfExpression: { enabled: false } } }, 'test');
    expect((await service.setImage('avatar', 'drawing:img1', { actor: 'Neisa' })).ok).toBe(false);
  });

  it('si Discord rechaza el cambio lo cuenta claro y no gasta el límite', async () => {
    const { service } = build({ drawings: true, rejectAvatar: true });
    const result = await service.setImage('avatar', 'drawing:img1', { actor: 'Neisa' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('too fast');
    expect(service.imageLimit('avatar').allowed).toBe(true);
  });

  it('avisa si la imagen elegida no existe', async () => {
    const { service, setAvatar } = build();
    const result = await service.setImage('avatar', 'wardrobe:nope', { actor: 'Neisa' });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('my_profile');
    expect(setAvatar).not.toHaveBeenCalled();
  });
});

describe('SelfPresentation: estatus', () => {
  it('guarda el estatus elegido en los ajustes y refresca la presencia', () => {
    const { service, refreshPresence } = build();
    const result = service.setStatus(
      { status: 'idle', text: 'con sueño pero feliz', emoji: '😴', activity: 'escuchando lluvia' },
      { actor: 'Neisa' },
    );
    expect(result.ok).toBe(true);
    const presence = env.settings.get().presence;
    expect(presence).toMatchObject({ status: 'idle', customStatus: 'con sueño pero feliz', customEmoji: '😴' });
    // La actividad elegida entra al frente sin borrar la rotación que ya tenía.
    expect(presence.activities[0]).toBe('escuchando lluvia');
    expect(presence.activities.length).toBeGreaterThan(1);
    expect(refreshPresence).toHaveBeenCalledTimes(1);
    expect(env.memory.listAudit(5).some((row) => row.action === 'self.status')).toBe(true);
  });

  it('una frase vacía la quita y un estado inválido se rechaza', () => {
    const { service } = build();
    service.setStatus({ text: 'algo' }, { actor: 'Neisa' });
    service.setStatus({ text: '' }, { actor: 'Neisa' });
    expect(env.settings.get().presence.customStatus).toBe('');
    expect(service.setStatus({ status: 'dormida' as never }, { actor: 'Neisa' }).ok).toBe(false);
    expect(service.setStatus({}, { actor: 'Neisa' }).error).toContain('nada que cambiar');
  });

  it('no deja cambiar el estatus sin parar ni cuando el operador lo apagó', () => {
    const { service } = build();
    for (let index = 0; index < 12; index += 1) {
      expect(service.setStatus({ text: `estado ${index}` }, { actor: 'Neisa' }).ok).toBe(true);
    }
    expect(service.setStatus({ text: 'otro' }, { actor: 'Neisa' }).ok).toBe(false);
    expect(service.setStatus({ text: 'forzado' }, { actor: 'owner', force: true }).ok).toBe(true);
    env.settings.update({ presence: { selfExpression: { status: false } } }, 'test');
    expect(service.setStatus({ text: 'x' }, { actor: 'Neisa' }).error).toContain('desactiv');
  });
});

describe('SelfPresentation: lo que ella sabe de sí', () => {
  it('describe su estatus actual y el último cambio de foto', async () => {
    let now = 1_800_000_000_000;
    const { service } = build({ drawings: true, now: () => now });
    service.setStatus({ status: 'dnd', text: 'dibujando' }, { actor: 'Neisa' });
    await service.setImage('avatar', 'drawing:img1', { actor: 'Neisa', reason: 'quería algo más suave' });
    now += 3 * 3_600_000;
    const note = service.describeSelf();
    expect(note).toContain('estado dnd');
    expect(note).toContain('«dibujando»');
    expect(note).toContain('Cambiaste tu foto de perfil hace 3 h');
    expect(note).toContain('quería algo más suave');
  });

  it('lee su foto y banner actuales con el fetch del usuario', async () => {
    const { service } = build();
    const state = await service.current();
    expect(state.avatarUrl).toBe('https://cdn.invalid/avatar.png');
    expect(state.bannerUrl).toBeNull();
    expect(await service.look()).toEqual({ avatar: null, banner: null, seen: false });
  });
});

describe('SelfPresentation: imagen externa', () => {
  it('aplica como avatar una imagen que le pasan', async () => {
    const { service, setAvatar } = build();
    const result = await service.setImageData('avatar', PNG, 'image/png', { actor: 'test' });
    expect(result.ok).toBe(true);
    expect(setAvatar).toHaveBeenCalledTimes(1);
  });

  it('rechaza datos que no son una imagen válida', async () => {
    const { service } = build();
    const result = await service.setImageData('avatar', Buffer.from('texto'), 'image/png', {
      actor: 'test',
    });
    expect(result.ok).toBe(false);
  });
});
