import { describe, expect, it } from 'vitest';
import {
  formatAge,
  formatCallMemory,
  formatEpisodes,
  formatRecentChannels,
  rankFacts,
  type CallMemoryChannel,
  type CallMemoryEpisode,
  type CallMemoryFact,
  type CallMemoryInput,
  type CallMemoryMessage,
} from '../src/voice/callMemory.js';

/** Reloj fijo: 11 de diciembre de 2026, 12:00 UTC. */
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const CHANNELS: CallMemoryChannel[] = [
  { id: 'c-general', name: 'general' },
  { id: 'c-offtopic', name: 'off-topic' },
  { id: 'c-memes', name: 'memes' },
];

function message(overrides: Partial<CallMemoryMessage> & { id: string; channelId: string; createdAt: number }): CallMemoryMessage {
  return {
    userId: 'u-ana',
    authorName: 'Ana',
    role: 'user',
    content: 'hola',
    surface: 'text',
    ...overrides,
  };
}

function input(overrides: Partial<CallMemoryInput> = {}): CallMemoryInput {
  return {
    messages: [],
    channels: CHANNELS,
    now: NOW,
    ...overrides,
  };
}

function sectionLines(block: string): string[] {
  return block.split('\n');
}

function expectClean(block: string): void {
  expect(block).not.toContain('\n\n\n');
  expect(block.endsWith('\n')).toBe(false);
  expect(block.startsWith('\n')).toBe(false);
}

