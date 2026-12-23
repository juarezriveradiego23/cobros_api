import { Body, Controller, Get, Param, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe.js';
import { auditRequestContext } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser, RequirePermissions } from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import {
  KardexQuery,
  MinimumDto,
  StockQuery,
  VariantOptionsQuery,
} from './dto/stock.dto.js';
import type {
  KardexPage,
  ProductStock,
  StockEntry,
  StockPage,
  VariantOptionPage,
  VariantStock,
} from './inventory.types.js';
import { StockService } from './stock.service.js';

/** Existencias, buscador de variantes, kardex y mínimos (design §9.2). */
@ApiTags('inventory')
@ApiBearerAuth()
@Controller('inventory')
export class InventoryController {
  constructor(private readonly stock: StockService) {}

  @Get('stock')
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: StockQuery,
  ): Promise<StockPage> {
    return this.stock.list(actor, query);
  }

  @Get('variants/:variantId/stock')
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  variantStock(
    @CurrentUser() actor: AuthUser,
    @Param('variantId', UuidParamPipe) variantId: string,
  ): Promise<VariantStock> {
    return this.stock.variantStock(actor, variantId);
  }

  @Get('products/:productId/stock')
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  productStock(
    @CurrentUser() actor: AuthUser,
    @Param('productId', UuidParamPipe) productId: string,
  ): Promise<ProductStock> {
    return this.stock.productStock(actor, productId);
  }

  @Get('warehouses/:warehouseId/variants')
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  variantOptions(
    @CurrentUser() actor: AuthUser,
    @Param('warehouseId', UuidParamPipe) warehouseId: string,
    @Query() query: VariantOptionsQuery,
  ): Promise<VariantOptionPage> {
    return this.stock.variantOptions(actor, warehouseId, query);
  }

  @Get('variants/:variantId/warehouses/:warehouseId/kardex')
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  kardex(
    @CurrentUser() actor: AuthUser,
    @Param('variantId', UuidParamPipe) variantId: string,
    @Param('warehouseId', UuidParamPipe) warehouseId: string,
    @Query() query: KardexQuery,
  ): Promise<KardexPage> {
    return this.stock.kardex(actor, variantId, warehouseId, query);
  }

  @Put('variants/:variantId/warehouses/:warehouseId/minimum')
  @RequirePermissions(PERMISSIONS.INVENTORY_ADJUST)
  setMinimum(
    @CurrentUser() actor: AuthUser,
    @Param('variantId', UuidParamPipe) variantId: string,
    @Param('warehouseId', UuidParamPipe) warehouseId: string,
    @Body() dto: MinimumDto,
    @Req() req: Request,
  ): Promise<StockEntry> {
    return this.stock.setMinimum(
      actor,
      variantId,
      warehouseId,
      dto,
      auditRequestContext(req),
    );
  }
}
