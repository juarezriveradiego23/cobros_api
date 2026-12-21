import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import type { MetadataScanner, Reflector } from '@nestjs/core';
import {
  ANY_AUTHENTICATED,
  IS_PUBLIC,
  REQUIRED_PERMISSIONS,
} from './decorators.js';

const DECLARATIONS = [IS_PUBLIC, REQUIRED_PERMISSIONS, ANY_AUTHENTICATED];

export interface ControllerRef {
  metatype: unknown;
  instance: unknown;
}

/**
 * Handlers HTTP que no declaran `@Public()`, `@RequirePermissions()` ni
 * `@AnyAuthenticated()` (ni en el método ni en su clase), como
 * `Clase.método`.
 */
export function findUndeclaredRoutes(
  controllers: readonly ControllerRef[],
  scanner: MetadataScanner,
  reflector: Reflector,
): string[] {
  const missing: string[] = [];
  for (const { metatype, instance } of controllers) {
    if (typeof metatype !== 'function' || !instance) {
      continue;
    }
    const prototype = Object.getPrototypeOf(instance) as Record<
      string,
      unknown
    >;
    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = prototype[name];
      if (
        typeof handler !== 'function' ||
        Reflect.getMetadata(PATH_METADATA, handler) === undefined ||
        Reflect.getMetadata(METHOD_METADATA, handler) === undefined
      ) {
        continue;
      }
      const declared = DECLARATIONS.some(
        (key) =>
          reflector.getAllAndOverride(key, [handler, metatype]) !== undefined,
      );
      if (!declared) {
        missing.push(`${metatype.name}.${name}`);
      }
    }
  }
  return missing;
}
