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
import { AdjustmentsService } from './adjustments.service.js';
import { AdjustmentDto, AdjustmentsQuery } from './dto/adjustments.dto.js';
import { IdempotencyKey } from './idempotency-key.decorator.js';
import type {
  AdjustmentDetail,
  AdjustmentPage,
  OperationResult,
} from './inventory.types.js';

/** Ajustes de inventario (design §5.5, §9.2). */
@ApiTags('inventory')
@ApiBearerAuth()
@Controller('inventory/adjustments')
export class AdjustmentsController {
  constructor(private readonly adjustments: AdjustmentsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: AdjustmentsQuery,
  ): Promise<AdjustmentPage> {
    return this.adjustments.list(actor, query);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.INVENTORY_READ)
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<AdjustmentDetail> {
    return this.adjustments.get(actor, id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.INVENTORY_ADJUST)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: AdjustmentDto,
    @Req() req: Request,
  ): Promise<AdjustmentDetail> {
    return this.adjustments.create(actor, dto, auditRequestContext(req));
  }

  @Put(':id')
  @RequirePermissions(PERMISSIONS.INVENTORY_ADJUST)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: AdjustmentDto,
    @Req() req: Request,
  ): Promise<AdjustmentDetail> {
    return this.adjustments.update(actor, id, dto, auditRequestContext(req));
  }

  /** La repetición con la misma clave responde igual, con `Idempotent-Replayed: true`. */
  @Post(':id/apply')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INVENTORY_ADJUST)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async apply(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OperationResult<AdjustmentDetail>> {
    const { result, replayed } = await this.adjustments.apply(
      actor,
      id,
      key,
      auditRequestContext(req),
    );
    if (replayed) {
      res.setHeader('Idempotent-Replayed', 'true');
    }
    return result;
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.INVENTORY_ADJUST)
  cancel(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<AdjustmentDetail> {
    return this.adjustments.cancel(actor, id, auditRequestContext(req));
  }
}
