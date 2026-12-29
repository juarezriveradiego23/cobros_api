import { Module, type OnApplicationBootstrap } from '@nestjs/common';
import {
  DiscoveryModule,
  DiscoveryService,
  MetadataScanner,
  Reflector,
} from '@nestjs/core';
import {
  findConflictingRoutes,
  findUndeclaredRoutes,
} from './route-declarations.js';

/**
 * Comprobación al arrancar: si algún endpoint no declara cómo se autoriza, la
 * app no arranca. Un endpoint olvidado falla en desarrollo y en las e2e.
 *
 * Los guards (PinChangeGuard, PermissionsGuard) se registran en AppModule,
 * junto a los demás APP_GUARD, para fijar su orden en un solo sitio.
 */
@Module({ imports: [DiscoveryModule] })
export class AuthzModule implements OnApplicationBootstrap {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    private readonly reflector: Reflector,
  ) {}

  onApplicationBootstrap(): void {
    const missing = findUndeclaredRoutes(
      this.discovery.getControllers(),
      this.scanner,
      this.reflector,
    );
    if (missing.length > 0) {
      throw new Error(
        `Rutas sin declaración de permisos (@Public, @RequirePermissions, @RequireAnyPermission o @AnyAuthenticated): ${missing.join(', ')}`,
      );
    }
    const conflicting = findConflictingRoutes(
      this.discovery.getControllers(),
      this.scanner,
      this.reflector,
    );
    if (conflicting.length > 0) {
      throw new Error(
        `Rutas con @RequirePermissions y @RequireAnyPermission a la vez: ${conflicting.join(', ')}`,
      );
    }
  }
}
