import type { CookieOptions, Request, Response } from 'express';
import { durationToMs } from '../../common/duration.js';
import type { AppConfig } from '../../config/app-config.js';
import {
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  REFRESH_COOKIE_SECURE_NAME,
} from './auth.constants.js';

/** `__Secure-cobros_rt` con AUTH_COOKIE_SECURE=true; `cobros_rt` si no (el prefijo exige Secure). */
export function refreshCookieName(config: AppConfig): string {
  return config.get('AUTH_COOKIE_SECURE')
    ? REFRESH_COOKIE_SECURE_NAME
    : REFRESH_COOKIE_NAME;
}

/**
 * Atributos de la cookie del refresh web. `maxAge` va en milisegundos
 * (Express escribe `Max-Age` en segundos).
 */
export function buildRefreshCookieOptions(config: AppConfig): CookieOptions {
  return {
    httpOnly: true,
    secure: config.get('AUTH_COOKIE_SECURE'),
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
    maxAge: durationToMs(config.get('JWT_REFRESH_TTL')),
  };
}

export function setRefreshCookie(
  res: Response,
  token: string,
  config: AppConfig,
): void {
  res.cookie(
    refreshCookieName(config),
    token,
    buildRefreshCookieOptions(config),
  );
}

/** Mismo nombre y atributos que al crearla, o el navegador no la borra. */
export function clearRefreshCookie(res: Response, config: AppConfig): void {
  const { maxAge: _maxAge, ...options } = buildRefreshCookieOptions(config);
  res.clearCookie(refreshCookieName(config), options);
}

export function readRefreshCookie(
  req: Request,
  config: AppConfig,
): string | undefined {
  const value: unknown = req.cookies?.[refreshCookieName(config)];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
