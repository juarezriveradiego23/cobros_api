import {
  ALLOWED_IMAGE_TYPES,
  detectImageType,
  imageExtension,
} from './image-type.js';

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === 'string' ? [...Buffer.from(part, 'latin1')] : part,
    ),
  );
const pad = (data: Uint8Array) => {
  const out = new Uint8Array(Math.max(32, data.length));
  out.set(data);
  return out;
};

const JPEG = pad(bytes([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], 'JFIF'));
const PNG = pad(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const WEBP = pad(bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 '));
const GIF = pad(bytes('GIF89a', [0x01, 0x00, 0x01, 0x00]));

describe('detectImageType', () => {
  it('acepta JPEG, PNG y WebP por su firma', () => {
    expect(detectImageType(JPEG)).toBe('image/jpeg');
    expect(detectImageType(PNG)).toBe('image/png');
    expect(detectImageType(WEBP)).toBe('image/webp');
  });

  it('rechaza GIF, texto y vacío', () => {
    expect(detectImageType(GIF)).toBeUndefined();
    expect(
      detectImageType(new TextEncoder().encode('<html>no soy imagen</html>')),
    ).toBeUndefined();
    expect(detectImageType(new Uint8Array())).toBeUndefined();
  });
});

describe('imageExtension', () => {
  it('da la extensión de cada tipo permitido', () => {
    expect(ALLOWED_IMAGE_TYPES.map(imageExtension)).toEqual([
      'jpg',
      'png',
      'webp',
    ]);
  });
});
