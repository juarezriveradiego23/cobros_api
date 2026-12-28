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
import {
  CurrentUser,
  RequireAnyPermission,
  RequirePermissions,
} from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { IdempotencyKey } from '../inventory/idempotency-key.decorator.js';
import { CashReportService } from './cash-report.service.js';
import { CashSessionsService } from './cash-sessions.service.js';
import { replayAware } from './replay-aware.js';
import {
  CashMovementDto,
  CashSessionsQuery,
  CloseCashSessionDto,
  OpenCashSessionDto,
} from './dto/cash.dto.js';
import type {
  CashMovementView,
  CashReport,
  CashSessionView,
  Page,
} from './sales.types.js';

/** Sesiones de caja, movimientos de efectivo, cierre y corte (design §5.2, §8). */
@ApiTags('cash')
@ApiBearerAuth()
@Controller('cash-sessions')
export class CashSessionsController {
  constructor(
    private readonly sessions: CashSessionsService,
    private readonly reports: CashReportService,
  ) {}

  @Post()
  @RequirePermissions(PERMISSIONS.CASH_OPEN)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async open(
    @CurrentUser() actor: AuthUser,
    @Body() dto: OpenCashSessionDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CashSessionView> {
    return replayAware(
      res,
      await this.sessions.open(actor, dto, key, auditRequestContext(req)),
    );
  }

  @Get('current')
  @RequirePermissions(PERMISSIONS.CASH_OPEN)
  current(@CurrentUser() actor: AuthUser): Promise<CashSessionView> {
    return this.sessions.current(actor);
  }

  @Get()
  @RequireAnyPermission(PERMISSIONS.REPORTS_CASH, PERMISSIONS.CASH_CLOSE)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: CashSessionsQuery,
  ): Promise<Page<CashSessionView>> {
    return this.sessions.list(actor, query);
  }

  @Get(':id')
  @RequireAnyPermission(PERMISSIONS.REPORTS_CASH, PERMISSIONS.CASH_CLOSE)
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<CashSessionView> {
    return this.sessions.get(actor, id);
  }

  @Get(':id/report')
  @RequireAnyPermission(PERMISSIONS.REPORTS_CASH, PERMISSIONS.CASH_CLOSE)
  report(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<CashReport> {
    return this.reports.report(actor, id);
  }

  @Post(':id/movements')
  @RequirePermissions(PERMISSIONS.CASH_MOVEMENTS)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async addMovement(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: CashMovementDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CashMovementView> {
    return replayAware(
      res,
      await this.sessions.addMovement(
        actor,
        id,
        dto,
        key,
        auditRequestContext(req),
      ),
    );
  }

  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(PERMISSIONS.CASH_CLOSE, PERMISSIONS.CASH_CLOSE_ANY)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async close(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: CloseCashSessionDto,
    @IdempotencyKey() key: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CashSessionView> {
    return replayAware(
      res,
      await this.sessions.close(actor, id, dto, key, auditRequestContext(req)),
    );
  }
}
