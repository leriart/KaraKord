import { describe, expect, it } from 'vitest';
import { extractFacts, splitClauses } from '../src/memory/facts.js';

describe('extractFacts', () => {
  it('extrae nombre, gustos y ciudad de una frase compuesta', () => {
    const facts = extractFacts('Me llamo Alex, me gusta el anime y vivo en CDMX');
    expect(facts.map((fact) => [fact.predicate, fact.object])).toEqual(
      expect.arrayContaining([
        ['name', 'Alex'],
        ['likes', 'el anime'],
        ['lives_in', 'CDMX'],
      ]),
    );
  });

  it('separa clausulas con "y" solo cuando empieza otra afirmacion', () => {
    expect(splitClauses('me gusta el anime y el manga')).toEqual(['me gusta el anime y el manga']);
    expect(splitClauses('me llamo Ana y trabajo en Acme')).toEqual(['me llamo Ana', 'trabajo en Acme']);
  });

  it('extrae cumpleaños, edad y mascota', () => {
    const facts = extractFacts('mi cumpleaños es el 5 de mayo, tengo 30 años y mi gato se llama Mochi');
    expect(facts.find((fact) => fact.predicate === 'birthday')?.object).toBe('5 de mayo');
    expect(facts.find((fact) => fact.predicate === 'age')?.object).toBe('30');
    expect(facts.find((fact) => fact.predicate === 'pet_name')?.object).toBe('Mochi');
  });

  it('extrae un recuerdo explicito con alta confianza', () => {
    const facts = extractFacts('recuerda que el server se reinicia los martes');
    expect(facts[0]?.predicate).toBe('note');
    expect(facts[0]?.confidence).toBeGreaterThan(0.9);
  });

  it('no extrae hechos de preguntas', () => {
    expect(extractFacts('¿te gusta el anime?')).toEqual([]);
    expect(extractFacts('¿cómo se llama el perro?')).toEqual([]);
  });

  it('marca caducidad en hechos temporales', () => {
    const now = Date.parse('2026-12-03T10:00:00Z');
    const facts = extractFacts('me gusta el café hoy', now);
    expect(facts[0]?.expiresAt).toBe(now + 24 * 60 * 60 * 1_000);
  });

  it('extrae en ingles', () => {
    const facts = extractFacts('my name is Alex and I live in Berlin');
    expect(facts.map((fact) => fact.predicate)).toEqual(expect.arrayContaining(['name', 'lives_in']));
  });

  it('ignora comandos y textos enormes', () => {
    expect(extractFacts('/recordar algo')).toEqual([]);
    expect(extractFacts('a'.repeat(2_000))).toEqual([]);
  });
});
