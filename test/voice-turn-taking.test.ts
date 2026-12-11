import { describe, expect, it } from 'vitest';
import { planVoiceFloor, shouldSkipChainedReply, type FloorInput } from '../src/voice/turnTaking.js';

const BASE: FloorInput = {
  now: 1_760_000_000_000,
  addressed: false,
  respondToAll: false,
  soloCall: false,
  kind: 'statement',
  backchannel: false,
  activeSpeakers: 0,
  msSinceHumanSpeech: 2_000,
  msSinceBotSpeech: 10_000,
  recentHumanTurns: 1,
  groupSize: 2,
};

function plan(overrides: Partial<FloorInput> = {}) {
  return planVoiceFloor({ ...BASE, ...overrides });
}

describe('planVoiceFloor: muletillas', () => {
  it('descarta un backchannel que no va dirigido a KaraKord', () => {
    const decision = plan({ backchannel: true, kind: 'backchannel', soloCall: true });
    expect(decision.action).toBe('skip');
    expect(decision.reason).toMatch(/muletilla/i);
    expect(decision.waitMs).toBeUndefined();
  });

  it('deja pasar un backchannel dirigido si ya hay silencio', () => {
    const decision = plan({ backchannel: true, addressed: true, kind: 'backchannel' });
    expect(decision.action).toBe('speak');
  });

  it('el skip de la muletilla gana sobre los hablantes activos', () => {
    const decision = plan({ backchannel: true, activeSpeakers: 2 });
    expect(decision.action).toBe('skip');
  });
});

describe('planVoiceFloor: hablantes activos', () => {
  it('espera un rechequeo corto mientras habla otro humano', () => {
    const decision = plan({ activeSpeakers: 2, msSinceHumanSpeech: 5_000 });
    expect(decision.action).toBe('wait');
    expect(decision.waitMs).toBeGreaterThanOrEqual(250);
    expect(decision.waitMs).toBeLessThanOrEqual(350);
    expect(decision.reason).toContain('2 personas');
  });

  it('también espera si la nombran mientras alguien habla', () => {
    const decision = plan({ addressed: true, activeSpeakers: 1 });
    expect(decision.action).toBe('wait');
    expect(decision.waitMs).toBe(300);
    expect(decision.reason).toContain('1 persona');
  });
});

describe('planVoiceFloor: umbral de silencio', () => {
  it('espera exactamente el remanente de quietMs', () => {
    const decision = plan({ addressed: true, msSinceHumanSpeech: 650, quietMs: 900 });
    expect(decision).toMatchObject({ action: 'wait', waitMs: 250 });
  });

  it('habla justo al alcanzar quietMs', () => {
    const decision = plan({ addressed: true, msSinceHumanSpeech: 900, quietMs: 900 });
    expect(decision.action).toBe('speak');
  });

  it('usa 900 ms por defecto cuando no se indica quietMs', () => {
    const early = plan({ addressed: true, msSinceHumanSpeech: 850, quietMs: undefined });
    expect(early).toMatchObject({ action: 'wait', waitMs: 50 });

    const atThreshold = plan({ addressed: true, msSinceHumanSpeech: 900, quietMs: undefined });
    expect(atThreshold.action).toBe('speak');
  });

  it('respeta un quietMs personalizado y su borde inferior', () => {
    expect(plan({ addressed: true, msSinceHumanSpeech: 0, quietMs: 0 }).action).toBe('speak');
    expect(plan({ addressed: true, msSinceHumanSpeech: 249, quietMs: 250 })).toMatchObject({
      action: 'wait',
      waitMs: 1,
    });
    expect(plan({ addressed: true, msSinceHumanSpeech: 250, quietMs: 250 }).action).toBe('speak');
  });

  it('normaliza tiempos negativos como cero', () => {
    const decision = plan({ addressed: true, msSinceHumanSpeech: -50, quietMs: 900 });
    expect(decision).toMatchObject({ action: 'wait', waitMs: 900 });
  });

  it('prioriza el silencio humano sobre el margen del bot', () => {
    const decision = plan({ soloCall: true, msSinceHumanSpeech: 600, msSinceBotSpeech: 0 });
    expect(decision).toMatchObject({ action: 'wait', waitMs: 300 });
  });
});

describe('planVoiceFloor: mención directa', () => {
  it('habla cuando la nombran y ya hay silencio', () => {
    const decision = plan({ addressed: true, kind: 'question' });
    expect(decision.action).toBe('speak');
    expect(decision.reason).toMatch(/pregunta/i);
    expect(decision.reason).toMatch(/dirigida/i);
  });

  it('la mención directa salta el margen del bot', () => {
    const decision = plan({ addressed: true, msSinceBotSpeech: 0 });
    expect(decision.action).toBe('speak');
  });
});

describe('planVoiceFloor: llamada 1:1', () => {
  it('habla sin que la nombren si no es backchannel', () => {
    const decision = plan({ soloCall: true, groupSize: 1, kind: 'statement' });
    expect(decision.action).toBe('speak');
    expect(decision.reason).toMatch(/1:1/);
  });

  it('no habla en 1:1 si solo es una muletilla', () => {
    const decision = plan({ soloCall: true, groupSize: 1, backchannel: true });
    expect(decision.action).toBe('skip');
  });
});

