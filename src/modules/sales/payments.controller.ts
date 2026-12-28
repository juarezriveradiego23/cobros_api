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
import { PendingTransfersQuery, RejectPaymentDto } from './dto/payments.dto.js';
import { PaymentsService } from './payments.service.js';
import { replayAware } from './replay-aware.js';
import type { Page, PaymentView, PendingTransferRow } from './sales.types.js';

/** Transferencias por verificar, verificar y rechazar (design §5.2, §6.3). */
@ApiTags('payments')
@ApiBearerAuth()
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('pending-transfers')
  @RequirePermissions(PERMISSIONS.PAYMENTS_VERIFY)
  pendingTransfers(
    @CurrentUser() actor: AuthUser,
    @Query() query: PendingTransfersQuery,
  ): Promise<Page<PendingTransferRow>> {
    return this.payments.pendingTransfers(actor, query);
  }

  @Post(':id/verify')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PAYMENTS_VERIFY)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async verify(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PaymentView> {
    return replayAware(
      res,
      await this.payments.decide(
        actor,
        id,
        'verify',
        null,
        key,
        auditRequestContext(req),
      ),
    );
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PAYMENTS_VERIFY)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async reject(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: RejectPaymentDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PaymentView> {
    return replayAware(
      res,
      await this.payments.decide(
        actor,
        id,
        'reject',
        dto.reason,
        key,
        auditRequestContext(req),
      ),
    );
  }
}
