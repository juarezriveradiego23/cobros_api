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
import { StatusQuery } from '../catalog/dto/common.dto.js';
import {
  CreateWarehouseDto,
  UpdateWarehouseDto,
} from './dto/warehouses.dto.js';
import type { WarehouseInfo } from './inventory.types.js';
import { WarehousesService } from './warehouses.service.js';

/** Almacenes de la organización del actor (design §5.7, §9.2). */
@ApiTags('inventory')
@ApiBearerAuth()
@Controller('warehouses')
export class WarehousesController {
  constructor(private readonly warehouses: WarehousesService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: StatusQuery,
  ): Promise<WarehouseInfo[]> {
    return this.warehouses.list(actor, query.status);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<WarehouseInfo> {
    return this.warehouses.get(actor, id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.WAREHOUSES_MANAGE)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateWarehouseDto,
    @Req() req: Request,
  ): Promise<WarehouseInfo> {
    return this.warehouses.create(actor, dto, auditRequestContext(req));
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.WAREHOUSES_MANAGE)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdateWarehouseDto,
    @Req() req: Request,
  ): Promise<WarehouseInfo> {
    return this.warehouses.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.WAREHOUSES_MANAGE)
  deactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<WarehouseInfo> {
    return this.warehouses.setActive(
      actor,
      id,
      false,
      auditRequestContext(req),
    );
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.WAREHOUSES_MANAGE)
  reactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<WarehouseInfo> {
    return this.warehouses.setActive(actor, id, true, auditRequestContext(req));
  }
}
