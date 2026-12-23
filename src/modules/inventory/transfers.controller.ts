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
import {
  ReceiveTransferDto,
  TransferDto,
  TransfersQuery,
} from './dto/transfers.dto.js';
import { IdempotencyKey } from './idempotency-key.decorator.js';
import type {
  CommandOutcome,
  OperationResult,
  TransferDetail,
  TransferPage,
} from './inventory.types.js';
import { TransfersService } from './transfers.service.js';

/** Transferencias entre almacenes (design §5.6, §9.2). */
@ApiTags('inventory')
@ApiBearerAuth()
@Controller('inventory/transfers')
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: TransfersQuery,
  ): Promise<TransferPage> {
    return this.transfers.list(actor, query);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<TransferDetail> {
    return this.transfers.get(actor, id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.INVENTORY_TRANSFER)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: TransferDto,
    @Req() req: Request,
  ): Promise<TransferDetail> {
    return this.transfers.create(actor, dto, auditRequestContext(req));
  }

  @Put(':id')
  @RequirePermissions(PERMISSIONS.INVENTORY_TRANSFER)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: TransferDto,
    @Req() req: Request,
  ): Promise<TransferDetail> {
    return this.transfers.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/send')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INVENTORY_TRANSFER)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async send(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationResult<TransferDetail>> {
    return respond(
      res,
      await this.transfers.send(actor, id, key, auditRequestContext(req)),
    );
  }

  @Post(':id/receive')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INVENTORY_TRANSFER)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async receive(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @IdempotencyKey() key: string,
    @Body() dto: ReceiveTransferDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationResult<TransferDetail>> {
    return respond(
      res,
      await this.transfers.receive(
        actor,
        id,
        key,
        dto,
        auditRequestContext(req),
      ),
    );
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INVENTORY_TRANSFER)
  cancel(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<TransferDetail> {
    return this.transfers.cancel(actor, id, auditRequestContext(req));
  }
}

/** `Idempotent-Replayed: true` solo en la repetición; el cuerpo nunca lleva `replayed`. */
function respond<T>(
  res: Response,
  { result, replayed }: CommandOutcome<T>,
): OperationResult<T> {
  if (replayed) {
    res.setHeader('Idempotent-Replayed', 'true');
  }
  return result;
}
