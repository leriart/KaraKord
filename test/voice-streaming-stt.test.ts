import { describe, expect, it } from 'vitest';
import { createServer, type Server, type Socket } from 'node:net';
import {
  Pcm48StereoDownsampler,
  StreamingSttSession,
  estimateTranscriptConfidence,
} from '../src/voice/streamingStt.js';

function stereoFrame(left: number, right: number): Buffer {
  const frame = Buffer.alloc(4);
  frame.writeInt16LE(left, 0);
  frame.writeInt16LE(right, 2);
  return frame;
}

describe('Pcm48StereoDownsampler', () => {
  it('promedia tres frames de 48k estéreo a una muestra de 16k mono', () => {
    const downsampler = new Pcm48StereoDownsampler();
    const input = Buffer.concat([
      stereoFrame(1000, 1000),
      stereoFrame(1000, 1000),
      stereoFrame(1000, 1000),
    ]);
    const output = downsampler.write(input);
    expect(output).toHaveLength(2);
    expect(output.readInt16LE(0)).toBe(1000);
  });

  it('conserva los bytes incompletos entre chunks', () => {
    const downsampler = new Pcm48StereoDownsampler();
    expect(downsampler.write(Buffer.concat([stereoFrame(500, 500), stereoFrame(500, 500)]))).toHaveLength(0);
    const output = downsampler.write(stereoFrame(500, 500));
    expect(output).toHaveLength(2);
    expect(output.readInt16LE(0)).toBe(500);
  });
});

async function startFakeVosk(): Promise<{ server: Server; port: number }> {
  const server = createServer((socket: Socket) => {
    socket.on('data', () => undefined);
    socket.on('end', () => {
      socket.write(
        JSON.stringify({
          type: 'final',
          text: 'hola mundo',
          words: [
            { word: 'hola', conf: 0.9 },
            { word: 'mundo', conf: 0.8 },
          ],
        }) + '\n',
      );
      socket.write(JSON.stringify({ type: 'done' }) + '\n');
      socket.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('sin puerto');
  return { server, port: address.port };
}

describe('estimateTranscriptConfidence', () => {
  it('baja la confianza de finales vacíos, cortos o repetidos', () => {
    expect(estimateTranscriptConfidence('')).toBe(0);
    expect(estimateTranscriptConfidence('Eh')).toBeLessThan(0.45);
    expect(estimateTranscriptConfidence('jajajajajaja')).toBeLessThan(0.8);
    expect(estimateTranscriptConfidence('Hola, ¿cómo estás?')).toBeGreaterThan(0.9);
    // No dejar que una alucinación en inglés se use como final rápido.
    expect(estimateTranscriptConfidence('I what knock')).toBeLessThan(0.9);
  });
});

describe('StreamingSttSession', () => {
  it('recibe el final por TCP y calcula confianza', async () => {
    const { server, port } = await startFakeVosk();
    try {
      const session = new StreamingSttSession({ url: `127.0.0.1:${port}`, timeoutMs: 2_000 });
      session.write(Buffer.concat([stereoFrame(1000, 1000), stereoFrame(1000, 1000), stereoFrame(1000, 1000)]));
      const result = await session.finish();
      expect(result?.text).toBe('hola mundo');
      expect(result?.provider).toBe('vosk-stream');
      expect(result?.confidence).toBeCloseTo(0.85, 2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('resuelve null si el servidor no responde', async () => {
    const server = createServer((socket) => socket.on('data', () => undefined));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('sin puerto');
    try {
      const session = new StreamingSttSession({ url: `127.0.0.1:${address.port}`, timeoutMs: 300 });
      const result = await session.finish();
      expect(result).toBeNull();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
