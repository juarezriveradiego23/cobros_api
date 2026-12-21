import { validateEnv } from './env.schema.js';

const base = {
  DATABASE_URL: 'postgresql://cobros:cobros_dev@127.0.0.1:5433/cobros',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
};

describe('validateEnv', () => {
  it('acepta un entorno válido y aplica valores por defecto', () => {
    const env = validateEnv(base);

    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
    expect(env.POSTGRES_PORT).toBe(5433);
    expect(env.REDIS_HOST).toBe('127.0.0.1');
    expect(env.REDIS_PORT).toBe(6379);
    expect(env.JWT_ACCESS_TTL).toBe('15m');
    expect(env.JWT_REFRESH_TTL).toBe('7d');
    expect(env.CORS_ORIGINS).toEqual([]);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('convierte CORS_ORIGINS en lista y los puertos en número', () => {
    const env = validateEnv({
      ...base,
      PORT: '4000',
      CORS_ORIGINS: 'http://localhost:8080, https://app.example.com',
    });

    expect(env.PORT).toBe(4000);
    expect(env.CORS_ORIGINS).toEqual([
      'http://localhost:8080',
      'https://app.example.com',
    ]);
  });

  it('falla si falta DATABASE_URL', () => {
    const { DATABASE_URL: _omit, ...rest } = base;
    expect(() => validateEnv(rest)).toThrow(/DATABASE_URL/);
  });

  it('aplica los valores por defecto de auth y throttling', () => {
    const env = validateEnv(base);
    expect(env.JWT_REFRESH_ABSOLUTE_TTL).toBe('30d');
    expect(env.AUTH_COOKIE_SECURE).toBe(true);
    expect(env.RATE_LIMIT_PER_MINUTE).toBe(300);
    expect(env.AUTH_RATE_LIMIT).toBe(30);
    expect(env.AUTH_REFRESH_RATE_LIMIT).toBe(300);
    expect(env.AUTH_ACCOUNT_RATE_LIMIT).toBe(10);
  });

  it('convierte los límites a número y AUTH_COOKIE_SECURE a booleano', () => {
    const env = validateEnv({
      ...base,
      AUTH_RATE_LIMIT: '3',
      AUTH_COOKIE_SECURE: 'false',
    });
    expect(env.AUTH_RATE_LIMIT).toBe(3);
    expect(env.AUTH_COOKIE_SECURE).toBe(false);
    expect(validateEnv({ ...base, AUTH_COOKIE_SECURE: 'true' })).toMatchObject({
      AUTH_COOKIE_SECURE: true,
    });
    expect(() =>
      validateEnv({ ...base, AUTH_COOKIE_SECURE: 'quizas' }),
    ).toThrow(/AUTH_COOKIE_SECURE/);
  });

  it('rechaza límites menores que 1', () => {
    expect(() => validateEnv({ ...base, AUTH_RATE_LIMIT: '0' })).toThrow(
      /AUTH_RATE_LIMIT/,
    );
  });

  it('rechaza TTL sin unidad válida', () => {
    expect(() => validateEnv({ ...base, JWT_REFRESH_TTL: '7w' })).toThrow(
      /JWT_REFRESH_TTL/,
    );
    expect(() => validateEnv({ ...base, JWT_ACCESS_TTL: '15' })).toThrow(
      /JWT_ACCESS_TTL/,
    );
    expect(() =>
      validateEnv({ ...base, JWT_REFRESH_ABSOLUTE_TTL: 'abc' }),
    ).toThrow(/JWT_REFRESH_ABSOLUTE_TTL/);
  });

  it('JWT_REFRESH_SECRET es opcional', () => {
    const { JWT_REFRESH_SECRET: _omit, ...rest } = base;
    expect(validateEnv(rest).JWT_REFRESH_SECRET).toBeUndefined();
  });

  it('falla si un secreto JWT es corto', () => {
    expect(() => validateEnv({ ...base, JWT_ACCESS_SECRET: 'corto' })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
  });
});
