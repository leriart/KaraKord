import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import {
  SelfMemory,
  extractSelfStatements,
  selfScope,
} from '../src/human/selfMemory.js';

let env: TestEnv;

beforeEach(() => {
  env = createTestEnv();
});

afterEach(() => {
  env?.cleanup();
});

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const DAY = 86_400_000;

function kinds(text: string): string[] {
  return extractSelfStatements(text).map((item) => item.kind);
}

describe('selfScope', () => {
  it('usa el servidor o el MD y devuelve vacío sin datos', () => {
    expect(selfScope({ guildId: 'g1' })).toBe('g1');
    expect(selfScope({ guildId: '  g1  ' })).toBe('g1');
    expect(selfScope({ guildId: 'g1', isDm: true, userId: 'u1' })).toBe('g1');
    expect(selfScope({ isDm: true, userId: 'u1' })).toBe('dm:u1');
    expect(selfScope({ isDm: true })).toBe('');
    expect(selfScope({ userId: 'u1' })).toBe('');
    expect(selfScope({})).toBe('');
  });
});

describe('extractSelfStatements: positivos', () => {
  it('extrae gustos y favoritos', () => {
    const cases: Array<[string, string]> = [
      ['Me encanta la música indie', 'música indie'],
      ['prefiero el café solo', 'café solo'],
      ['mi comida favorita es la pizza', 'pizza'],
      ['soy fan de los videojuegos', 'videojuegos'],
      ['I love rainy days', 'rainy days'],
      ['me gustan las series cortas', 'series cortas'],
    ];
    for (const [text, topic] of cases) {
      const [statement] = extractSelfStatements(text);
      expect(statement?.kind, text).toBe('preference');
      expect(statement?.topic, text).toBe(topic);
    }
  });

  it('extrae disgustos', () => {
    const cases: Array<[string, string]> = [
      ['no me gusta el ruido', 'ruido'],
      ['odio las mentiras', 'mentiras'],
      ['no soporto las colas', 'colas'],
      ['me aburre el fútbol', 'fútbol'],
      ['I hate traffic', 'traffic'],
    ];
    for (const [text, topic] of cases) {
      const [statement] = extractSelfStatements(text);
      expect(statement?.kind, text).toBe('dislike');
      expect(statement?.topic, text).toBe(topic);
    }
  });

  it('extrae promesas con caducidad de 7 días', () => {
    const cases: Array<[string, string]> = [
      ['te prometo que mañana te paso el dibujo', 'mañana te paso el dibujo'],
      ['luego te cuento la idea', 'idea'],
      ['te aviso cuando termine', 'termine'],
      ['te debo una respuesta', 'respuesta'],
    ];
    for (const [text, topic] of cases) {
      const [statement] = extractSelfStatements(text);
      expect(statement?.kind, text).toBe('promise');
      expect(statement?.topic, text).toBe(topic);
      expect(statement?.ttlMs, text).toBe(7 * DAY);
    }
  });

  it('extrae planes con caducidad de 3 días', () => {
    const cases: Array<[string, string]> = [
      ['voy a dibujar algo esta noche', 'dibujar algo esta noche'],
      ['pienso escuchar música', 'escuchar música'],
      ['tengo ganas de escribir', 'escribir'],
    ];
    for (const [text, topic] of cases) {
      const [statement] = extractSelfStatements(text);
      expect(statement?.kind, text).toBe('plan');
      expect(statement?.topic, text).toBe(topic);
      expect(statement?.ttlMs, text).toBe(3 * DAY);
    }
  });

  it('extrae rasgos de carácter cortos', () => {
    const cases: Array<[string, string]> = [
      ['soy muy curiosa', 'curiosa'],
      ['no soy de hablar mucho', 'hablar mucho'],
      ['siempre hago preguntas raras', 'preguntas raras'],
      ['nunca hago promesas vacías', 'promesas vacías'],
    ];
    for (const [text, topic] of cases) {
      const [statement] = extractSelfStatements(text);
      expect(statement?.kind, text).toBe('trait');
      expect(statement?.topic, text).toBe(topic);
    }
  });

  it('separa varias ideas en un mismo mensaje y limita a 4', () => {
    const text =
      'me gusta el café, me gusta el té, me gusta el cine, me gusta el mar, me gusta el sol';
    const statements = extractSelfStatements(text);
    expect(statements).toHaveLength(4);
    expect(statements.map((statement) => statement.topic)).toEqual([
      'café',
      'té',
      'cine',
      'mar',
    ]);
  });

  it('limpia menciones, enlaces e IDs antes de guardar el tema', () => {
    const [statement] = extractSelfStatements(
      'me gusta la música <@123456789012345678> https://example.com/123456789012345678',
    );
    expect(statement?.topic).toBe('música');
    expect(statement?.text).not.toContain('<@');
    expect(statement?.text).not.toMatch(/https?:\/\//);
    expect(statement?.text).not.toMatch(/\d{17,20}/);
  });
});

describe('extractSelfStatements: descartes', () => {
  it('no extrae preguntas ni condicionales', () => {
    for (const text of [
      '¿me gusta la música?',
      'si me gusta el café, lo tomo',
      'ojalá me gustara el café',
      'me gustaría viajar',
    ]) {
      expect(kinds(text), text).toEqual([]);
    }
  });

  it('no extrae citas de otras personas ni frases sobre el interlocutor', () => {
    for (const text of [
      'dijiste que me gusta el café',
      'él dice que le gusta el café',
      'te gusta la música',
      'eres muy graciosa',
    ]) {
      expect(kinds(text), text).toEqual([]);
    }
  });

  it('descarta temas sensibles', () => {
    for (const text of [
      'me gusta la política',
      'prefiero la religión católica',
      'me encanta hablar de salud',
      'soy fan de las inversiones',
      'no me gusta la ley electoral',
    ]) {
      expect(kinds(text), text).toEqual([]);
    }
  });

  it('descarta experiencias humanas que el bot no tiene', () => {
    for (const text of [
      'me gusta comer pizza',
      'voy a dormir en mi cama',
      'me gusta mi familia',
      'te prometo que voy a ir al médico',
      'soy muy alta',
      'tengo 25 años',
    ]) {
      expect(kinds(text), text).toEqual([]);
    }
  });

  it('reconoce experiencias humanas con acentos al final de palabra', () => {
    for (const text of [
      'me gusta lo que comí ayer',
      'prefiero lo que desayuné',
      'me encanta lo que cené',
      'me gusta cuando dormí bien',
    ]) {
      expect(kinds(text), text).toEqual([]);
    }
  });

  it('no guarda frases sin tema válido', () => {
    expect(kinds('me gusta')).toEqual([]);
    expect(kinds('me gusta a')).toEqual([]);
    expect(kinds('soy de México')).toEqual([]);
    expect(kinds('pienso que es genial')).toEqual([]);
  });
});

describe('SelfMemory: persistencia', () => {
  it('ignora texto o ámbito vacíos', () => {
    const memory = new SelfMemory(env.db);
    expect(memory.record({ scope: '', text: 'me gusta el café' }, T0)).toEqual([]);
    expect(memory.record({ scope: 'g1', text: '   ' }, T0)).toEqual([]);
    expect(memory.list('g1', {}, T0)).toEqual([]);
  });

  it('hace UPSERT por ámbito, tipo y tema', () => {
    const memory = new SelfMemory(env.db);
    const [first] = memory.record({ scope: 'g1', text: 'me gusta el café' }, T0);
    const [second] = memory.record({ scope: 'g1', text: 'me encanta el café' }, T0 + 1_000);
    expect(first?.id).toBeDefined();
    expect(second?.id).toBe(first?.id);
    const list = memory.list('g1', {}, T0 + 2_000);
    expect(list).toHaveLength(1);
    expect(list[0].text).toBe('me encanta el café');
    expect(list[0].createdAt).toBe(T0 + 1_000);
  });

  it('un gusto y un disgusto del mismo tema no coexisten', () => {
    const memory = new SelfMemory(env.db);
    memory.record({ scope: 'g1', text: 'me gusta el café' }, T0);
    memory.record({ scope: 'g1', text: 'no me gusta el café' }, T0 + 1_000);
    let list = memory.list('g1', {}, T0 + 2_000);
    expect(list.map((statement) => statement.kind)).toEqual(['dislike']);

    memory.record({ scope: 'g1', text: 'me gusta el café' }, T0 + 3_000);
    list = memory.list('g1', {}, T0 + 4_000);
    expect(list.map((statement) => statement.kind)).toEqual(['preference']);
  });

  it('las promesas caducan y prune las borra', () => {
    const memory = new SelfMemory(env.db);
    memory.record({ scope: 'g1', text: 'te prometo que te paso el dibujo' }, T0);
    expect(memory.list('g1', {}, T0 + DAY)).toHaveLength(1);
    expect(memory.list('g1', {}, T0 + 8 * DAY)).toHaveLength(0);
    expect(memory.relevant('g1', 'dibujo', 4, T0 + 8 * DAY)).toEqual([]);
    expect(memory.prune(T0 + 8 * DAY)).toBe(1);
    expect(memory.prune(T0 + 8 * DAY)).toBe(0);
  });

  it('prune deja como máximo 200 por ámbito y quita las más antiguas', () => {
    const memory = new SelfMemory(env.db);
    for (let index = 0; index < 205; index += 1) {
      memory.record({ scope: 'g1', text: `me gusta el tema ${index}` }, T0);
    }
    expect(memory.prune(T0)).toBe(5);
    const list = memory.list('g1', { limit: 200 }, T0);
    expect(list).toHaveLength(200);
    const texts = list.map((statement) => statement.text);
    expect(texts).toContain('me gusta el tema 204');
    expect(texts).not.toContain('me gusta el tema 0');
  });

  it('aísla por completo servidores y MD', () => {
    const memory = new SelfMemory(env.db);
    memory.record({ scope: 'gA', text: 'me gusta la música' }, T0);
    memory.record({ scope: 'gB', text: 'me gusta el cine' }, T0);
    memory.record({ scope: 'dm:u1', text: 'me gusta la lluvia' }, T0);
    memory.record({ scope: 'dm:u2', text: 'me gusta el mar' }, T0);

    expect(memory.list('gA', {}, T0).map((statement) => statement.text)).toEqual([
      'me gusta la música',
    ]);
    expect(memory.list('gB', {}, T0).map((statement) => statement.text)).toEqual([
      'me gusta el cine',
    ]);
    expect(memory.list('dm:u1', {}, T0).map((statement) => statement.text)).toEqual([
      'me gusta la lluvia',
    ]);
    expect(memory.list('dm:u2', {}, T0).map((statement) => statement.text)).toEqual([
      'me gusta el mar',
    ]);

    expect(memory.describe('gA', 'música', 4, T0)).toContain('música');
    expect(memory.describe('gA', 'música', 4, T0)).not.toContain('cine');
    expect(memory.describe('dm:u1', 'música', 4, T0)).toBe('');
    expect(memory.describe('dm:u1', 'lluvia', 4, T0)).toContain('lluvia');
    expect(memory.describe('dm:u1', 'lluvia', 4, T0)).not.toContain('música');
  });

  it('olvida un ámbito sin tocar los demás', () => {
    const memory = new SelfMemory(env.db);
    memory.record({ scope: 'gA', text: 'me gusta la música' }, T0);
    memory.record({ scope: 'gB', text: 'me gusta el cine' }, T0);
    expect(memory.forgetScope('gA')).toBe(1);
    expect(memory.forgetScope('gA')).toBe(0);
    expect(memory.list('gA', {}, T0)).toEqual([]);
    expect(memory.list('gB', {}, T0)).toHaveLength(1);
    expect(memory.forgetScope('')).toBe(0);
  });
});

describe('SelfMemory: relevancia y descripción', () => {
  it('devuelve lo que comparte palabras y las promesas pendientes', () => {
    const memory = new SelfMemory(env.db);
    memory.record({ scope: 'g1', text: 'me gusta la música indie' }, T0);
    memory.record({ scope: 'g1', text: 'me gusta el deporte' }, T0 + 1_000);
    memory.record({ scope: 'g1', text: 'te prometo que te paso la lista' }, T0 + 2_000);

    const relevant = memory.relevant('g1', 'me encanta la música', 4, T0 + 3_000);
    expect(relevant.map((statement) => statement.text)).toContain('me gusta la música indie');
    expect(relevant.map((statement) => statement.text)).not.toContain('me gusta el deporte');
    expect(relevant.map((statement) => statement.text)).toContain(
      'te prometo que te paso la lista',
    );

    const unrelated = memory.relevant('g1', 'nada que ver', 4, T0 + 3_000);
    expect(unrelated.map((statement) => statement.kind)).toEqual(['promise']);
  });

  it('describe devuelve vacío sin coincidencias y respeta el máximo', () => {
    const memory = new SelfMemory(env.db);
    memory.record({ scope: 'g1', text: 'me gusta la música' }, T0);
    expect(memory.describe('g1', 'deportes', 4, T0)).toBe('');

    for (let index = 0; index < 4; index += 1) {
      memory.record(
        {
          scope: 'g2',
          text: `me gusta la música ${index} ${'palabra '.repeat(20)}`,
        },
        T0 + index,
      );
    }
    const block = memory.describe('g2', 'música', 4, T0 + 10);
    expect(block.startsWith('[Lo que tú misma dijiste antes]')).toBe(true);
    expect(block).toContain('Sé coherente con esto');
    expect(block).toContain('Gusto');
    expect(block.length).toBeLessThanOrEqual(500);
  });

  it('describe incluye promesas con su etiqueta', () => {
    const memory = new SelfMemory(env.db);
    memory.record({ scope: 'g1', text: 'te prometo que te paso el dibujo' }, T0);
    const block = memory.describe('g1', 'dibujo', 4, T0 + 1_000);
    expect(block).toContain('Promesa pendiente');
    expect(block).toContain('te prometo que te paso el dibujo');
  });
});
