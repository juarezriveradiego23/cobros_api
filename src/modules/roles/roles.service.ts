import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../auth/auth-user.js';

export interface RoleInfo {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  /** Códigos de permiso, ordenados. */
  permissions: string[];
}

@Injectable()
export class RolesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(actor: AuthUser): Promise<RoleInfo[]> {
    const roles = await this.prisma.role.findMany({
      where: { organizationId: actor.organizationId },
      select: {
        id: true,
        code: true,
        name: true,
        description: true,
        isSystem: true,
        rolePermissions: { select: { permission: { select: { code: true } } } },
      },
      orderBy: { code: 'asc' },
    });
    return roles.map(({ rolePermissions, ...role }) => ({
      ...role,
      permissions: rolePermissions.map((rp) => rp.permission.code).sort(),
    }));
  }
}
