import { describe, expect, it, vi } from 'vitest';
import { transcribeAttachment, type ReferenceDeps } from '../src/actions/reference.js';
import type { SttService } from '../src/voice/stt.js';

const PUBLIC_IP = '93.184.216.34';
const AUDIO_BYTES = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x01]);

function audioResponse(): Response {
  return new Response(AUDIO_BYTES.buffer as ArrayBuffer, {
    status: 200,
    headers: { 'content-type': 'audio/ogg' },
  });
}

function fakeStt(): SttService {
  return {
    enabled: true,
    transcribe: vi.fn(async () => ({
      text: 'hola desde la nota',
      language: 'es',
      latencyMs: 1,
      provider: 'test',
    })),
  } as unknown as SttService;
}

function publicLookup() {
  return vi.fn(async (_hostname: string) => [{ address: PUBLIC_IP, family: 4 }]);
}

function asFetch(fn: unknown): typeof fetch {
  return fn as typeof fetch;
}

function deps(stt: SttService, extra: Partial<ReferenceDeps> = {}): ReferenceDeps {
  return { stt, ...extra };
}

describe('transcribeAttachment: proteccion SSRF', () => {
  it('no descarga audio desde metadata, loopback, esquemas locales ni puertos raros', async () => {
    const stt = fakeStt();
    const fetchImpl = vi.fn(async () => audioResponse());
    const urls = [
      'https://169.254.169.254/latest/meta-data/',
      'https://127.0.0.1/audio.ogg',
      'https://[::1]/audio.ogg',
      'file:///etc/passwd',
      'data:audio/ogg;base64,AAAA',
      'http://cdn.test/audio.ogg',
      'https://cdn.test:8443/audio.ogg',
    ];

    for (const url of urls) {
      const result = await transcribeAttachment(
        url,
        'nota.ogg',
        deps(stt, { fetchImpl: asFetch(fetchImpl) }),
      );
      expect(result, url).toBeUndefined();
    }

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(stt.transcribe).not.toHaveBeenCalled();
  });

  it('bloquea hosts que resuelven a una IP privada', async () => {
    const stt = fakeStt();
    const fetchImpl = vi.fn(async () => audioResponse());
    const lookup = vi.fn(async () => [{ address: '10.0.0.9', family: 4 }]);

    const result = await transcribeAttachment(
      'https://interno.example/nota.ogg',
      'nota.ogg',
      deps(stt, { fetchImpl: asFetch(fetchImpl), lookup }),
    );

    expect(result).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(stt.transcribe).not.toHaveBeenCalled();
  });

  it('no sigue redirecciones hacia metadata', async () => {
    const stt = fakeStt();
    const fetchImpl = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://169.254.169.254/latest/meta-data/' },
      }),
    );

    const result = await transcribeAttachment(
      'https://cdn.test/nota.ogg',
      'nota.ogg',
      deps(stt, { fetchImpl: asFetch(fetchImpl), lookup: publicLookup() }),
    );

    expect(result).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(stt.transcribe).not.toHaveBeenCalled();
  });

  it('transcribe una nota publica valida', async () => {
    const stt = fakeStt();
    const fetchImpl = vi.fn(async () => audioResponse());

    const result = await transcribeAttachment(
      'https://cdn.test/nota.ogg',
      'nota.ogg',
      deps(stt, {
        fetchImpl: asFetch(fetchImpl),
        lookup: publicLookup(),
        ffmpeg: '/bin/true',
      }),
    );

    expect(result).toBe('hola desde la nota');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(stt.transcribe).toHaveBeenCalledTimes(1);
  });

  it('sin STT habilitado no descarga el audio', async () => {
    const stt = { enabled: false } as unknown as SttService;
    const fetchImpl = vi.fn(async () => audioResponse());

    const result = await transcribeAttachment(
      'https://cdn.test/nota.ogg',
      'nota.ogg',
      deps(stt, { fetchImpl: asFetch(fetchImpl) }),
    );

    expect(result).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
