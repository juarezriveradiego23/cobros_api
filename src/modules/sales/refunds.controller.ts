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
import {
  CompleteRefundDto,
  RefundsQuery,
  RejectRefundDto,
} from './dto/refunds.dto.js';
import { RefundsService } from './refunds.service.js';
import { replayAware } from './replay-aware.js';
import type { Page, RefundView } from './sales.types.js';

/** Reembolsos: listar, completar y rechazar (ventas.md, "Reembolsos"). */
@ApiTags('refunds')
@ApiBearerAuth()
@Controller('refunds')
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PAYMENTS_REFUND)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: RefundsQuery,
  ): Promise<Page<RefundView>> {
    return this.refunds.list(actor, query);
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PAYMENTS_REFUND)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async complete(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: CompleteRefundDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RefundView> {
    return replayAware(
      res,
      await this.refunds.decide(
        actor,
        id,
        {
          decision: 'complete',
          method: dto.method,
          reference: dto.reference,
          notes: dto.notes,
        },
        key,
        auditRequestContext(req),
      ),
    );
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PAYMENTS_REFUND)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async reject(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: RejectRefundDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RefundView> {
    return replayAware(
      res,
      await this.refunds.decide(
        actor,
        id,
        { decision: 'reject', reason: dto.reason },
        key,
        auditRequestContext(req),
      ),
    );
  }
}
