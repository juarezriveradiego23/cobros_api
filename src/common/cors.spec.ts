import { isOriginAllowed } from './cors.js';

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
