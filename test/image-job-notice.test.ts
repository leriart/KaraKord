import { describe, expect, it } from 'vitest';
import { imageJobNotice, type ImageJob } from '../src/actions/imageGeneration.js';

function job(overrides: Partial<ImageJob>): ImageJob {
  return {
    id: 'job-1',
    status: 'queued',
    prompt: 'la misma chica, desnuda',
    channelId: 'dm-1',
    userId: 'u1',
    requestedBy: 'u1',
    autoDeliver: false,
    createdAt: 1,
    ...overrides,
  };
}

describe('aviso de fin de dibujo', () => {
  it('en error no filtra el mensaje crudo del proveedor', () => {
    const notice = imageJobNotice(
      job({
        status: 'error',
        error:
          'InputImageSensitiveContentDetected: input image may contain sensitive content.',
      }),
    );
    expect(notice.goal).not.toContain('InputImageSensitiveContentDetected');
    expect(notice.goal).not.toContain('HTTP 422');
    expect(notice.goal).toContain('El dibujo no salió');
    expect(notice.goal).toContain('sin mencionar filtros');
    expect(notice.goal).toContain('No hay imagen que entregar');
    expect(notice.reason).toBe('dibujo falló');
  });

  it('en éxito apunta al imageId y prohíbe volver a dibujar', () => {
    const notice = imageJobNotice(
      job({
        status: 'done',
        result: {
          id: 'img-1',
          path: '/tmp/img.png',
          model: 'modelo',
          prompt: 'la misma chica',
          corrections: 0,
        },
      }),
    );
    expect(notice.goal).toContain('imageId=img-1');
    expect(notice.goal).toContain('NO vuelvas a dibujar');
    expect(notice.reason).toBe('dibujo terminado');
  });
});