describe('formatRecentChannels', () => {
  it('agrupa por canal, ordena por actividad y limita canales y mensajes', () => {
    const messages: CallMemoryMessage[] = [];
    for (let i = 1; i <= 6; i += 1) {
      messages.push(message({ id: `g${i}`, channelId: 'c-general', createdAt: NOW - i * MINUTE, content: `mensaje ${i}` }));
    }
    messages.push(
      message({ id: 'o2', channelId: 'c-offtopic', createdAt: NOW - 20 * MINUTE, content: 'veinte' }),
      message({ id: 'o1', channelId: 'c-offtopic', createdAt: NOW - 30 * MINUTE, content: 'treinta' }),
      message({ id: 'm1', channelId: 'c-memes', createdAt: NOW - 45 * MINUTE, content: 'viejito' }),
    );

    const block = formatRecentChannels(input({ messages, perChannel: 2, maxChannels: 2 }));

    expect(block.startsWith('Lo que se habló hace poco en los canales de texto')).toBe(true);
    expect(block.indexOf('#general:')).toBeLessThan(block.indexOf('#off-topic:'));
    expect(block).not.toContain('#memes:');
    expect(block).toContain('- [hace 1 min] Ana: mensaje 1');
    expect(block).toContain('- [hace 2 min] Ana: mensaje 2');
    expect(block).not.toContain('mensaje 3');
    // Dentro de un canal manda el orden cronológico ascendente.
    expect(block.indexOf('treinta')).toBeLessThan(block.indexOf('veinte'));
    expect(block).toContain('[hace 30 min]');
    expectClean(block);
  });

  it('excluye el canal de voz, lo no visible, otras superficies y roles raros', () => {
    const messages: CallMemoryMessage[] = [
      message({ id: 'ok', channelId: 'c-general', createdAt: NOW - MINUTE, content: 'esto sí entra' }),
      message({ id: 'voz', channelId: 'vc-actual', createdAt: NOW - MINUTE, content: 'esto no' }),
      message({ id: 'oculto', channelId: 'c-secreto', createdAt: NOW - MINUTE, content: 'canal privado' }),
      message({ id: 'surf-voz', channelId: 'c-general', createdAt: NOW - MINUTE, content: 'dicho en voz', surface: 'voice' }),
      message({ id: 'surf-dm', channelId: 'c-general', createdAt: NOW - MINUTE, content: 'dicho por MD', surface: 'dm' }),
      message({ id: 'rol', channelId: 'c-general', createdAt: NOW - MINUTE, content: 'rol desconocido', role: 'system' as CallMemoryMessage['role'] }),
      message({ id: 'vacio', channelId: 'c-general', createdAt: NOW - MINUTE, content: '   ' }),
      message({ id: 'sin-surf', channelId: 'c-general', createdAt: NOW - 3 * MINUTE, content: 'sin superficie', surface: undefined }),
    ];

    const block = formatRecentChannels(
      input({
        messages,
        excludeChannelId: 'vc-actual',
        visibleChannelIds: new Set(['c-general', 'vc-actual']),
      }),
    );

    expect(block).toContain('esto sí entra');
    expect(block).toContain('sin superficie');
    expect(block).not.toContain('esto no');
    expect(block).not.toContain('canal privado');
    expect(block).not.toContain('dicho en voz');
    expect(block).not.toContain('dicho por MD');
    expect(block).not.toContain('rol desconocido');
    expectClean(block);
  });

  it('recorta mensajes largos y respeta el tope de caracteres sin partir palabras', () => {
    const content = Array.from({ length: 60 }, (_, i) => `palabra${i % 7}`).join(' ');
    const messages = [
      message({ id: 'largo', channelId: 'c-general', createdAt: NOW - 5 * MINUTE, content }),
    ];

    const block = formatRecentChannels(input({ messages, maxChars: 700 }));
    const limit = Math.round(700 * 0.55);

    expect(block.length).toBeLessThanOrEqual(limit);
    expect(block).toContain('…');
    const body = sectionLines(block)[2] ?? '';
    const said = (body.split(': ').slice(1).join(': ') ?? '').replace(/…$/u, '');
    const allowed = new Set(content.split(' '));
    for (const word of said.split(' ')) expect(allowed.has(word)).toBe(true);
    expect(said.length).toBeLessThanOrEqual(180);
    expectClean(block);
  });

  it('no inventa canales sin nombre y usa `canal` sin exponer el id', () => {
    const block = formatRecentChannels(
      input({
        channels: [],
        messages: [
          message({ id: 'a', channelId: 'ch-123', createdAt: NOW - MINUTE, content: 'uno' }),
          message({ id: 'b', channelId: 'ch-123', createdAt: NOW - 2 * MINUTE, content: 'dos' }),
        ],
      }),
    );

    expect(block).toContain('#canal:');
    expect(block).not.toContain('ch-123');
    expect(sectionLines(block).filter((line) => line === '#canal:')).toHaveLength(1);
    expectClean(block);
  });

  it('descarta canales ya listados con nombre en blanco', () => {
    const block = formatRecentChannels(
      input({
        channels: [{ id: 'c-x', name: '   ' }],
        messages: [message({ id: 'x', channelId: 'c-x', createdAt: NOW, content: 'sin nombre' })],
      }),
    );

    expect(block).toBe('');
  });
});

describe('formatAge', () => {
  it('cubre los cinco tramos', () => {
    expect(formatAge(0)).toBe('ahora');
    expect(formatAge(59_000)).toBe('ahora');
    expect(formatAge(MINUTE)).toBe('hace 1 min');
    expect(formatAge(59 * MINUTE)).toBe('hace 59 min');
    expect(formatAge(HOUR)).toBe('hace 1 h');
    expect(formatAge(23 * HOUR)).toBe('hace 23 h');
    expect(formatAge(24 * HOUR)).toBe('ayer');
    expect(formatAge(47 * HOUR)).toBe('ayer');
    expect(formatAge(48 * HOUR)).toBe('hace 2 d');
    expect(formatAge(72 * HOUR)).toBe('hace 3 d');
  });

  it('trata negativos y valores no finitos como ahora', () => {
    expect(formatAge(-1)).toBe('ahora');
    expect(formatAge(Number.NaN)).toBe('ahora');
    expect(formatAge(Number.POSITIVE_INFINITY)).toBe('ahora');
  });
});

