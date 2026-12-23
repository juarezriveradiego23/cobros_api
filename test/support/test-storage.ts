import type { ConnectionEnv } from './test-database.js';

/**
 * Bucket de pruebas: `S3_TEST_BUCKET` si existe; si no, `<S3_BUCKET>-test`
 * (`cobros-test`). Lanza si el nombre no termina en `-test` o es igual a
 * `S3_BUCKET`, para no tocar nunca el bucket de desarrollo.
 */
export function resolveTestBucket(env: ConnectionEnv): string {
  const explicit = env.S3_TEST_BUCKET?.trim();
  const base = env.S3_BUCKET?.trim();
  if (!explicit && !base) {
    throw new Error(
      'Falta S3_BUCKET (o S3_TEST_BUCKET) en .env para las pruebas e2e',
    );
  }
  const bucket = explicit || `${base}-test`;
  if (!bucket.endsWith('-test') || bucket === base) {
    throw new Error(
      `El bucket de pruebas debe terminar en -test y ser distinto de S3_BUCKET (se obtuvo "${bucket}"); revisa S3_TEST_BUCKET`,
    );
  }
  return bucket;
}
