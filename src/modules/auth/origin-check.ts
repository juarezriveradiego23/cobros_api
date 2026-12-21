import { ForbiddenException } from '@nestjs/common';
import { corsPolicyFrom, isOriginAllowed } from '../../common/cors.js';
import type { AppConfig } from '../../config/app-config.js';

/**
 * Cliente web (login, refresh, logout, change-pin): exige `Origin` presente y
 * permitido por la misma política que CORS. Fuera de development solo cuentan
 * los CORS_ORIGINS exactos; en development cualquier origen local.
 */
export function assertWebOrigin(
  req: { headers: { origin?: string } },
  config: AppConfig,
): void {
  const origin = req.headers.origin;
  if (!origin || !isOriginAllowed(origin, corsPolicyFrom(config))) {
    throw new ForbiddenException('Origen no permitido', {
      errorCode: 'origin_not_allowed',
    });
  }
}
