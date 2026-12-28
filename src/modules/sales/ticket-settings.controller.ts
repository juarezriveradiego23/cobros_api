import { Body, Controller, Get, Param, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe.js';
import { auditRequestContext } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser, RequirePermissions } from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import {
  BranchTicketSettingsDto,
  TicketSettingsDto,
} from './dto/ticket-settings.dto.js';
import type { TicketSettings } from './sales.types.js';
import { TicketSettingsService } from './ticket-settings.service.js';

/** Datos del ticket (design §5.2, §15.2). */
@ApiTags('sales')
@ApiBearerAuth()
@Controller('ticket-settings')
export class TicketSettingsController {
  constructor(private readonly settings: TicketSettingsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.TICKET_SETTINGS_MANAGE)
  get(@CurrentUser() actor: AuthUser): Promise<TicketSettings> {
    return this.settings.get(actor);
  }

  @Put()
  @RequirePermissions(PERMISSIONS.TICKET_SETTINGS_MANAGE)
  update(
    @CurrentUser() actor: AuthUser,
    @Body() dto: TicketSettingsDto,
    @Req() req: Request,
  ): Promise<TicketSettings> {
    return this.settings.update(actor, dto, auditRequestContext(req));
  }

  @Put('branches/:branchId')
  @RequirePermissions(PERMISSIONS.TICKET_SETTINGS_MANAGE)
  updateBranch(
    @CurrentUser() actor: AuthUser,
    @Param('branchId', UuidParamPipe) branchId: string,
    @Body() dto: BranchTicketSettingsDto,
    @Req() req: Request,
  ): Promise<TicketSettings> {
    return this.settings.updateBranch(
      actor,
      branchId,
      dto,
      auditRequestContext(req),
    );
  }
}
