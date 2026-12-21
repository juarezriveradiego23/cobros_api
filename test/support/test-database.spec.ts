import { databaseName, resolveTestDatabaseUrl } from './test-database.js';

const DEV =
  'postgresql://cobros:cobros_dev@127.0.0.1:5433/cobros?schema=public';

describe('resolveTestDatabaseUrl', () => {
  it('usa DATABASE_URL_TEST cuando existe', () => {
    const url = resolveTestDatabaseUrl({
      DATABASE_URL: DEV,
      DATABASE_URL_TEST: 'postgresql://u:p@127.0.0.1:5433/otra_test',
    });
    expect(databaseName(url)).toBe('otra_test');
  });

  it('con solo DATABASE_URL cambia la base a <nombre>_test', () => {
    const url = resolveTestDatabaseUrl({ DATABASE_URL: DEV });
    expect(databaseName(url)).toBe('cobros_test');
    expect(new URL(url).searchParams.get('schema')).toBe('public');
    expect(new URL(url).port).toBe('5433');
  });

  it('no agrega _test dos veces', () => {
    const url = resolveTestDatabaseUrl({
      DATABASE_URL: 'postgresql://u:p@127.0.0.1:5433/cobros_test',
    });
    expect(databaseName(url)).toBe('cobros_test');
  });

  it('falla si el nombre resultante no termina en _test', () => {
    expect(() =>
      resolveTestDatabaseUrl({
        DATABASE_URL: DEV,
        DATABASE_URL_TEST: DEV,
      }),
    ).toThrow(/debe terminar en _test/);
  });

  it('falla con un mensaje claro si no hay ninguna URL', () => {
    expect(() => resolveTestDatabaseUrl({})).toThrow(
      'Falta DATABASE_URL (o DATABASE_URL_TEST) en .env para las pruebas e2e',
    );
    expect(() =>
      resolveTestDatabaseUrl({ DATABASE_URL: '', DATABASE_URL_TEST: '' }),
    ).toThrow(/Falta DATABASE_URL/);
  });
});
