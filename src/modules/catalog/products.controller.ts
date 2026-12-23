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
import type {
  BarcodeLookup,
  ProductDetail,
  ProductPage,
  Variant,
} from './catalog.types.js';
import {
  CreateProductDto,
  CreateVariantDto,
  ListProductsQuery,
  UpdateProductDto,
} from './dto/products.dto.js';
import { ProductsService } from './products.service.js';
import { VariantsService } from './variants.service.js';

/**
 * Productos de la organización del actor (la organización sale del token).
 * `price` y `taxProfile` exigen además `prices.update`.
 */
@ApiTags('catalog')
@ApiBearerAuth()
@Controller('products')
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly variants: VariantsService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: ListProductsQuery,
  ): Promise<ProductPage> {
    return this.products.list(actor, query);
  }

  /** Búsqueda exacta del POS (distingue mayúsculas). */
  @Get('by-barcode/:code')
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  lookupByBarcode(
    @CurrentUser() actor: AuthUser,
    @Param('code') code: string,
  ): Promise<BarcodeLookup> {
    return this.products.lookupByBarcode(actor, code);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<ProductDetail> {
    return this.products.get(actor, id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.PRODUCTS_CREATE)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateProductDto,
    @Req() req: Request,
  ): Promise<ProductDetail> {
    return this.products.create(actor, dto, auditRequestContext(req));
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdateProductDto,
    @Req() req: Request,
  ): Promise<ProductDetail> {
    return this.products.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PRODUCTS_DEACTIVATE)
  deactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<ProductDetail> {
    return this.products.setActive(actor, id, false, auditRequestContext(req));
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PRODUCTS_DEACTIVATE)
  reactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<ProductDetail> {
    return this.products.setActive(actor, id, true, auditRequestContext(req));
  }

  @Post(':id/variants')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  addVariant(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: CreateVariantDto,
    @Req() req: Request,
  ): Promise<Variant> {
    return this.variants.create(actor, id, dto, auditRequestContext(req));
  }
}
