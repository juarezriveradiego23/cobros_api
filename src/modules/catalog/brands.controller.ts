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
import type { BrandInfo } from './catalog.types.js';
import { StatusQuery } from './dto/common.dto.js';
import { CreateBrandDto, UpdateBrandDto } from './dto/taxonomy.dto.js';
import { BrandsService } from './brands.service.js';

@ApiTags('catalog')
@ApiBearerAuth()
@Controller('brands')
export class BrandsController {
  constructor(private readonly brands: BrandsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: StatusQuery,
  ): Promise<BrandInfo[]> {
    return this.brands.list(actor, query.status);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.BRANDS_MANAGE)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateBrandDto,
    @Req() req: Request,
  ): Promise<BrandInfo> {
    return this.brands.create(actor, dto, auditRequestContext(req));
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.BRANDS_MANAGE)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdateBrandDto,
    @Req() req: Request,
  ): Promise<BrandInfo> {
    return this.brands.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.BRANDS_MANAGE)
  deactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<BrandInfo> {
    return this.brands.setActive(actor, id, false, auditRequestContext(req));
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.BRANDS_MANAGE)
  reactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<BrandInfo> {
    return this.brands.setActive(actor, id, true, auditRequestContext(req));
  }
}
