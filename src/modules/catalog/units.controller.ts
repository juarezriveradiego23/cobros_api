import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe.js';
import { auditRequestContext } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser, RequirePermissions } from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import type { UnitInfo } from './catalog.types.js';
import { StatusQuery } from './dto/common.dto.js';
import { CreateUnitDto, UpdateUnitDto } from './dto/taxonomy.dto.js';
import { UnitsService } from './units.service.js';

@ApiTags('catalog')
@ApiBearerAuth()
@Controller('units')
export class UnitsController {
  constructor(private readonly units: UnitsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: StatusQuery,
  ): Promise<UnitInfo[]> {
    return this.units.list(actor, query.status);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.UNITS_MANAGE)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateUnitDto,
    @Req() req: Request,
  ): Promise<UnitInfo> {
    return this.units.create(actor, dto, auditRequestContext(req));
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.UNITS_MANAGE)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdateUnitDto,
    @Req() req: Request,
  ): Promise<UnitInfo> {
    return this.units.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.UNITS_MANAGE)
  deactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<UnitInfo> {
    return this.units.setActive(actor, id, false, auditRequestContext(req));
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.UNITS_MANAGE)
  reactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<UnitInfo> {
    return this.units.setActive(actor, id, true, auditRequestContext(req));
  }
}
