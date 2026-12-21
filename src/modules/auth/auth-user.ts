import type { Permission } from '../authz/permissions.js';

/**
 * Usuario autenticado de cada petición. Lo arma `JwtAuth.validate()` desde la
 * BD (no desde el token), así que los roles y permisos siempre son los
 * actuales.
 */
export interface AuthUser {
  id: string;
  organizationId: string;
  username: string;
  sessionVersion: number;
  mustChangePin: boolean;
  /** Sucursal del empleado; `null` si el usuario no tiene perfil de empleado. */
  branchId: string | null;
  roleCodes: string[];
  permissions: ReadonlySet<Permission>;
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: AuthUser;
  }
}
