import { resolveTestBucket } from './test-storage.js';

describe('resolveTestBucket', () => {
  it('usa S3_TEST_BUCKET cuando existe', () => {
    expect(
      resolveTestBucket({ S3_BUCKET: 'cobros', S3_TEST_BUCKET: 'otro-test' }),
    ).toBe('otro-test');
  });

  it('con solo S3_BUCKET usa <S3_BUCKET>-test', () => {
    expect(resolveTestBucket({ S3_BUCKET: 'cobros' })).toBe('cobros-test');
    expect(resolveTestBucket({ S3_BUCKET: 'cobros', S3_TEST_BUCKET: '' })).toBe(
      'cobros-test',
    );
  });

  it('falla si el bucket no termina en -test', () => {
    expect(() =>
      resolveTestBucket({ S3_BUCKET: 'cobros', S3_TEST_BUCKET: 'cobros-dev' }),
    ).toThrow(/debe terminar en -test/);
  });

  it('falla si el bucket de pruebas es el de desarrollo', () => {
    expect(() =>
      resolveTestBucket({
        S3_BUCKET: 'cobros-test',
        S3_TEST_BUCKET: 'cobros-test',
      }),
    ).toThrow(/distinto de S3_BUCKET/);
  });

  it('falla con un mensaje claro si no hay ningún bucket', () => {
    expect(() => resolveTestBucket({})).toThrow(
      'Falta S3_BUCKET (o S3_TEST_BUCKET) en .env para las pruebas e2e',
    );
  });
});
