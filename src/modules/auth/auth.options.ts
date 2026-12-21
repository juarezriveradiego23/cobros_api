import type {
  AuthenticationModuleOptions,
  Duration,
} from '@nestjs/authentication';
import type { AppConfig } from '../../config/app-config.js';

/**
 * Opciones de `AuthenticationModule`: access JWT HS256 y refresh opaco
 * rotativo. Los TTL ya los validó `validateEnv` con `^\d+(ms|s|m|h|d)$`.
 */
export function authenticationOptions(
  config: AppConfig,
): AuthenticationModuleOptions {
  return {
    accessToken: {
      key: config.get('JWT_ACCESS_SECRET'),
      issuer: 'cobros-api',
      audience: 'cobros-app',
      ttl: config.get('JWT_ACCESS_TTL') as Duration,
    },
    refreshToken: {
      ttl: config.get('JWT_REFRESH_TTL') as Duration,
      absoluteTtl: config.get('JWT_REFRESH_ABSOLUTE_TTL') as Duration,
    },
  };
}
