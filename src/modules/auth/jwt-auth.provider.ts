import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  JwtBearerProvider,
  type JwtClaims,
} from '@nestjs/authentication';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { Permission } from '../authz/permissions.js';
import type { AuthUser } from './auth-user.js';

const AUTH_USER_SELECT = {
  id: true,
  organizationId: true,
  username: true,
  status: true,
  sessionVersion: true,
  mustChangePin: true,
  organization: { select: { status: true } },
  employee: { select: { branchId: true } },
  userRoles: {
    select: {
      role: {
        select: {
          code: true,
          rolePermissions: {
            select: { permission: { select: { code: true } } },
          },
        },
      },
    },
  },
} satisfies Prisma.UserSelect;

/**
 * `Authorization: Bearer <jwt>`. Verifica con las opciones `accessToken` del
 * módulo y, en cada petición, carga el usuario con sus permisos. Rechaza el
 * token (401) si el usuario no existe, es de otra organización, está
 * inactivo, su organización está suspendida o su `sv` ya no coincide (reset,
 * cambio de PIN o desactivación).
 */
@Injectable()
export class JwtAuth extends JwtBearerProvider<AuthUser> {
  constructor(
    private readonly prisma: PrismaService,
    registry: AuthenticationRegistry,
  ) {
    super();
    // Sin esto AuthenticationGuard no tiene proveedores y todo responde 401.
    registry.registerProvider(this);
  }

  protected async validate(claims: JwtClaims): Promise<AuthUser | null> {
    if (typeof claims.sub !== 'string') {
      return null;
    }
    const user = await this.prisma.user.findUnique({
      where: { id: claims.sub },
      select: AUTH_USER_SELECT,
    });
    if (
      !user ||
      user.organizationId !== claims.org ||
      user.status !== 'active' ||
      user.organization.status !== 'active' ||
      user.sessionVersion !== claims.sv
    ) {
      return null;
    }
    const permissions = new Set<Permission>();
    for (const { role } of user.userRoles) {
      for (const { permission } of role.rolePermissions) {
        permissions.add(permission.code as Permission);
      }
    }
    return {
      id: user.id,
      organizationId: user.organizationId,
      username: user.username,
      sessionVersion: user.sessionVersion,
      mustChangePin: user.mustChangePin,
      branchId: user.employee?.branchId ?? null,
      roleCodes: user.userRoles.map(({ role }) => role.code),
      permissions,
    };
  }
}
