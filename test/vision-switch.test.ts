import { describe, expect, it } from 'vitest';
import { VisionSwitchBrain, hasImageParts } from '../src/brain/visionSwitch.js';
import type { Brain, BrainReply, ChatRequest } from '../src/brain/types.js';

function fake(name: string, calls: string[]): Brain {
  const reply = (): BrainReply => ({
    text: name,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    latencyMs: 0,
    model: name,
    streamed: false,
  });
  return {
    chat: async () => {
      calls.push(`${name}:chat`);
      return reply();
    },
    stream: async () => {
      calls.push(`${name}:stream`);
      return reply();
    },
    health: async () => true,
  };
}

const text: ChatRequest = { sessionKey: 's', messages: [{ role: 'user', content: 'hola' }] };
const image: ChatRequest = {
  sessionKey: 's',
  messages: [
    {
      role: 'user',
      content: 'mira',
      parts: [{ type: 'image', mimeType: 'image/png', data: 'AAAA' }],
    },
  ],
};

describe('VisionSwitchBrain', () => {
  it('detecta imágenes en la petición', () => {
    expect(hasImageParts(text)).toBe(false);
    expect(hasImageParts(image)).toBe(true);
  });

  it('manda las imágenes al modelo de visión solo si está asignado', async () => {
    const calls: string[] = [];
    let assigned = true;
    const brain = new VisionSwitchBrain(fake('base', calls), fake('vision', calls), () => assigned);
    await brain.chat(text);
    await brain.chat(image);
    await brain.stream(image, () => undefined);
    assigned = false;
    await brain.chat(image);
    expect(calls).toEqual(['base:chat', 'vision:chat', 'vision:stream', 'base:chat']);
  });
});
