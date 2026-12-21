import {
  UnauthorizedException,
  type ExecutionContext,
  type Logger,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { AuthUser } from '../auth/auth-user.js';
import { IS_PUBLIC } from './decorators.js';

/** Metadata del handler, o de su clase si el handler no la declara. */
export function routeMetadata<T>(
  reflector: Reflector,
  key: string,
  context: ExecutionContext,
): T | undefined {
  return reflector.getAllAndOverride<T | undefined>(key, [
    context.getHandler(),
    context.getClass(),
  ]);
}

export function isPublicRoute(
  reflector: Reflector,
  context: ExecutionContext,
): boolean {
  return routeMetadata<boolean>(reflector, IS_PUBLIC, context) === true;
}

/**
 * El usuario que dejó AuthenticationGuard en `request.user`. Si falta en una
 * ruta protegida, el orden de los guards se rompió: se falla cerrado con 401.
 */
export function requireRequestUser(
  context: ExecutionContext,
  logger: Logger,
): AuthUser {
  const user = context
    .switchToHttp()
    .getRequest<{ user?: AuthUser | null }>().user;
  if (!user) {
    logger.error('guard sin usuario autenticado');
    throw new UnauthorizedException('Falta autenticación', {
      errorCode: 'missing_credentials',
    });
  }
  return user;
}
