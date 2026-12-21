import { Controller, Get, Post } from '@nestjs/common';
import { MetadataScanner, Reflector } from '@nestjs/core';
import { AnyAuthenticated, Public, RequirePermissions } from './decorators.js';
import { findUndeclaredRoutes } from './route-declarations.js';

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

  /** No es un handler HTTP: no cuenta. */
  helper() {}
}

@Controller('class-level')
@RequirePermissions('roles.read')
class ClassLevelController {
  @Get()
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
});
