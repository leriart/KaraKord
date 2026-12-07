import { describe, expect, it } from 'vitest';
import { parseLlmFacts } from '../src/handlers/messageCreate.js';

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
