import {
  ForbiddenException,
  Logger,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthUser } from '../auth/auth-user.js';
import {
  AllowPendingPinChange,
  AnyAuthenticated,
  Public,
  RequirePermissions,
} from './decorators.js';
import { PinChangeGuard } from './pin-change.guard.js';

class TestController {
  @Public()
  open() {}

  @AnyAuthenticated()
  @AllowPendingPinChange()
  me() {}

  @RequirePermissions('users.read')
  read() {}
}

function user(mustChangePin: boolean): AuthUser {
  return {
    id: 'u',
    organizationId: 'o',
    username: 'ana',
    sessionVersion: 1,
    mustChangePin,
    branchId: null,
    roleCodes: [],
    permissions: new Set(['users.read'] as const),
  };
}

function contextFor(
  handler: keyof TestController,
  requestUser: AuthUser | null | undefined,
): ExecutionContext {
  return {
    getHandler: () => TestController.prototype[handler],
    getClass: () => TestController,
    switchToHttp: () => ({ getRequest: () => ({ user: requestUser }) }),
  } as unknown as ExecutionContext;
}

describe('PinChangeGuard', () => {
  const guard = new PinChangeGuard(new Reflector());

  beforeAll(() => {
    Logger.overrideLogger(false);
  });

  it('deja pasar una ruta pública sin usuario', () => {
    expect(guard.canActivate(contextFor('open', undefined))).toBe(true);
  });

  it('sin mustChangePin deja pasar', () => {
    expect(guard.canActivate(contextFor('read', user(false)))).toBe(true);
  });

  it('con mustChangePin solo pasan las rutas con @AllowPendingPinChange', () => {
    expect(guard.canActivate(contextFor('me', user(true)))).toBe(true);
    const context = contextFor('read', user(true));
    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    try {
      guard.canActivate(context);
    } catch (e) {
      expect((e as ForbiddenException).getResponse()).toMatchObject({
        errorCode: 'pin_change_required',
      });
    }
  });

  it.each([null, undefined])(
    'sin request.user (%s) en ruta protegida: 401 missing_credentials (AC 19)',
    (missing) => {
      const context = contextFor('me', missing);
      expect(() => guard.canActivate(context)).toThrow(UnauthorizedException);
      try {
        guard.canActivate(context);
      } catch (e) {
        expect((e as UnauthorizedException).getResponse()).toMatchObject({
          statusCode: 401,
          errorCode: 'missing_credentials',
        });
      }
    },
  );
});
