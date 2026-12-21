import { AppConfig } from '../config/app-config.js';
import type { Env } from '../config/env.schema.js';
import { corsPolicyFrom, isOriginAllowed } from './cors.js';

describe('isOriginAllowed', () => {
  const dev = { isDevelopment: true, allowedOrigins: [] };
  const prod = {
    isDevelopment: false,
    allowedOrigins: ['https://app.example.com'],
  };

  it('permite localhost y 127.0.0.1 en cualquier puerto en development', () => {
    expect(isOriginAllowed('http://localhost:8080', dev)).toBe(true);
    expect(isOriginAllowed('http://localhost:54321', dev)).toBe(true);
    expect(isOriginAllowed('http://127.0.0.1:3001', dev)).toBe(true);
    expect(isOriginAllowed('http://localhost', dev)).toBe(true);
  });

  it('rechaza orígenes ajenos', () => {
    expect(isOriginAllowed('http://evil.example', dev)).toBe(false);
    expect(isOriginAllowed('http://localhost.evil.example', dev)).toBe(false);
    expect(isOriginAllowed('http://localhost:8080', prod)).toBe(false);
  });

  it('respeta CORS_ORIGINS', () => {
    expect(isOriginAllowed('https://app.example.com', prod)).toBe(true);
    expect(isOriginAllowed('https://otra.example.com', prod)).toBe(false);
  });

  it('deja pasar peticiones sin Origin', () => {
    expect(isOriginAllowed(undefined, prod)).toBe(true);
  });
});

describe('corsPolicyFrom', () => {
  function configFor(nodeEnv: Env['NODE_ENV'], corsOrigins: string[]) {
    return new AppConfig({
      get: (key: keyof Env) =>
        ({ NODE_ENV: nodeEnv, CORS_ORIGINS: corsOrigins })[key as string],
    } as unknown as ConstructorParameters<typeof AppConfig>[0]);
  }

  it('fuera de development solo acepta los CORS_ORIGINS exactos', () => {
    const policy = corsPolicyFrom(configFor('test', ['http://localhost:8080']));
    expect(policy).toEqual({
      isDevelopment: false,
      allowedOrigins: ['http://localhost:8080'],
    });
    expect(isOriginAllowed('http://localhost:8080', policy)).toBe(true);
    expect(isOriginAllowed('http://localhost:9999', policy)).toBe(false);
    expect(isOriginAllowed('http://evil.example', policy)).toBe(false);
  });

  it('en development confía en cualquier origen local', () => {
    const policy = corsPolicyFrom(configFor('development', []));
    expect(policy.isDevelopment).toBe(true);
    expect(isOriginAllowed('http://localhost:9999', policy)).toBe(true);
  });
});
