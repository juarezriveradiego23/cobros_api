import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe.js';
import { auditRequestContext } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser, RequirePermissions } from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { BarcodesService } from './barcodes.service.js';
import type { PriceHistoryEntry, Variant } from './catalog.types.js';
import {
  AddBarcodeDto,
  SetPriceDto,
  UpdateVariantDto,
} from './dto/variants.dto.js';
import { VariantsService } from './variants.service.js';

/**
 * Variantes, su precio y sus códigos de barras. Cada sub-operación devuelve
 * la `Variant` completa.
 */
@ApiTags('catalog')
@ApiBearerAuth()
@Controller('variants')
export class VariantsController {
  constructor(
    private readonly variants: VariantsService,
    private readonly barcodes: BarcodesService,
  ) {}

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdateVariantDto,
    @Req() req: Request,
  ): Promise<Variant> {
    return this.variants.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PRODUCTS_DEACTIVATE)
  deactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<Variant> {
    return this.variants.setActive(actor, id, false, auditRequestContext(req));
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PRODUCTS_DEACTIVATE)
  reactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<Variant> {
    return this.variants.setActive(actor, id, true, auditRequestContext(req));
  }

  @Put(':id/price')
  @RequirePermissions(PERMISSIONS.PRICES_UPDATE)
  setPrice(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: SetPriceDto,
    @Req() req: Request,
  ): Promise<Variant> {
    return this.variants.setPrice(actor, id, dto, auditRequestContext(req));
  }

  @Get(':id/prices')
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  history(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<PriceHistoryEntry[]> {
    return this.variants.history(actor, id);
  }

  @Post(':id/barcodes')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  addBarcode(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: AddBarcodeDto,
    @Req() req: Request,
  ): Promise<Variant> {
    return this.barcodes.add(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/barcodes/generate')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  generateBarcode(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<Variant> {
    return this.barcodes.generate(actor, id, auditRequestContext(req));
  }

  @Post(':id/barcodes/:barcodeId/primary')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  setPrimaryBarcode(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Param('barcodeId', UuidParamPipe) barcodeId: string,
    @Req() req: Request,
  ): Promise<Variant> {
    return this.barcodes.setPrimary(
      actor,
      id,
      barcodeId,
      auditRequestContext(req),
    );
  }

  @Delete(':id/barcodes/:barcodeId')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  removeBarcode(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Param('barcodeId', UuidParamPipe) barcodeId: string,
    @Req() req: Request,
  ): Promise<Variant> {
    return this.barcodes.remove(actor, id, barcodeId, auditRequestContext(req));
  }
}
