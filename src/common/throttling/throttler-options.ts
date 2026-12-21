import type { ExecutionContext } from '@nestjs/common';
import {
  minutes,
  normalizeIp,
  type ThrottlerModuleOptions,
} from '@nestjs/throttler';
import type { AppConfig } from '../../config/app-config.js';
import {
  AUTH_RATE_LIMIT_KIND,
  type AuthRateLimitKind,
} from '../../modules/authz/decorators.js';

const IPV6_SUBNET_PREFIX = 64;

function rateLimitKind(
  context: ExecutionContext,
): AuthRateLimitKind | undefined {
  return Reflect.getMetadata(AUTH_RATE_LIMIT_KIND, context.getHandler()) as
    AuthRateLimitKind | undefined;
}

function body(context: ExecutionContext): Record<string, unknown> {
  const value: unknown = context
    .switchToHttp()
    .getRequest<{ body?: unknown }>().body;
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function normalized(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Throttlers en memoria (C.3). Se usa la clave por defecto del paquete
 * (clase, handler, throttler y tracker), sin `generateKey` propio: los
 * contadores son por endpoint e IP. Login y change-pin no comparten
 * contador; la protección principal ante fuerza bruta es el bloqueo en BD.
 * `refresh` existe para darle a refresh/logout un límite más alto que el de
 * credenciales (todas las cajas de una sucursal salen por la misma IP).
 */
export function throttlerOptions(config: AppConfig): ThrottlerModuleOptions {
  return {
    ipv6SubnetPrefix: IPV6_SUBNET_PREFIX,
    throttlers: [
      {
        name: 'default',
        ttl: minutes(1),
        limit: config.get('RATE_LIMIT_PER_MINUTE'),
      },
      {
        name: 'auth',
        ttl: minutes(15),
        limit: config.get('AUTH_RATE_LIMIT'),
        skipIf: (context) => rateLimitKind(context) !== 'credentials',
      },
      {
        name: 'refresh',
        ttl: minutes(15),
        limit: config.get('AUTH_REFRESH_RATE_LIMIT'),
        skipIf: (context) => rateLimitKind(context) !== 'refresh',
      },
      {
        // Por (organización, usuario, IP): solo el login trae `username`.
        name: 'account',
        ttl: minutes(15),
        limit: config.get('AUTH_ACCOUNT_RATE_LIMIT'),
        skipIf: (context) =>
          rateLimitKind(context) !== 'credentials' ||
          typeof body(context).username !== 'string',
        getTracker: (req: Record<string, any>, context) => {
          const { organizationCode, username } = body(context);
          return [
            normalized(organizationCode),
            normalized(username),
            normalizeIp(String(req.ip), IPV6_SUBNET_PREFIX),
          ].join('|');
        },
      },
    ],
  };
}
