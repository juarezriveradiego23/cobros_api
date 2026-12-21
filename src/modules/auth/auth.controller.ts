import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AppConfig } from '../../config/app-config.js';
import {
  AllowPendingPinChange,
  AnyAuthenticated,
  AuthRateLimit,
  CurrentUser,
  Public,
} from '../authz/decorators.js';
import type { AuthUser } from './auth-user.js';
import { CLIENT_HEADER } from './auth.constants.js';
import { AuthService } from './auth.service.js';
import type { LoginResponse, Me, TokenResponse } from './auth.types.js';
import { resolveClientKind } from './client-kind.js';
import { ChangePinDto, LoginDto, RefreshDto } from './dto/auth.dto.js';
import { refreshTokenFrom } from './refresh-token-source.js';

/**
 * Endpoints de sesión. Cada handler que puede poner o borrar la cookie del
 * refresh le pasa su `res` a AuthService, que es quien la toca.
 */
@ApiTags('auth')
@ApiHeader({
  name: CLIENT_HEADER,
  required: false,
  description:
    '`web` para Flutter web: el refresh viaja en una cookie HttpOnly. Sin ella, en el cuerpo.',
})
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: AppConfig,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Public()
  @AuthRateLimit('credentials')
  login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    return this.auth.login(dto, resolveClientKind(req), res, req);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Public()
  @AuthRateLimit('refresh')
  refresh(
    @Body() dto: RefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenResponse> {
    const client = resolveClientKind(req);
    const token = refreshTokenFrom(req, dto.refreshToken, client, this.config, {
      required: true,
    });
    return this.auth.refresh(token, client, res);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Public()
  @AuthRateLimit('refresh')
  logout(
    @Body() dto: RefreshDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const client = resolveClientKind(req);
    const token = refreshTokenFrom(req, dto.refreshToken, client, this.config, {
      required: false,
    });
    return this.auth.logout(token, client, res);
  }

  @Get('me')
  @ApiBearerAuth()
  @AnyAuthenticated()
  @AllowPendingPinChange()
  me(@CurrentUser() user: AuthUser): Promise<Me> {
    return this.auth.me(user);
  }

  @Post('change-pin')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @AnyAuthenticated()
  @AllowPendingPinChange()
  @AuthRateLimit('credentials')
  changePin(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePinDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    return this.auth.changePin(user, dto, resolveClientKind(req), res, req);
  }
}
