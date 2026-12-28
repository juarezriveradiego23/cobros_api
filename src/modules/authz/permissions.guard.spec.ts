import {
  ForbiddenException,
  Logger,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthUser } from '../auth/auth-user.js';
import {
  AnyAuthenticated,
  Public,
  RequireAnyPermission,
  RequirePermissions,
} from './decorators.js';
import { PermissionsGuard } from './permissions.guard.js';
import type { Permission } from './permissions.js';

class TestController {
  @Public()
  open() {}

  @AnyAuthenticated()
  any() {}

  @RequirePermissions('users.read')
  read() {}

  @RequirePermissions('users.read', 'users.create')
  create() {}

  @RequireAnyPermission('cash.open', 'reports.cash')
  anyOf() {}

  undeclared() {}
}

@RequirePermissions('roles.read')
class ClassLevelController {
  list() {}
}

function user(permissions: Permission[] = []): AuthUser {
  return {
    id: 'u',
    organizationId: 'o',
    username: 'ana',
    sessionVersion: 1,
    mustChangePin: false,
    branchId: null,
    roleCodes: [],
    permissions: new Set(permissions),
  };
}

function contextFor(
  controller: new () => object,
  handler: string,
  requestUser: AuthUser | null | undefined,
): ExecutionContext {
  const method = (controller.prototype as Record<string, unknown>)[handler];
  return {
    getHandler: () => method,
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => ({ user: requestUser }) }),
  } as unknown as ExecutionContext;
}

describe('PermissionsGuard', () => {
  const guard = new PermissionsGuard(new Reflector());

  beforeAll(() => {
    Logger.overrideLogger(false);
  });

  it('deja pasar una ruta pública sin usuario', () => {
    expect(guard.canActivate(contextFor(TestController, 'open', null))).toBe(
      true,
    );
  });

  it('con @AnyAuthenticated basta cualquier usuario', () => {
    expect(guard.canActivate(contextFor(TestController, 'any', user()))).toBe(
      true,
    );
  });

  it('con todos los permisos deja pasar', () => {
    const context = contextFor(
      TestController,
      'create',
      user(['users.read', 'users.create']),
    );
    expect(guard.canActivate(context)).toBe(true);
  });

  it('exige todos los permisos (AND): 403 permission_denied', () => {
    const context = contextFor(TestController, 'create', user(['users.read']));
    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    try {
      guard.canActivate(context);
    } catch (e) {
      expect((e as ForbiddenException).getResponse()).toMatchObject({
        errorCode: 'permission_denied',
      });
    }
  });

  it('con @RequireAnyPermission basta alguno (OR); sin ninguno 403 permission_denied', () => {
    for (const permissions of [
      ['cash.open'],
      ['reports.cash'],
      ['cash.open', 'reports.cash'],
    ] as Permission[][]) {
      expect(
        guard.canActivate(
          contextFor(TestController, 'anyOf', user(permissions)),
        ),
      ).toBe(true);
    }
    const context = contextFor(
      TestController,
      'anyOf',
      user(['users.read', 'cash.close']),
    );
    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
    try {
      guard.canActivate(context);
    } catch (e) {
      expect((e as ForbiddenException).getResponse()).toMatchObject({
        errorCode: 'permission_denied',
      });
    }
  });

  it('lee la declaración de la clase', () => {
    expect(
      guard.canActivate(
        contextFor(ClassLevelController, 'list', user(['roles.read'])),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(contextFor(ClassLevelController, 'list', user())),
    ).toThrow(ForbiddenException);
  });

  it('una ruta sin declaración responde 403', () => {
    expect(() =>
      guard.canActivate(
        contextFor(TestController, 'undeclared', user(['users.read'])),
      ),
    ).toThrow(ForbiddenException);
  });

  it.each([null, undefined])(
    'sin request.user (%s) en ruta protegida: 401 missing_credentials (AC 19)',
    (missing) => {
      const context = contextFor(TestController, 'read', missing);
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
