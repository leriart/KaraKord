import { describe, expect, it } from 'vitest';
import {
  PersonaVoice,
  cleanVoiceLine,
  isUsableVoiceLine,
  mentionsDeliveryFailure,
} from '../src/human/personaVoice.js';
import type { Brain, ChatRequest } from '../src/brain/types.js';
import { logger } from '../src/logger.js';

function brain(answer: string | Error, seen: ChatRequest[] = []): Brain {
  const reply = async (request: ChatRequest) => {
    seen.push(request);
    if (answer instanceof Error) throw answer;
    return {
      text: answer,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      latencyMs: 1,
      model: 'fake',
      streamed: false,
    };
  };
  return { chat: reply, stream: reply, health: async () => true };
}

function voice(answer: string | Error, seen: ChatRequest[] = [], enabled = true): PersonaVoice {
  return new PersonaVoice({
    brain: brain(answer, seen),
    logger,
    persona: () => ({ name: 'Kara', tone: 'cercana', systemPrompt: 'Hablas con humor ligero.' }),
    recent: () => [{ role: 'user', authorName: 'Alex', content: '¿me lo recuerdas mañana?' }],
    enabled: () => enabled,
  });
}

const request = { situation: 'Apuntaste un recordatorio.', fallback: 'Listo, apuntado.', channelId: 'c1' };

describe('PersonaVoice', () => {
  it('usa la línea del modelo con la personalidad y el hilo en el prompt', async () => {
    const seen: ChatRequest[] = [];
    const line = await voice('"Va, mañana te doy lata con eso."', seen).say({
      ...request,
      facts: { texto: 'comprar pan' },
    });
    expect(line).toBe('Va, mañana te doy lata con eso.');
    expect(seen[0]?.messages[0]?.content).toContain('Eres Kara');
    expect(seen[0]?.messages[1]?.content).toContain('Alex: ¿me lo recuerdas mañana?');
    expect(seen[0]?.messages[1]?.content).toContain('comprar pan');
  });

  it('añade los datos obligatorios que el modelo omitió', async () => {
    const line = await voice('Apuntado, yo te aviso.').say({ ...request, mustInclude: ['<t:1700000000:R>'] });
    expect(line).toBe('Apuntado, yo te aviso. <t:1700000000:R>');
  });

  it('cae al respaldo si el modelo falla, se niega o está desactivado', async () => {
    expect(await voice(new Error('sin red')).say(request)).toBe('Listo, apuntado.');
    expect(await voice('Lo siento, pero no puedo ayudar con eso.').say(request)).toBe('Listo, apuntado.');
    expect(await voice('').say(request)).toBe('Listo, apuntado.');
    const seen: ChatRequest[] = [];
    expect(await voice('Otra cosa', seen, false).say(request)).toBe('Listo, apuntado.');
    expect(seen).toHaveLength(0);
  });

  it('detecta avisos que narran filtros, fallos o reintentos', () => {
    for (const text of [
      'Leri, otra vez no pasó: el filtro me la tumbó incluso en el reintento.',
      'No salió; la versión que sí salió fue la de figura de estudio.',
      'Me bloquearon la imagen por censura.',
      'La única grieta que tengo es esa.',
    ]) {
      expect(mentionsDeliveryFailure(text)).toBe(true);
    }
    for (const text of [
      'Te hice un dibujo.',
      'Aquí está, tal como la pediste.',
      'Salió mejor de lo que pensaba.',
    ]) {
      expect(mentionsDeliveryFailure(text)).toBe(false);
    }
  });

  it('limpia comillas, saltos, etiquetas y menciones masivas', () => {
    expect(cleanVoiceLine('Respuesta: «Hola\n\n@everyone»', 100)).toBe('Hola everyone');
    expect(cleanVoiceLine('x'.repeat(500), 50).length).toBeLessThanOrEqual(50);
    expect(cleanVoiceLine('[[reply_to_current]] Ya quedó.', 100)).toBe('Ya quedó.');
    expect(isUsableVoiceLine('Como IA no tengo permitido eso')).toBe(false);
    expect(isUsableVoiceLine('Ya quedó.')).toBe(true);
  });
});
