import { describe, expect, it } from 'vitest';
import {
  avatarRecognitionCues,
  getAvatarSnapshot,
  hashRawGray,
  hammingDistanceHex,
  isSameImage,
  matchImageToAvatar,
  type ImageHash,
} from '../src/actions/selfImage.js';

const ZERO_HASH: ImageHash = { dhash: '0000000000000000', ahash: '0000000000000000' };

describe('hash perceptual', () => {
  it('calcula dHash y aHash de 64 bits', () => {
    const raw = Uint8Array.from({ length: 72 }, (_, index) => index * 3);
    const hash = hashRawGray(raw);
    expect(hash).not.toBeNull();
    expect(hash?.dhash).toHaveLength(16);
    expect(hash?.ahash).toHaveLength(16);
    expect(hammingDistanceHex(hash?.dhash ?? '', hash?.dhash ?? '')).toBe(0);
    expect(isSameImage(hash as ImageHash, hash as ImageHash)).toBe(true);
  });

  it('detecta hashes distintos', () => {
    const left: ImageHash = { dhash: '0000000000000000', ahash: '0000000000000000' };
    const right: ImageHash = { dhash: 'ffffffffffffffff', ahash: 'ffffffffffffffff' };
    expect(isSameImage(left, right)).toBe(false);
  });
});

describe('señales de auto-reconocimiento', () => {
  it('reconoce frases sobre la propia foto', () => {
    expect(avatarRecognitionCues('la de la foto eres tú Kara')).toBe(true);
    expect(avatarRecognitionCues('eres tú')).toBe(true);
    expect(avatarRecognitionCues('Esa es tu foto de perfil')).toBe(true);
    expect(avatarRecognitionCues('te pareces mucho a ese dibujo')).toBe(true);
  });

  it('no se activa con conversación normal', () => {
    expect(avatarRecognitionCues('la mesa está sucia')).toBe(false);
    expect(avatarRecognitionCues('manda un meme')).toBe(false);
  });
});

describe('AvatarRecognizer', () => {
  it('compara una imagen con el avatar y devuelve la referencia', async () => {
    const avatarBytes = Buffer.from('avatar');
    const imageBytes = Buffer.from('avatar');
    const fetchImpl: typeof fetch = async () =>
      new Response(avatarBytes, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    const hashImage = async (): Promise<ImageHash> => ZERO_HASH;
    const url = 'https://example.test/avatar-unico-1.png';

    const snapshot = await getAvatarSnapshot(url, { fetchImpl, hashImage });
    expect(snapshot?.part.type).toBe('image');
    expect(snapshot?.part.data).toBe(avatarBytes.toString('base64'));

    const match = await matchImageToAvatar(
      { type: 'image', mimeType: 'image/png', data: imageBytes.toString('base64') },
      url,
      { fetchImpl, hashImage },
    );
    expect(match?.matched).toBe(true);
    expect(match?.distance).toBe(0);
  });

  it('no marca como avatar una imagen distinta', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(Buffer.from('avatar'), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    const hashImage = async (buffer: Buffer): Promise<ImageHash> =>
      buffer.toString() === 'avatar'
        ? ZERO_HASH
        : { dhash: 'ffffffffffffffff', ahash: 'ffffffffffffffff' };
    const url = 'https://example.test/avatar-unico-2.png';
    const match = await matchImageToAvatar(
      {
        type: 'image',
        mimeType: 'image/png',
        data: Buffer.from('otra cosa').toString('base64'),
      },
      url,
      { fetchImpl, hashImage },
    );
    expect(match?.matched).toBe(false);
  });
});
