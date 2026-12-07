import { describe, expect, it } from 'vitest';
import { detectSpeechSilero, pcm48StereoTo16kMono } from '../src/voice/sileroVad.js';

function tonePcm(seconds: number, amplitude = 2600): Buffer {
  const frames = Math.round(48_000 * seconds);
  const pcm = Buffer.alloc(frames * 4);
  for (let frame = 0; frame < frames; frame += 1) {
    const value = Math.round(amplitude * Math.sin((2 * Math.PI * 220 * frame) / 48_000));
    pcm.writeInt16LE(value, frame * 4);
    pcm.writeInt16LE(value, frame * 4 + 2);
  }
  return pcm;
}

describe('Silero VAD', () => {
  it('convierte 48k estéreo a 16k mono', () => {
    const pcm = tonePcm(1);
    const mono = pcm48StereoTo16kMono(pcm);
    expect(mono.length).toBe(16_000);
    expect(Math.max(...mono)).toBeGreaterThan(0.01);
  });

  it('rechaza silencio y marca el proveedor', async () => {
    const silence = Buffer.alloc(48_000 * 4);
    const result = await detectSpeechSilero(silence);
    expect(result.speech).toBe(false);
    expect(result.provider).toBe('silero');
  });
});
