import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser, RequirePermissions } from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { BranchesService, type BranchInfo } from './branches.service.js';

@ApiTags('branches')
@ApiBearerAuth()
@Controller('branches')
export class BranchesController {
  constructor(private readonly branches: BranchesService) {}

  /** Sucursales activas de la organización (formulario de usuarios). */
  @Get()
  @RequirePermissions(PERMISSIONS.BRANCHES_READ)
  list(@CurrentUser() actor: AuthUser): Promise<BranchInfo[]> {
    return this.branches.list(actor);
  }
}
