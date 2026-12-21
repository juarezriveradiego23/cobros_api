import { loadEnv } from 'vite';

export type ConnectionEnv = Record<string, string | undefined>;

/**
 * Variables de `.env` (y `.env.test`, si existe) con las de `process.env`
 * por encima. Solo se usan para conectarse a los contenedores.
 */
export function readConnectionEnv(): ConnectionEnv {
  return loadEnv('test', process.cwd(), '');
}

/** Nombre de la base de una URL de PostgreSQL. */
export function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
}

/**
 * URL de la base de pruebas: `DATABASE_URL_TEST` si existe; si no,
 * `DATABASE_URL` con la base cambiada a `<nombre>_test` (`cobros_test`).
 * Lanza si el nombre resultante no termina en `_test`, para no tocar nunca la
 * base de desarrollo.
 */
export function resolveTestDatabaseUrl(env: ConnectionEnv): string {
  const explicit = env.DATABASE_URL_TEST?.trim();
  const base = env.DATABASE_URL?.trim();
  if (!explicit && !base) {
    throw new Error(
      'Falta DATABASE_URL (o DATABASE_URL_TEST) en .env para las pruebas e2e',
    );
  }
  const url = new URL((explicit || base)!);
  if (!explicit) {
    const name = databaseName(url.toString());
    if (!name.endsWith('_test')) {
      url.pathname = `/${name}_test`;
    }
  }
  const name = databaseName(url.toString());
  if (!name.endsWith('_test')) {
    throw new Error(
      `La base de pruebas debe terminar en _test (se obtuvo "${name}"); revisa DATABASE_URL_TEST`,
    );
  }
  return url.toString();
}
