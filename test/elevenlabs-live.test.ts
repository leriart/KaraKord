import { describe, expect, it } from 'vitest';
import {
  ElevenLabsLiveSession,
  liveKeyterms,
  liveSessionUrl,
  type LiveSocket,
} from '../src/voice/elevenLabsLive.js';
import { SttService } from '../src/voice/stt.js';
import { logger } from '../src/logger.js';

class FakeSocket implements LiveSocket {
  sent: Array<{ commit: boolean; bytes: number }> = [];
  closed = false;
  private listeners: Record<string, Array<(event: never) => void>> = {};
  send(data: string): void {
    const message = JSON.parse(data) as { commit: boolean; audio_base_64: string; sample_rate: number };
    expect(message.sample_rate).toBe(16_000);
    this.sent.push({ commit: message.commit, bytes: Buffer.from(message.audio_base_64, 'base64').length });
  }
  close(): void {
    this.closed = true;
  }
  addEventListener(type: string, listener: (event: never) => void): void {
    (this.listeners[type] ??= []).push(listener);
  }
  emit(type: string, event?: unknown): void {
    for (const listener of this.listeners[type] ?? []) listener(event as never);
  }
  message(payload: Record<string, unknown>): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }
}

/** 200 ms de audio 48 kHz estéreo. */
const audio = (): Buffer => Buffer.alloc(48_000 * 2 * 2 * 0.2, 1);

function open(options: { turnPrediction?: boolean; timeoutMs?: number } = {}) {
  const socket = new FakeSocket();
  let url = '';
  let headers: Record<string, string> = {};
  const partials: string[] = [];
  const failures: string[] = [];
  const session = new ElevenLabsLiveSession({
    apiKey: 'clave-de-prueba',
    language: 'spa',
    keyterms: ['Alex', 'Ana'],
    onPartial: (text) => partials.push(text),
    onFailure: (reason) => failures.push(reason),
    createSocket: (target, sentHeaders) => {
      url = target;
      headers = sentHeaders;
      return socket;
    },
    ...options,
  });
  return { socket, session, partials, failures, url: () => url, headers: () => headers };
}

describe('ElevenLabs en tiempo real', () => {
  it('arma la URL con modelo, idioma, estrategia y términos; la clave va en cabecera', () => {
    const { url, headers } = open();
    const parsed = new URL(url());
    expect(parsed.origin + parsed.pathname).toBe('wss://api.elevenlabs.io/v1/speech-to-text/realtime');
    expect(parsed.searchParams.get('model_id')).toBe('scribe_v3_live');
    expect(parsed.searchParams.get('audio_format')).toBe('pcm_16000');
    expect(parsed.searchParams.get('commit_strategy')).toBe('turn_prediction');
    expect(parsed.searchParams.get('language_code')).toBe('spa');
    expect(parsed.searchParams.getAll('keyterms')).toEqual(['Alex', 'Ana']);
    expect(url()).not.toContain('clave-de-prueba');
    expect(headers()).toEqual({ 'xi-api-key': 'clave-de-prueba' });
    expect(liveSessionUrl({ model: 'm', keyterms: [], turnPrediction: false })).toContain('commit_strategy=manual');
  });

  it('guarda el audio hasta que abre, manda parciales y confirma al cerrar', async () => {
    const { socket, session, partials } = open();
    session.write(audio());
    expect(socket.sent).toHaveLength(0);
    socket.emit('open');
    expect(socket.sent).toEqual([{ commit: false, bytes: 6_400 }]);
    socket.message({ message_type: 'partial_transcript', text: 'hola' });
    session.write(audio());
    const done = session.finish(1_000);
    expect(socket.sent.at(-1)?.commit).toBe(true);
    socket.message({ message_type: 'committed_transcript', text: 'hola Alex' });
    const result = await done;
    expect(result).toMatchObject({ text: 'hola Alex', confidence: 0.95, provider: 'elevenlabs-live', turnComplete: false });
    expect(partials).toEqual(['hola']);
    expect(socket.closed).toBe(true);
  });

  it('si el modelo predijo el fin del turno, cierra sin esperar otra confirmación', async () => {
    const { socket, session } = open();
    socket.emit('open');
    session.write(audio());
    socket.message({ message_type: 'committed_transcript', text: 'ya terminé' });
    const commitsBefore = socket.sent.filter((entry) => entry.commit).length;
    const result = await session.finish(1_000);
    expect(result).toMatchObject({ text: 'ya terminé', turnComplete: true });
    expect(socket.sent.filter((entry) => entry.commit).length).toBe(commitsBefore);
  });

  it('si sigue hablando después de una confirmación, el turno no se da por terminado', async () => {
    const { socket, session } = open();
    socket.emit('open');
    session.write(audio());
    socket.message({ message_type: 'committed_transcript', text: 'primero' });
    session.write(audio());
    socket.message({ message_type: 'partial_transcript', text: 'y luego' });
    const done = session.finish(1_000);
    socket.message({ message_type: 'committed_transcript', text: 'y luego esto' });
    expect(await done).toMatchObject({ text: 'primero y luego esto', turnComplete: false });
  });

  it('un error de autenticación devuelve null y avisa una sola vez', async () => {
    const { socket, session, failures } = open();
    socket.emit('open');
    socket.message({ message_type: 'auth_error', error: 'invalid key' });
    socket.emit('close');
    expect(await session.finish(200)).toBeNull();
    expect(failures).toEqual(['auth_error']);
  });

  it('sin confirmación a tiempo entrega el parcial con menos confianza, o null si no hay texto', async () => {
    const first = open();
    first.socket.emit('open');
    first.session.write(audio());
    first.socket.message({ message_type: 'partial_transcript', text: 'a medias' });
    expect(await first.session.finish(200)).toMatchObject({ text: 'a medias', confidence: 0.7 });

    const second = open();
    second.socket.emit('open');
    second.session.write(audio());
    expect(await second.session.finish(200)).toBeNull();
  });

  it('acota los términos clave del tiempo real', () => {
    expect(liveKeyterms(['Alex', 'alex', 'x', 'un nombre demasiado largo para el vivo'])).toEqual(['Alex']);
    expect(liveKeyterms(Array.from({ length: 100 }, (_value, index) => `nombre${index}`))).toHaveLength(40);
  });
});

describe('SttService con tiempo real de ElevenLabs', () => {
  it('se apaga cinco minutos tras tres fallos seguidos', () => {
    const sockets: FakeSocket[] = [];
    const stt = new SttService({
      getConfig: () => ({
        provider: 'elevenlabs',
        whisperBin: 'whisper-cli',
        httpModel: 'whisper-1',
        elevenLabsApiKey: 'clave-de-prueba',
        language: 'es',
        streamingProvider: 'elevenlabs',
      }),
      logger,
      createLiveSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });
    expect(stt.streamingEnabled).toBe(true);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(stt.openStream()).not.toBeNull();
      sockets.at(-1)?.emit('error');
    }
    expect(stt.streamingEnabled).toBe(false);
    expect(stt.openStream()).toBeNull();
  });
});
