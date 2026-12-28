import { BadRequestException } from '@nestjs/common';
import { parseIdempotencyKey } from './idempotency-key.decorator.js';

const V4 = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const V7 = '0193f0a2-7c4e-7b1a-8f00-1a2b3c4d5e6f';

function rejection(value: unknown): BadRequestException {
  try {
    parseIdempotencyKey(value);
  } catch (e) {
    return e as BadRequestException;
  }
  throw new Error('se esperaba un error');
}

describe('parseIdempotencyKey', () => {
  it.each([
    ['falta', undefined],
    ['vacía', ''],
    ['dos valores (arreglo)', [V4, V7]],
    ['dos valores (unidos por Node)', `${V4}, ${V7}`],
    ['no UUID', 'abc'],
  ])('%s → 400 validation_failed', (_name, value) => {
    const error = rejection(value);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toEqual({
      message: ['Idempotency-Key es obligatoria y debe ser un UUID'],
      errorCode: 'validation_failed',
    });
  });

  it('acepta UUID v4 y v7 y los devuelve en minúsculas', () => {
    expect(parseIdempotencyKey(V4)).toBe(V4);
    expect(parseIdempotencyKey(V7)).toBe(V7);
    expect(parseIdempotencyKey(V7.toUpperCase())).toBe(V7);
  });
});
