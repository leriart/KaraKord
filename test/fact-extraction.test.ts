import { describe, expect, it } from 'vitest';
import { parseLlmFacts } from '../src/handlers/messageCreate.js';
import { extractFacts } from '../src/memory/facts.js';

describe('extracción de hechos con IA', () => {
  it('normaliza alias y descarta predicados inválidos', () => {
    const facts = parseLlmFacts(
      JSON.stringify([
        { predicate: 'city', object: 'CDMX' },
        { predicate: 'work', object: 'enfermero' },
        { predicate: 'like', object: 'rock' },
        { predicate: 'inventado', object: 'nada' },
      ]),
    );
    expect(facts.map((fact) => [fact.predicate, fact.object])).toEqual([
      ['lives_in', 'CDMX'],
      ['works_as', 'enfermero'],
      ['likes', 'rock'],
    ]);
  });
});

describe('extracción de hechos por reglas', () => {
  it('guarda un disgusto como disgusto y nunca como gusto', () => {
    const facts = extractFacts('no me gusta el ruido');
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ predicate: 'dislikes', object: 'el ruido' });
    expect(facts.some((fact) => fact.predicate === 'likes')).toBe(false);
  });

  it('no guarda hipótesis, deseos ni condicionales', () => {
    expect(extractFacts('si me llamara Ana')).toEqual([]);
    expect(extractFacts('ojalá viviera en Madrid')).toEqual([]);
    expect(extractFacts('me gustaría vivir en Marte')).toEqual([]);
    expect(extractFacts('si me gusta el rock, te aviso')).toEqual([]);
    // La frontera de palabra es Unicode: las formas acentuadas al final
    // («ojalá», «quizá») no deben colarse como afirmaciones.
    expect(extractFacts('ojalá me gusta el rock')).toEqual([]);
    expect(extractFacts('quizá me gusta el rock')).toEqual([]);
  });

  it('no guarda citas de otra persona', () => {
    expect(extractFacts('él dijo que se llama Ana')).toEqual([]);
    expect(extractFacts('Ana dice que le gusta el anime')).toEqual([]);
    expect(extractFacts('Sam contó que vive en Lima')).toEqual([]);
    expect(extractFacts('Sam comentó que vive en Lima')).toEqual([]);
  });

  it('no guarda preguntas', () => {
    expect(extractFacts('¿me llamo Ana?')).toEqual([]);
    expect(extractFacts('me gusta el rock?')).toEqual([]);
    expect(extractFacts('¿vivo en Madrid?')).toEqual([]);
    expect(extractFacts('¿qué me gusta?')).toEqual([]);
  });

  it('conserva la afirmación cuando la pregunta va en otra cláusula', () => {
    const facts = extractFacts('me llamo Alex, ¿y tú?');
    expect(facts.some((fact) => fact.predicate === 'name' && fact.object === 'Alex')).toBe(true);
  });

  it('no guarda bromas obvias', () => {
    expect(extractFacts('me llamo Batman jaja')).toEqual([]);
    expect(extractFacts('vivo en la Luna 🤣')).toEqual([]);
  });
});
