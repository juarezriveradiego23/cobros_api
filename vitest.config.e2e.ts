import { defineConfig } from 'vitest/config';
import {
  readConnectionEnv,
  resolveTestDatabaseUrl,
} from './test/support/test-database.js';
import { resolveTestBucket } from './test/support/test-storage.js';

// De .env solo se toma la conexión a los contenedores. Todo lo demás se fija
// aquí para que las e2e den el mismo resultado en Linux y Windows con
// cualquier .env. Las e2e corren contra <base>_test (cobros_test), nunca
// contra la base de desarrollo, y con el bucket <S3_BUCKET>-test
// (cobros-test), nunca con el de desarrollo. Casi todas usan un disco en
// memoria (createTestApp); solo las que piden storage: 's3' hablan con MinIO.
const conn = readConnectionEnv();
const testUrl = resolveTestDatabaseUrl(conn);

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    globalSetup: ['test/support/global-setup.ts'],
    // Comparten la base de pruebas: un archivo a la vez.
    fileParallelism: false,
    env: {
      DATABASE_URL: testUrl,
      REDIS_HOST: conn.REDIS_HOST ?? '127.0.0.1',
      REDIS_PORT: conn.REDIS_PORT ?? '6379',
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      JWT_ACCESS_SECRET: 'test-only-access-secret-0123456789abcdef',
      JWT_ACCESS_TTL: '15m',
      JWT_REFRESH_TTL: '7d',
      JWT_REFRESH_ABSOLUTE_TTL: '30d',
      CORS_ORIGINS: 'http://localhost:8080',
      RATE_LIMIT_PER_MINUTE: '100000',
      AUTH_RATE_LIMIT: '10000',
      AUTH_REFRESH_RATE_LIMIT: '10000',
      AUTH_ACCOUNT_RATE_LIMIT: '10000',
      AUTH_COOKIE_SECURE: 'true',
      S3_ENDPOINT: conn.S3_ENDPOINT ?? 'http://127.0.0.1:9000',
      S3_REGION: conn.S3_REGION ?? 'us-east-1',
      // Sin credenciales en .env, valores de relleno para que las e2e que no
      // usan MinIO arranquen.
      S3_ACCESS_KEY: conn.S3_ACCESS_KEY ?? 'unset',
      S3_SECRET_KEY: conn.S3_SECRET_KEY ?? 'unset-secret',
      S3_BUCKET: resolveTestBucket(conn),
      S3_FORCE_PATH_STYLE: 'true',
      IMAGE_MAX_BYTES: '5242880',
    },
  },
});
