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
import { CurrentUser, RequirePermissions } from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import {
  CreateUserDto,
  ListUsersQuery,
  ResetPinDto,
  UpdateUserDto,
} from './dto/users.dto.js';
import { UsersService } from './users.service.js';
import type { UserDetail, UserPage } from './users.types.js';

/**
 * Usuarios de la organización del actor (la organización sale del token,
 * nunca del cuerpo). Las respuestas nunca incluyen el hash del PIN.
 */
@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.USERS_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: ListUsersQuery,
  ): Promise<UserPage> {
    return this.users.list(actor, query);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.USERS_READ)
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<UserDetail> {
    return this.users.get(actor, id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.USERS_CREATE)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateUserDto,
    @Req() req: Request,
  ): Promise<UserDetail> {
    return this.users.create(actor, dto, auditRequestContext(req));
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.USERS_UPDATE)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdateUserDto,
    @Req() req: Request,
  ): Promise<UserDetail> {
    return this.users.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.USERS_DEACTIVATE)
  deactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<UserDetail> {
    return this.users.deactivate(actor, id, auditRequestContext(req));
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.USERS_DEACTIVATE)
  reactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<UserDetail> {
    return this.users.reactivate(actor, id, auditRequestContext(req));
  }

  @Post(':id/reset-pin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(PERMISSIONS.USERS_RESET_PIN)
  resetPin(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: ResetPinDto,
    @Req() req: Request,
  ): Promise<void> {
    return this.users.resetPin(actor, id, dto, auditRequestContext(req));
  }
}
