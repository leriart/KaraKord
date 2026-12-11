import { describe, expect, it } from 'vitest';
import { pickImageModel } from '../src/actions/imageProviders.js';

describe('elección del modelo de imagen', () => {
  const base = 'google/nano-banana';

  it('usa el modelo configurado para lo general y la ilustración', () => {
    expect(pickImageModel('replicate', 'un castillo al amanecer', base)).toBe(base);
    expect(pickImageModel('replicate', 'una chica anime con espada', base)).toBe(base);
  });

  it('usa FLUX 2 Max cuando piden máxima calidad', () => {
    expect(pickImageModel('replicate', 'retrato hiperrealista 4k', base)).toBe(
      'black-forest-labs/flux-3.1-image',
    );
  });

  it('ya no enruta a modelos NSFW', () => {
    expect(pickImageModel('replicate', 'anime nsfw', base)).toBe(base);
  });

  it('en otros proveedores respeta el modelo del panel', () => {
    expect(pickImageModel('aihorde', 'anime nsfw', 'Juggernaut XL')).toBe('Juggernaut XL');
  });
});
