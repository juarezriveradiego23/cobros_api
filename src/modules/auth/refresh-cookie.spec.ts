import type { Response } from 'express';
import type { AppConfig } from '../../config/app-config.js';
import {
  buildRefreshCookieOptions,
  clearRefreshCookie,
  refreshCookieName,
  setRefreshCookie,
} from './refresh-cookie.js';

function configWith(secure: boolean): AppConfig {
  const values: Record<string, unknown> = {
    AUTH_COOKIE_SECURE: secure,
    JWT_REFRESH_TTL: '7d',
  };
  return { get: (key: string) => values[key] } as unknown as AppConfig;
}

describe('refresh cookie', () => {
  it('con AUTH_COOKIE_SECURE=true usa __Secure-cobros_rt y Secure', () => {
    const config = configWith(true);

    expect(refreshCookieName(config)).toBe('__Secure-cobros_rt');
    expect(buildRefreshCookieOptions(config)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/api/v1/auth',
      maxAge: 604_800_000,
    });
  });

  it('con AUTH_COOKIE_SECURE=false usa cobros_rt sin Secure', () => {
    const config = configWith(false);

    expect(refreshCookieName(config)).toBe('cobros_rt');
    expect(buildRefreshCookieOptions(config).secure).toBe(false);
    expect(buildRefreshCookieOptions(config).maxAge).toBe(604_800_000);
  });

  it('la crea y la borra con el mismo nombre y atributos', () => {
    const config = configWith(true);
    const res = { cookie: vi.fn(), clearCookie: vi.fn() };

    setRefreshCookie(res as unknown as Response, 'token', config);
    clearRefreshCookie(res as unknown as Response, config);

    expect(res.cookie).toHaveBeenCalledWith(
      '__Secure-cobros_rt',
      'token',
      buildRefreshCookieOptions(config),
    );
    expect(res.clearCookie).toHaveBeenCalledWith('__Secure-cobros_rt', {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/api/v1/auth',
    });
  });
});
