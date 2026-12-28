import { applyDecorators, SetMetadata } from '@nestjs/common';
import { Public as PackagePublic } from '@nestjs/authentication';
import type { Permission } from './permissions.js';

export { CurrentUser } from '@nestjs/authentication';

/** Metadata propia, para no depender de constantes internas del paquete. */
export const IS_PUBLIC = 'cobros:is_public';
export const REQUIRED_PERMISSIONS = 'cobros:required_permissions';
export const REQUIRED_ANY_PERMISSIONS = 'cobros:required_any_permissions';
export const ANY_AUTHENTICATED = 'cobros:any_authenticated';
export const ALLOW_PENDING_PIN_CHANGE = 'cobros:allow_pending_pin_change';
export const AUTH_RATE_LIMIT_KIND = 'cobros:auth_rate_limit_kind';

export type AuthRateLimitKind = 'credentials' | 'refresh';

/** Sin autenticación: el `Public()` del paquete más la metadata propia. */
export const Public = () =>
  applyDecorators(PackagePublic(), SetMetadata(IS_PUBLIC, true));

/** Exige todos los permisos (AND). */
export const RequirePermissions = (
  permission: Permission,
  ...more: Permission[]
) => SetMetadata(REQUIRED_PERMISSIONS, [permission, ...more]);

/**
 * Basta alguno de los permisos (OR). Una ruta no puede tener además
 * `RequirePermissions` (el chequeo de arranque falla, ver AuthzModule).
 */
export const RequireAnyPermission = (
  permission: Permission,
  ...more: Permission[]
) => SetMetadata(REQUIRED_ANY_PERMISSIONS, [permission, ...more]);
/** Basta cualquier usuario autenticado. */
export const AnyAuthenticated = () => SetMetadata(ANY_AUTHENTICATED, true);

/** Deja pasar a usuarios con `mustChangePin` (solo `me` y `change-pin`). */
export const AllowPendingPinChange = () =>
  SetMetadata(ALLOW_PENDING_PIN_CHANGE, true);

/**
 * Activa el throttler de credenciales (login, change-pin) o el de
 * renovación (refresh, logout). Ver `common/throttling`.
 */
export const AuthRateLimit = (kind: AuthRateLimitKind) =>
  SetMetadata(AUTH_RATE_LIMIT_KIND, kind);
