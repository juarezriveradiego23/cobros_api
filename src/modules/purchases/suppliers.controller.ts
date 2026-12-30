import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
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
import { SupplierDto, SuppliersQuery } from './dto/suppliers.dto.js';
import type { SupplierDetail, SupplierPage } from './purchases.types.js';
import { SuppliersService } from './suppliers.service.js';

/** Proveedores (design de compras §5, §5.3). */
@ApiTags('purchases')
@ApiBearerAuth()
@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SUPPLIERS_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: SuppliersQuery,
  ): Promise<SupplierPage> {
    return this.suppliers.list(actor, query);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.SUPPLIERS_READ)
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<SupplierDetail> {
    return this.suppliers.get(actor, id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.SUPPLIERS_MANAGE)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: SupplierDto,
    @Req() req: Request,
  ): Promise<SupplierDetail> {
    return this.suppliers.create(actor, dto, auditRequestContext(req));
  }

  @Put(':id')
  @RequirePermissions(PERMISSIONS.SUPPLIERS_MANAGE)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: SupplierDto,
    @Req() req: Request,
  ): Promise<SupplierDetail> {
    return this.suppliers.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.SUPPLIERS_MANAGE)
  deactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<SupplierDetail> {
    return this.suppliers.setActive(actor, id, false, auditRequestContext(req));
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.SUPPLIERS_MANAGE)
  reactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<SupplierDetail> {
    return this.suppliers.setActive(actor, id, true, auditRequestContext(req));
  }
}
