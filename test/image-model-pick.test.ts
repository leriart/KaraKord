import { describe, expect, it } from 'vitest';
import { pickImageModel } from '../src/actions/imageProviders.js';

describe('elección del mejor modelo de imagen', () => {
  const base = 'black-forest-labs/flux-1.1-pro';
  it('usa FLUX para lo general', () => {
    expect(pickImageModel('replicate', 'un castillo al amanecer', base)).toBe(base);
  });
  it('usa Anything para anime', () => {
    expect(pickImageModel('replicate', 'una chica anime con espada', base)).toBe('cjwbw/anything-v4.0');
  });
  it('usa Realistic Vision para NSFW fotorrealista', () => {
    expect(pickImageModel('replicate', 'retrato sensual con lenceria', base)).toBe(
      'lucataco/realistic-vision-v5.1',
    );
  });
  it('usa Proteus para anime NSFW', () => {
    expect(pickImageModel('replicate', 'anime nsfw', base)).toBe('datacte/proteus-v0.3');
  });
  it('usa FLUX 2 Max cuando piden máxima calidad', () => {
    expect(pickImageModel('replicate', 'retrato hiperrealista 4k', base)).toBe(
      'black-forest-labs/flux-2-max',
    );
  });
  it('en otros proveedores respeta el modelo del panel', () => {
    expect(pickImageModel('aihorde', 'anime nsfw', 'Juggernaut XL')).toBe('Juggernaut XL');
  });
  it('el flag NSFW explícito manda aunque el prompt no lo diga', () => {
    expect(pickImageModel('replicate', 'un retrato de una chica anime', base, true)).toBe(
      'datacte/proteus-v0.3',
    );
    expect(pickImageModel('replicate', 'un retrato de una mujer', base, true)).toBe(
      'lucataco/realistic-vision-v5.1',
    );
  });
});