describe('formatEpisodes', () => {
  it('filtra por visibilidad, ordena por día, limita y recorta', () => {
    const longSummary = Array.from({ length: 80 }, () => 'resumen').join(' ');
    const episodes: CallMemoryEpisode[] = [
      { day: '2026-12-10', summary: 'charla del diez', channelId: 'c-general' },
      { day: '2026-12-11', summary: 'secreto', channelId: 'c-oculto' },
      { day: '2026-12-09', summary: longSummary },
      {
        day: '2026-12-08',
        summary: 'con ideas',
        insights: ['primera', 'segunda', 'tercera'],
        channelId: 'c-offtopic',
      },
    ];

    const block = formatEpisodes({
      episodes,
      visibleChannelIds: new Set(['c-general', 'c-offtopic']),
      maxEpisodes: 3,
    });
    const lines = sectionLines(block);

    expect(lines[0]).toBe('Resumen de los últimos días en el servidor:');
    expect(lines[1]).toBe('- 2026-12-10: charla del diez');
    expect(lines[2]).toContain('- 2026-12-09: resumen');
    expect(lines[3]).toContain('- 2026-12-08: con ideas · primera · segunda');
    expect(block).not.toContain('secreto');
    expect(block).not.toContain('tercera');
    expect(block).not.toContain('2026-12-07');
    const longPart = (lines[2] ?? '').replace('- 2026-12-09: ', '');
    expect(longPart.endsWith('…')).toBe(true);
    expect(longPart.length).toBeLessThanOrEqual(320);
    expect(block.length).toBeLessThanOrEqual(1_200);
    expectClean(block);
  });

  it('devuelve vacío sin episodios o con límite cero', () => {
    expect(formatEpisodes({ episodes: [] })).toBe('');
    expect(formatEpisodes({ episodes: [{ day: '2026-12-10', summary: 'algo' }], maxEpisodes: 0 })).toBe('');
    expect(formatEpisodes({ episodes: [{ day: '2026-12-10', summary: '   ' }] })).toBe('');
  });
});

describe('rankFacts', () => {
  const facts: CallMemoryFact[] = [
    { text: 'El servidor cumplió años en marzo' },
    { text: 'El torneo de ajedrez empieza el viernes', channelId: 'c-general' },
    { text: 'Los jugadores nuevos se presentan', channelId: 'c-offtopic' },
    { text: 'Un secreto privado del staff', channelId: 'c-oculto' },
  ];

  it('pone primero el hecho que comparte palabras con la consulta', () => {
    const block = rankFacts({
      facts,
      query: '¿Cómo va el torneo de ajedrez?',
      visibleChannelIds: new Set(['c-general', 'c-offtopic']),
    });
    const lines = sectionLines(block);

    expect(lines[0]).toBe('Datos que recuerdo del servidor:');
    expect(lines[1]).toContain('torneo de ajedrez');
    expect(block).not.toContain('secreto');
  });

  it('puntúa prefijos de 5+ letras por debajo de la palabra completa', () => {
    const block = rankFacts({
      facts: [facts[1] as CallMemoryFact, facts[2] as CallMemoryFact],
      query: 'torneo jugadores',
      visibleChannelIds: new Set(['c-general', 'c-offtopic']),
    });
    const lines = sectionLines(block);

    expect(lines[1]).toContain('torneo de ajedrez');
    expect(lines[2]).toContain('jugadores');

    const prefixed = rankFacts({
      facts: [facts[0] as CallMemoryFact, facts[2] as CallMemoryFact],
      query: 'jugador',
    });
    expect(sectionLines(prefixed)[1]).toContain('jugadores');
  });

  it('conserva el orden original si la consulta no tiene tokens útiles', () => {
    const block = rankFacts({ facts, query: 'de la y o el' });
    const lines = sectionLines(block);

    expect(lines[1]).toContain('cumplió años');
    expect(lines[2]).toContain('torneo');
    expect(lines[3]).toContain('jugadores');
    expect(lines[4]).toContain('secreto');
  });

  it('respeta maxFacts y recorta textos largos', () => {
    const long = { text: Array.from({ length: 80 }, () => 'dato').join(' ') };
    const block = rankFacts({
      facts: [long, { text: 'segundo dato' }, { text: 'tercer dato' }],
      maxFacts: 2,
    });
    const lines = sectionLines(block);

    expect(lines).toHaveLength(3);
    expect(lines[1]?.endsWith('…')).toBe(true);
    expect(((lines[1] ?? '').replace('- ', '')).length).toBeLessThanOrEqual(200);
    expect(block.length).toBeLessThanOrEqual(900);
    expect(rankFacts({ facts, maxFacts: 0 })).toBe('');
    expect(rankFacts({ facts: [] })).toBe('');
    expectClean(block);
  });
});

