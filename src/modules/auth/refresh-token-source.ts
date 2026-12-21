import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import type { AppConfig } from '../../config/app-config.js';
import type { ClientKind } from './client-kind.js';
import { assertWebOrigin } from './origin-check.js';
import { readRefreshCookie } from './refresh-cookie.js';

/**
 * De dónde sale el refresh token en `refresh` y `logout`:
 *
 * 1. Web: `Origin` permitido (si no, 403 `origin_not_allowed`) y la cookie;
 *    el body se ignora.
 * 2. Nativo con `body.refreshToken`: ese.
 * 3. Nativo sin body pero con la cookie: 403 `csrf_header_required`.
 * 4. Nativo sin body ni cookie: 400 `refresh_token_required` si `required`
 *    (refresh); `undefined` si no (logout responde 204).
 *
 * En web sin cookie devuelve `undefined`: refresh responde 401 y logout 204.
 */
export function refreshTokenFrom(
  req: Request,
  bodyToken: string | undefined,
  client: ClientKind,
  config: AppConfig,
  { required }: { required: boolean },
): string | undefined {
  if (client === 'web') {
    assertWebOrigin(req, config);
    return readRefreshCookie(req, config);
  }
  if (bodyToken !== undefined) {
    return bodyToken;
  }
  if (readRefreshCookie(req, config) !== undefined) {
    throw new ForbiddenException(
      'Falta la cabecera X-Cobros-Client para usar la cookie de sesión',
      { errorCode: 'csrf_header_required' },
    );
  }
  if (required) {
    throw new BadRequestException('Falta el refresh token', {
      errorCode: 'refresh_token_required',
    });
  }
  return undefined;
}
