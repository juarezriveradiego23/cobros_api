import { BadRequestException } from '@nestjs/common';
import { UuidParamPipe } from './uuid-param.pipe.js';

describe('UuidParamPipe', () => {
  const pipe = new UuidParamPipe();
  const metadata = { type: 'param', data: 'id' } as const;

  it('deja pasar un UUID v7', async () => {
    const id = '019b2c3d-4e5f-7a6b-8c7d-9e0f1a2b3c4d';
    await expect(pipe.transform(id, metadata)).resolves.toBe(id);
  });

  it('responde 400 con errorCode validation_failed si no es UUID', async () => {
    const error = await pipe.transform('abc', metadata).catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getStatus()).toBe(400);
    expect((error as BadRequestException).getResponse()).toEqual({
      message: ['id debe ser un UUID'],
      errorCode: 'validation_failed',
    });
  });
});
