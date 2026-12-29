import { Controller, Get, Post } from '@nestjs/common';
import { MetadataScanner, Reflector } from '@nestjs/core';
import {
  AnyAuthenticated,
  Public,
  RequireAnyPermission,
  RequirePermissions,
} from './decorators.js';
import {
  findConflictingRoutes,
  findUndeclaredRoutes,
} from './route-declarations.js';

@Controller('declared')
class DeclaredController {
  @Get()
  @Public()
  open() {}

  @Get('me')
  @AnyAuthenticated()
  me() {}

  @Post()
  @RequirePermissions('users.create')
  create() {}

  @Get('any')
  @RequireAnyPermission('cash.open', 'reports.cash')
  anyOf() {}

  /** No es un handler HTTP: no cuenta. */
  helper() {}
}

@Controller('class-level')
@RequirePermissions('roles.read')
class ClassLevelController {
  @Get()
  list() {}
}

@Controller('both')
class BothController {
  @Get()
  @RequirePermissions('users.read')
  @RequireAnyPermission('cash.open', 'reports.cash')
  both() {}

  @Get('one')
  @RequireAnyPermission('cash.open')
  one() {}
}

@Controller('mixed')
@RequirePermissions('roles.read')
class MixedController {
  @Get()
  @RequireAnyPermission('cash.open')
  list() {}
}

@Controller('forgotten')
class ForgottenController {
  @Get()
  list() {}

  @Post()
  @Public()
  open() {}

  @Post('other')
  other() {}
}

function refs(...controllers: (new () => object)[]) {
  return controllers.map((metatype) => ({
    metatype,
    instance: new metatype(),
  }));
}

describe('findUndeclaredRoutes', () => {
  const scanner = new MetadataScanner();
  const reflector = new Reflector();

  it('acepta handlers con declaración en el método o en la clase', () => {
    expect(
      findUndeclaredRoutes(
        refs(DeclaredController, ClassLevelController),
        scanner,
        reflector,
      ),
    ).toEqual([]);
  });

  it('lista los handlers sin declaración', () => {
    expect(
      findUndeclaredRoutes(
        refs(DeclaredController, ForgottenController),
        scanner,
        reflector,
      ),
    ).toEqual(['ForgottenController.list', 'ForgottenController.other']);
  });

  it('@RequireAnyPermission cuenta como declaración', () => {
    expect(
      findUndeclaredRoutes(
        refs(BothController, MixedController),
        scanner,
        reflector,
      ),
    ).toEqual([]);
  });

  it('lista las rutas con RequirePermissions y RequireAnyPermission (método o clase)', () => {
    expect(
      findConflictingRoutes(
        refs(
          DeclaredController,
          ClassLevelController,
          BothController,
          MixedController,
        ),
        scanner,
        reflector,
      ),
    ).toEqual(['BothController.both', 'MixedController.list']);
  });
});