describe('formatCallMemory', () => {
  it('devuelve vacío cuando no hay ninguna sección', () => {
    expect(formatCallMemory({ messages: [], channels: [] })).toBe('');
    expect(formatCallMemory({ messages: [], channels: [], episodes: [], facts: [] })).toBe('');
  });

  it('incluye solo la sección que tiene contenido', () => {
    const block = formatCallMemory({
      messages: [],
      channels: [],
      facts: [{ text: 'El servidor tiene un canal de música' }],
    });

    expect(block).toBe('Datos que recuerdo del servidor:\n- El servidor tiene un canal de música');
    expect(block).not.toContain('Resumen de los últimos días');
  });

  it('ordena las secciones y respeta maxChars por líneas completas', () => {
    const messages = [
      message({ id: 'm1', channelId: 'c-general', createdAt: NOW - 4 * MINUTE, content: 'charla reciente' }),
    ];
    const episodes: CallMemoryEpisode[] = [
      { day: '2026-12-10', summary: 'resumen del servidor' },
    ];
    const facts: CallMemoryFact[] = [
      { text: Array.from({ length: 20 }, () => 'hecho').join(' ') },
      { text: Array.from({ length: 20 }, () => 'otro').join(' ') },
    ];

    const full = formatCallMemory({ messages, channels: CHANNELS, episodes, facts, now: NOW });
    expect(full.indexOf('Lo que se habló')).toBe(0);
    expect(full.indexOf('Resumen de los últimos días')).toBeLessThan(full.indexOf('Datos que recuerdo'));
    expectClean(full);

    const capped = formatCallMemory({
      messages,
      channels: CHANNELS,
      episodes,
      facts,
      now: NOW,
      maxChars: 240,
    });
    expect(capped.length).toBeLessThanOrEqual(240);
    expect(capped.endsWith('\n')).toBe(false);
    expectClean(capped);

    for (const line of sectionLines(capped).filter(Boolean)) {
      expect(line.startsWith('- ') || line.endsWith(':')).toBe(true);
    }
    // No deja un encabezado colgando sin sus líneas.
    expect(sectionLines(capped).at(-1)?.endsWith(':')).toBe(false);
  });

  it('mantiene las invariantes de formato con entradas mezcladas', () => {
    const block = formatCallMemory({
      messages: [
        message({ id: 'm1', channelId: 'c-general', createdAt: NOW - MINUTE, content: 'uno' }),
        message({ id: 'm2', channelId: 'c-general', createdAt: NOW - 2 * MINUTE, content: 'dos' }),
        message({ id: 'm3', channelId: 'c-offtopic', createdAt: NOW - 3 * MINUTE, content: 'tres' }),
      ],
      channels: CHANNELS,
      episodes: [
        { day: '2026-12-10', summary: 'ayer pasó algo', insights: ['detalle'] },
        { day: '2026-12-09', summary: 'antes pasó otra cosa' },
      ],
      facts: [{ text: 'Dato uno' }, { text: 'Dato dos', channelId: 'c-memes' }],
      now: NOW,
    });

    expect(block).toContain('#general:');
    expect(block).toContain('Resumen de los últimos días en el servidor:');
    expect(block).toContain('Datos que recuerdo del servidor:');
    expectClean(block);
  });
});
