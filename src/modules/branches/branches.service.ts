import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuthUser } from '../auth/auth-user.js';

export interface BranchInfo {
  id: string;
  code: string;
  name: string;
}

@Injectable()
export class BranchesService {
  constructor(private readonly prisma: PrismaService) {}

  list(actor: AuthUser): Promise<BranchInfo[]> {
    return this.prisma.branch.findMany({
      where: { organizationId: actor.organizationId, isActive: true },
      select: { id: true, code: true, name: true },
      orderBy: { name: 'asc' },
    });
  }
}
