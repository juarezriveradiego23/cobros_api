import {
  ForbiddenException,
  Injectable,
  Logger,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALLOW_PENDING_PIN_CHANGE } from './decorators.js';
import {
  isPublicRoute,
  requireRequestUser,
  routeMetadata,
} from './route-metadata.js';

/**
 * Con `mustChangePin`, solo pasan las rutas con `@AllowPendingPinChange()`
 * (`me`, `change-pin`); las demás responden 403 `pin_change_required`.
 */
@Injectable()
export class PinChangeGuard implements CanActivate {
  private readonly logger = new Logger(PinChangeGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (isPublicRoute(this.reflector, context)) {
      return true;
    }
    const user = requireRequestUser(context, this.logger);
    if (
      user.mustChangePin &&
      routeMetadata<boolean>(
        this.reflector,
        ALLOW_PENDING_PIN_CHANGE,
        context,
      ) !== true
    ) {
      throw new ForbiddenException('Debes cambiar tu PIN para continuar', {
        errorCode: 'pin_change_required',
      });
    }
    return true;
  }
}
