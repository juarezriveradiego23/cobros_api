import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe.js';
import { auditRequestContext } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser, RequirePermissions } from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { IdempotencyKey } from '../inventory/idempotency-key.decorator.js';
import { CancelSaleDto, ConfirmSaleDto, SalesQuery } from './dto/sales.dto.js';
import { replayAware } from './replay-aware.js';
import { SaleCancellationService } from './sale-cancellation.service.js';
import { SalesService } from './sales.service.js';
import type { Page, SaleDetail, SaleListRow } from './sales.types.js';

/** Ventas: confirmar, listar, detalle y cancelar (design §5.2, §6.1, §6.2). */
@ApiTags('sales')
@ApiBearerAuth()
@Controller('sales')
export class SalesController {
  constructor(
    private readonly sales: SalesService,
    private readonly cancellations: SaleCancellationService,
  ) {}

  /** 201 con el detalle; la repetición responde igual con `Idempotent-Replayed: true`. */
  @Post()
  @RequirePermissions(PERMISSIONS.SALES_CREATE)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async confirm(
    @CurrentUser() actor: AuthUser,
    @Body() dto: ConfirmSaleDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SaleDetail> {
    return replayAware(
      res,
      await this.sales.confirm(actor, dto, key, auditRequestContext(req)),
    );
  }

  @Get()
  @RequirePermissions(PERMISSIONS.SALES_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: SalesQuery,
  ): Promise<Page<SaleListRow>> {
    return this.sales.list(actor, query);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.SALES_READ)
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<SaleDetail> {
    return this.sales.get(actor, id);
  }

  /**
   * `sales.read` en la ruta; además `sales.cancel` o un supervisor con ese
   * permiso (si no, 403 `cancel_authorization_required`).
   */
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.SALES_READ)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async cancel(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: CancelSaleDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SaleDetail> {
    return replayAware(
      res,
      await this.cancellations.cancel(
        actor,
        id,
        dto,
        key,
        auditRequestContext(req),
      ),
    );
  }
}
