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
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe.js';
import { auditRequestContext } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser, RequirePermissions } from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { respond } from '../inventory/command-response.js';
import { IdempotencyKey } from '../inventory/idempotency-key.decorator.js';
import {
  AuthorizeDto,
  DirectReceiptDto,
  PurchaseOrderDraftDto,
  PurchaseOrdersQuery,
  ReasonDto,
  ReceiveDto,
} from './dto/purchase-orders.dto.js';
import { GoodsReceiptsService } from './goods-receipts.service.js';
import { PurchaseOrdersService } from './purchase-orders.service.js';
import type {
  PurchaseOrderDetail,
  PurchaseOrderPage,
  ReceiptOperationResult,
} from './purchases.types.js';

/**
 * Órdenes de compra (design de compras §5). Los comandos con
 * `Idempotency-Key` responden 200 en la primera llamada y en la repetición
 * (`@HttpCode(OK)`); `respond` solo agrega `Idempotent-Replayed: true`.
 */
@ApiTags('purchases')
@ApiBearerAuth()
@Controller('purchase-orders')
export class PurchaseOrdersController {
  constructor(
    private readonly orders: PurchaseOrdersService,
    private readonly receipts: GoodsReceiptsService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PURCHASES_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: PurchaseOrdersQuery,
  ): Promise<PurchaseOrderPage> {
    return this.orders.list(actor, query);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.PURCHASES_READ)
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<PurchaseOrderDetail> {
    return this.orders.get(actor, id);
  }

  @Post()
  @RequirePermissions(
    PERMISSIONS.PURCHASES_CREATE,
    PERMISSIONS.INVENTORY_READ_COSTS,
  )
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: PurchaseOrderDraftDto,
    @Req() req: Request,
  ): Promise<PurchaseOrderDetail> {
    return this.orders.create(actor, dto, auditRequestContext(req));
  }

  @Put(':id')
  @RequirePermissions(
    PERMISSIONS.PURCHASES_CREATE,
    PERMISSIONS.INVENTORY_READ_COSTS,
  )
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: PurchaseOrderDraftDto,
    @Req() req: Request,
  ): Promise<PurchaseOrderDetail> {
    return this.orders.update(actor, id, dto, auditRequestContext(req));
  }

  /** Sin `@HttpCode`: 201 en la primera llamada y en la repetición (como `POST /sales`). */
  @Post('direct')
  @RequirePermissions(
    PERMISSIONS.PURCHASES_RECEIVE_DIRECT,
    PERMISSIONS.INVENTORY_READ_COSTS,
  )
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async receiveDirect(
    @CurrentUser() actor: AuthUser,
    @Body() dto: DirectReceiptDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ReceiptOperationResult> {
    return respond(
      res,
      await this.receipts.receiveDirect(
        actor,
        dto,
        key,
        auditRequestContext(req),
      ),
    );
  }

  /** Recepción a ciegas: no exige `inventory.read_costs` (RN-47). */
  @Post(':id/receipts')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PURCHASES_RECEIVE)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async receive(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: ReceiveDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ReceiptOperationResult> {
    return respond(
      res,
      await this.receipts.receive(actor, id, dto, key, auditRequestContext(req)),
    );
  }

  @Post(':id/authorize')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(
    PERMISSIONS.PURCHASES_APPROVE,
    PERMISSIONS.INVENTORY_READ_COSTS,
  )
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async authorize(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: AuthorizeDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PurchaseOrderDetail> {
    return respond(
      res,
      await this.orders.authorize(actor, id, dto, key, auditRequestContext(req)),
    );
  }

  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PURCHASES_CANCEL)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async close(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: ReasonDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PurchaseOrderDetail> {
    return respond(
      res,
      await this.orders.close(actor, id, dto, key, auditRequestContext(req)),
    );
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PURCHASES_CANCEL)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async cancel(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: ReasonDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PurchaseOrderDetail> {
    return respond(
      res,
      await this.orders.cancel(actor, id, dto, key, auditRequestContext(req)),
    );
  }
}
