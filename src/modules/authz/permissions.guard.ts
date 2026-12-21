import {
  ForbiddenException,
  Injectable,
  Logger,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ANY_AUTHENTICATED, REQUIRED_PERMISSIONS } from './decorators.js';
import type { Permission } from './permissions.js';
import {
  isPublicRoute,
  requireRequestUser,
  routeMetadata,
} from './route-metadata.js';

function permissionDenied(): ForbiddenException {
  return new ForbiddenException('No tienes permiso para esta operación', {
    errorCode: 'permission_denied',
  });
}

/**
 * Deniega por defecto: pasa con `@Public()`, con `@AnyAuthenticated()` o si
 * el usuario tiene todos los permisos de `@RequirePermissions(...)`. Una ruta
 * sin declaración responde 403 (y la app ni arranca, ver AuthzModule).
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  private readonly logger = new Logger(PermissionsGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (isPublicRoute(this.reflector, context)) {
      return true;
    }
    const user = requireRequestUser(context, this.logger);
    if (routeMetadata<boolean>(this.reflector, ANY_AUTHENTICATED, context)) {
      return true;
    }
    const required = routeMetadata<Permission[]>(
      this.reflector,
      REQUIRED_PERMISSIONS,
      context,
    );
    if (!required) {
      this.logger.error('ruta sin declaración de permisos');
      throw permissionDenied();
    }
    if (!required.every((permission) => user.permissions.has(permission))) {
      throw permissionDenied();
    }
    return true;
  }
}
