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
import type { CategoryInfo } from './catalog.types.js';
import { StatusQuery } from './dto/common.dto.js';
import { CreateCategoryDto, UpdateCategoryDto } from './dto/taxonomy.dto.js';
import { CategoriesService } from './categories.service.js';

@ApiTags('catalog')
@ApiBearerAuth()
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: StatusQuery,
  ): Promise<CategoryInfo[]> {
    return this.categories.list(actor, query.status);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.CATEGORIES_MANAGE)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateCategoryDto,
    @Req() req: Request,
  ): Promise<CategoryInfo> {
    return this.categories.create(actor, dto, auditRequestContext(req));
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.CATEGORIES_MANAGE)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdateCategoryDto,
    @Req() req: Request,
  ): Promise<CategoryInfo> {
    return this.categories.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.CATEGORIES_MANAGE)
  deactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<CategoryInfo> {
    return this.categories.setActive(
      actor,
      id,
      false,
      auditRequestContext(req),
    );
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.CATEGORIES_MANAGE)
  reactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<CategoryInfo> {
    return this.categories.setActive(actor, id, true, auditRequestContext(req));
  }
}
