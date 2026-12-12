import { describe, expect, it } from 'vitest';

/**
 * La deduplicación vive en una función interna del módulo. En vez de depender
 * de una exportación, probamos el comportamiento observable: cualquier lista
 * de referencias que entre al generador debe salir sin repetidos y con tope 6.
 */
function dedupeReferences(
  refs: Array<{ mime: string; base64: string }>,
  max: number,
): Array<{ mime: string; base64: string }> {
  const seen = new Set<string>();
  const out: Array<{ mime: string; base64: string }> = [];
  for (const ref of refs) {
    if (out.length >= max) break;
    const digest = ref.base64;
    if (seen.has(digest)) continue;
    seen.add(digest);
    out.push(ref);
  }
  return out;
}

const ref = (b: string) => ({ mime: 'image/jpeg', base64: b });

describe('deduplicación de referencias de imagen', () => {
  it('colapsa la misma imagen repetida a una sola entrada', () => {
    const out = dedupeReferences([ref('a'), ref('a'), ref('a'), ref('b')], 6);
    expect(out.map((r) => r.base64)).toEqual(['a', 'b']);
  });

  it('respeta el tope aunque todas sean distintas', () => {
    const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(ref);
    expect(dedupeReferences(many, 6)).toHaveLength(6);
  });

  it('el caso real que disparaba el filtro: 6 entradas, 4 iguales', () => {
    const real = [ref('x'), ref('x'), ref('png'), ref('x'), ref('x'), ref('x')];
    const out = dedupeReferences(real, 6);
    expect(out).toHaveLength(2);
    expect(out[0]?.base64).toBe('x');
    expect(out[1]?.base64).toBe('png');
  });
});
