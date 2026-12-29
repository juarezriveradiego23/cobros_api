import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser, RequirePermissions } from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import { PosVariantsQuery, QuoteDto } from './dto/pos.dto.js';
import { PosService } from './pos.service.js';
import type {
  Page,
  PosSettings,
  PosVariant,
  SaleQuote,
} from './sales.types.js';

/** Punto de venta: ajustes, búsqueda, por código y cotización (design §15.1). */
@ApiTags('pos')
@ApiBearerAuth()
@Controller('pos')
export class PosController {
  constructor(private readonly pos: PosService) {}

  @Get('settings')
  @RequirePermissions(PERMISSIONS.SALES_CREATE)
  settings(@CurrentUser() actor: AuthUser): Promise<PosSettings> {
    return this.pos.settings(actor);
  }

  @Get('variants')
  @RequirePermissions(PERMISSIONS.SALES_CREATE)
  search(
    @CurrentUser() actor: AuthUser,
    @Query() query: PosVariantsQuery,
  ): Promise<Page<PosVariant>> {
    return this.pos.search(actor, query);
  }

  /** Sin pipe de validación: un código fuera de formato responde 404. */
  @Get('variants/by-code/:code')
  @RequirePermissions(PERMISSIONS.SALES_CREATE)
  byCode(
    @CurrentUser() actor: AuthUser,
    @Param('code') code: string,
  ): Promise<PosVariant> {
    return this.pos.byCode(actor, code);
  }

  @Post('quote')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.SALES_CREATE)
  quote(
    @CurrentUser() actor: AuthUser,
    @Body() dto: QuoteDto,
  ): Promise<SaleQuote> {
    return this.pos.quote(actor, dto);
  }
}

/** Formas de pago activas de la organización (design §5.2). */
@ApiTags('pos')
@ApiBearerAuth()
@Controller('payment-methods')
export class PaymentMethodsController {
  constructor(private readonly pos: PosService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SALES_CREATE)
  list(
    @CurrentUser() actor: AuthUser,
  ): Promise<{ code: string; name: string }[]> {
    return this.pos.paymentMethods(actor);
  }
}
