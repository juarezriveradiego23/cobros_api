import type { Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import type { MetadataScanner, Reflector } from '@nestjs/core';
import {
  ANY_AUTHENTICATED,
  IS_PUBLIC,
  REQUIRED_ANY_PERMISSIONS,
  REQUIRED_PERMISSIONS,
} from './decorators.js';

const DECLARATIONS = [
  IS_PUBLIC,
  REQUIRED_PERMISSIONS,
  REQUIRED_ANY_PERMISSIONS,
  ANY_AUTHENTICATED,
];

type RouteHandler = (...args: never[]) => unknown;

export interface ControllerRef {
  metatype: unknown;
  instance: unknown;
}

/** Cada handler HTTP de `controllers` con su clase, como `Clase.método`. */
function* routeHandlers(
  controllers: readonly ControllerRef[],
  scanner: MetadataScanner,
): Generator<{ name: string; handler: RouteHandler; metatype: Type }> {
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
      yield {
        name: `${metatype.name}.${name}`,
        handler: handler as RouteHandler,
        metatype: metatype as Type,
      };
    }
  }
}

/**
 * Handlers HTTP que no declaran `@Public()`, `@RequirePermissions()`,
 * `@RequireAnyPermission()` ni `@AnyAuthenticated()` (ni en el método ni en
 * su clase), como `Clase.método`.
 */
export function findUndeclaredRoutes(
  controllers: readonly ControllerRef[],
  scanner: MetadataScanner,
  reflector: Reflector,
): string[] {
  const missing: string[] = [];
  for (const { name, handler, metatype } of routeHandlers(
    controllers,
    scanner,
  )) {
    const declared = DECLARATIONS.some(
      (key) =>
        reflector.getAllAndOverride(key, [handler, metatype]) !== undefined,
    );
    if (!declared) {
      missing.push(name);
    }
  }
  return missing;
}

/**
 * Handlers con `@RequirePermissions()` (AND) y `@RequireAnyPermission()` (OR)
 * a la vez (en el método, en la clase o uno en cada uno): ambiguos.
 */
export function findConflictingRoutes(
  controllers: readonly ControllerRef[],
  scanner: MetadataScanner,
  reflector: Reflector,
): string[] {
  const conflicting: string[] = [];
  for (const { name, handler, metatype } of routeHandlers(
    controllers,
    scanner,
  )) {
    const has = (key: string) =>
      reflector.getAllAndOverride(key, [handler, metatype]) !== undefined;
    if (has(REQUIRED_PERMISSIONS) && has(REQUIRED_ANY_PERMISSIONS)) {
      conflicting.push(name);
    }
  }
  return conflicting;
}