describe('planVoiceFloor: respondToAll', () => {
  it('habla en un grupo tranquilo aunque no la nombren', () => {
    const decision = plan({
      respondToAll: true,
      groupSize: 3,
      recentHumanTurns: 3,
    });
    expect(decision.action).toBe('speak');
    expect(decision.reason).toMatch(/respondToAll/);
  });

  it('no pisa una conversación grupal ajena (4 turnos entre 3 personas)', () => {
    const decision = plan({
      respondToAll: true,
      groupSize: 3,
      recentHumanTurns: 4,
    });
    expect(decision.action).toBe('skip');
    expect(decision.reason).toMatch(/grupal ajena/i);
    expect(decision.waitMs).toBeUndefined();
  });

  it('el umbral de conversación ajena es inclusivo en 4 turnos', () => {
    expect(
      plan({ respondToAll: true, groupSize: 5, recentHumanTurns: 4 }).action,
    ).toBe('skip');
    expect(
      plan({ respondToAll: true, groupSize: 5, recentHumanTurns: 3 }).action,
    ).toBe('speak');
  });

  it('no aplica el freno en grupos pequeños', () => {
    const decision = plan({ respondToAll: true, groupSize: 2, recentHumanTurns: 10 });
    expect(decision.action).toBe('speak');
  });

  it('responde si la nombran aunque el grupo esté muy activo', () => {
    const decision = plan({
      respondToAll: true,
      addressed: true,
      groupSize: 5,
      recentHumanTurns: 9,
    });
    expect(decision.action).toBe('speak');
  });
});

describe('planVoiceFloor: grupo sin invitación', () => {
  it('se calla en grupo sin mención ni respondToAll', () => {
    const decision = plan({ groupSize: 3 });
    expect(decision.action).toBe('skip');
    expect(decision.reason).toMatch(/grupo/i);
    expect(decision.waitMs).toBeUndefined();
  });

  it('también se calla en grupos grandes', () => {
    const decision = plan({ groupSize: 8, recentHumanTurns: 1 });
    expect(decision.action).toBe('skip');
  });
});

describe('planVoiceFloor: no contestarse a sí misma', () => {
  it('espera 600 ms desde su última frase', () => {
    const decision = plan({ respondToAll: true, groupSize: 2, msSinceBotSpeech: 0 });
    expect(decision).toMatchObject({ action: 'wait', waitMs: 600 });
  });

  it('espera solo el remanente del margen', () => {
    const decision = plan({ respondToAll: true, msSinceBotSpeech: 599 });
    expect(decision).toMatchObject({ action: 'wait', waitMs: 1 });
  });

  it('habla al cumplirse los 600 ms', () => {
    const decision = plan({ respondToAll: true, msSinceBotSpeech: 600 });
    expect(decision.action).toBe('speak');
  });

  it('también aplica en llamada 1:1', () => {
    const decision = plan({ soloCall: true, groupSize: 1, msSinceBotSpeech: 300 });
    expect(decision).toMatchObject({ action: 'wait', waitMs: 300 });
  });
});

describe('planVoiceFloor: pureza', () => {
  it('no muta la entrada', () => {
    const input: FloorInput = { ...BASE, addressed: true, kind: 'question' };
    const snapshot = structuredClone(input);
    planVoiceFloor(input);
    expect(input).toEqual(snapshot);
  });
});


describe('shouldSkipChainedReply: no encadenar sin bloquear respuestas legítimas', () => {
  const base = {
    spoken: true,
    addressed: false,
    soloCall: false,
    leaveRequested: false,
    sinceBotSpeechMs: 1_000,
    botAskedQuestion: false,
    interrupted: false,
  };

  it('descarta una interjección no dirigida justo después de hablar', () => {
    expect(shouldSkipChainedReply(base)).toBe(true);
  });

  it('en 1:1 nunca descarta: la persona habla con ella aunque no la nombre', () => {
    expect(shouldSkipChainedReply({ ...base, soloCall: true })).toBe(false);
  });

  it('no descarta si el bot acaba de hacer una pregunta', () => {
    expect(shouldSkipChainedReply({ ...base, botAskedQuestion: true })).toBe(false);
  });

  it('no descarta la respuesta a una interrupción (barge-in)', () => {
    expect(shouldSkipChainedReply({ ...base, interrupted: true })).toBe(false);
  });

  it('no descarta una salida explícita', () => {
    expect(shouldSkipChainedReply({ ...base, leaveRequested: true })).toBe(false);
  });

  it('pasada la ventana, vuelve a permitir el turno', () => {
    expect(shouldSkipChainedReply({ ...base, sinceBotSpeechMs: 15_000 })).toBe(false);
  });

  it('una mención directa siempre pasa', () => {
    expect(shouldSkipChainedReply({ ...base, addressed: true })).toBe(false);
  });
});
