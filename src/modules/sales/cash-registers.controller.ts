import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe.js';
import { auditRequestContext } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  CurrentUser,
  RequireAnyPermission,
  RequirePermissions,
} from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { CashRegistersService } from './cash-registers.service.js';
import {
  CashRegistersQuery,
  CreateCashRegisterDto,
  UpdateCashRegisterDto,
} from './dto/cash.dto.js';
import type { CashRegisterView } from './sales.types.js';

/** Cajas (design §5.2, §8.1). */
@ApiTags('cash')
@ApiBearerAuth()
@Controller('cash-registers')
export class CashRegistersController {
  constructor(private readonly registers: CashRegistersService) {}

  @Get()
  @RequireAnyPermission(
    PERMISSIONS.CASH_OPEN,
    PERMISSIONS.CASH_REGISTERS_MANAGE,
    PERMISSIONS.REPORTS_CASH,
  )
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: CashRegistersQuery,
  ): Promise<CashRegisterView[]> {
    return this.registers.list(actor, query);
  }

  @Get(':id')
  @RequireAnyPermission(
    PERMISSIONS.CASH_OPEN,
    PERMISSIONS.CASH_REGISTERS_MANAGE,
    PERMISSIONS.REPORTS_CASH,
  )
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<CashRegisterView> {
    return this.registers.get(actor, id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.CASH_REGISTERS_MANAGE)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateCashRegisterDto,
    @Req() req: Request,
  ): Promise<CashRegisterView> {
    return this.registers.create(actor, dto, auditRequestContext(req));
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.CASH_REGISTERS_MANAGE)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdateCashRegisterDto,
    @Req() req: Request,
  ): Promise<CashRegisterView> {
    return this.registers.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.CASH_REGISTERS_MANAGE)
  deactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<CashRegisterView> {
    return this.registers.setActive(actor, id, false, auditRequestContext(req));
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.CASH_REGISTERS_MANAGE)
  reactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<CashRegisterView> {
    return this.registers.setActive(actor, id, true, auditRequestContext(req));
  }
}
