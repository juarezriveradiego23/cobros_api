import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AuthenticationEvents,
  RefreshTokenError,
  TokenService,
  type AuthenticationEvent,
  type TokenPair,
} from '@nestjs/authentication';
import type { Request, Response } from 'express';
import type { Subscription } from 'rxjs';
import { AppConfig } from '../../config/app-config.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  AuditService,
  auditRequestContext,
  type AuditEntry,
} from '../audit/audit.service.js';
import type { AuthUser } from './auth-user.js';
import type { LoginResponse, Me, TokenResponse } from './auth.types.js';
import type { ClientKind } from './client-kind.js';
import type { ChangePinDto, LoginDto } from './dto/auth.dto.js';
import { assertWebOrigin } from './origin-check.js';
import { PinAttemptService } from './pin/pin-attempts.service.js';
import { PinHasher } from './pin/pin-hasher.js';
import { PinPolicy } from './pin/pin-policy.js';
import { clearRefreshCookie, setRefreshCookie } from './refresh-cookie.js';

const INVALID_CREDENTIALS_MESSAGE =
  'Usuario o PIN incorrectos. Después de 5 intentos fallidos la cuenta se bloquea 15 minutos.';

function invalidCredentials(): UnauthorizedException {
  return new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE, {
    errorCode: 'invalid_credentials',
  });
}

function invalidRefreshToken(): UnauthorizedException {
  return new UnauthorizedException('Sesión inválida, inicia sesión de nuevo', {
    errorCode: 'invalid_refresh_token',
  });
}

/** Claims de cada familia de refresh: no cambian mientras viva la familia. */
interface FamilyClaims extends Record<string, unknown> {
  org: string;
  sv: number;
  amr: string[];
}

const ME_SELECT = {
  id: true,
  username: true,
  mustChangePin: true,
  organization: { select: { id: true, code: true, name: true } },
  employee: {
    select: {
      id: true,
      employeeNumber: true,
      firstName: true,
      lastName: true,
      branch: { select: { id: true, code: true, name: true } },
    },
  },
  userRoles: {
    select: {
      role: {
        select: {
          code: true,
          name: true,
          rolePermissions: {
            select: { permission: { select: { code: true } } },
          },
        },
      },
    },
  },
} satisfies Prisma.UserSelect;

/**
 * Login con usuario + PIN, refresh rotativo, logout, sesión actual y cambio
 * de PIN. Es la única capa que pone o borra la cookie del refresh, y solo con
 * el cliente web (el controlador le pasa su `res`).
 */
@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthService.name);
  /** Auditorías asíncronas de eventos del paquete aún en curso. */
  private readonly pending = new Set<Promise<void>>();
  private subscription?: Subscription;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly events: AuthenticationEvents,
    private readonly hasher: PinHasher,
    private readonly attempts: PinAttemptService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    this.subscription = this.events.events$.subscribe((event) =>
      this.onAuthenticationEvent(event),
    );
    await this.hasher.warmUp();
  }

  async onModuleDestroy(): Promise<void> {
    this.subscription?.unsubscribe();
    await Promise.allSettled(this.pending);
  }

  async login(
    dto: LoginDto,
    client: ClientKind,
    res: Response,
    req: Request,
  ): Promise<LoginResponse> {
    if (client === 'web') {
      assertWebOrigin(req, this.config);
    }
    const context = auditRequestContext(req);
    const organization = await this.prisma.organization.findUnique({
      where: { code: dto.organizationCode },
      select: { id: true, status: true },
    });
    if (!organization || organization.status !== 'active') {
      await this.hasher.dummyVerify(dto.pin);
      this.logger.warn({
        msg: 'login fallido',
        organizationId: organization?.id,
        reason: organization
          ? 'organization_suspended'
          : 'unknown_organization',
      });
      throw invalidCredentials();
    }
    const user = await this.prisma.user.findUnique({
      where: {
        organizationId_username: {
          organizationId: organization.id,
          username: dto.username,
        },
      },
      select: { id: true, status: true, pinHash: true, sessionVersion: true },
    });
    const failure = (
      reason: string,
      extra: Record<string, unknown> = {},
    ): AuditEntry => ({
      organizationId: organization.id,
      actorUserId: user?.id ?? null,
      action: 'auth.login_failed',
      entityType: 'user',
      entityId: user?.id ?? null,
      metadata: { reason, ...extra },
      ...context,
    });

    if (!user || user.status !== 'active') {
      await this.hasher.dummyVerify(dto.pin);
      const reason = user ? 'inactive' : 'unknown_user';
      this.logger.warn({
        msg: 'login fallido',
        organizationId: organization.id,
        userId: user?.id,
        reason,
      });
      await this.recordAudit(failure(reason));
      throw invalidCredentials();
    }

    const reserved = await this.attempts.reserve(user.id);
    if (!reserved) {
      await this.hasher.dummyVerify(dto.pin);
      this.logger.warn({
        msg: 'login fallido',
        userId: user.id,
        reason: 'locked',
      });
      await this.recordAudit(failure('locked'));
      throw invalidCredentials();
    }

    if (!(await this.hasher.verify(dto.pin, user.pinHash))) {
      this.logger.warn({
        msg: 'login fallido',
        userId: user.id,
        reason: 'invalid_pin',
        attempts: reserved.failedPinAttempts,
      });
      await this.recordAudit(
        failure('invalid_pin', { attempts: reserved.failedPinAttempts }),
      );
      if (reserved.lockedUntil) {
        await this.recordAudit({
          ...failure('locked'),
          action: 'auth.account_locked',
          metadata: { lockedUntil: reserved.lockedUntil, via: 'login' },
        });
      }
      throw invalidCredentials();
    }

    await this.attempts.recordSuccessfulLogin(user.id);
    if (this.hasher.needsRehash(user.pinHash)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { pinHash: await this.hasher.hash(dto.pin) },
      });
    }
    const pair = await this.issue(
      user.id,
      organization.id,
      user.sessionVersion,
    );
    await this.recordAudit({
      organizationId: organization.id,
      actorUserId: user.id,
      action: 'auth.login_succeeded',
      entityType: 'user',
      entityId: user.id,
      metadata: { client },
      ...context,
    });
    return {
      ...this.respond(pair, client, res),
      user: await this.loadMe(user.id),
    };
  }

  async refresh(
    token: string | undefined,
    client: ClientKind,
    res: Response,
  ): Promise<TokenResponse> {
    let pair: TokenPair;
    try {
      pair = await this.tokens.refresh(token as string, {
        claims: (current, userId) => this.checkFamily(current, userId),
      });
    } catch (e) {
      if (e instanceof RefreshTokenError) {
        // Un único camino de error: desconocido, vencido, reutilizado,
        // revocado o rechazado por checkFamily.
        if (client === 'web') {
          clearRefreshCookie(res, this.config);
        }
        this.logger.debug({ msg: 'refresh rechazado', reason: e.reason });
        throw invalidRefreshToken();
      }
      throw e;
    }
    return this.respond(pair, client, res);
  }

  /** Siempre termina en 204, aunque el token sea desconocido (RFC 7009). */
  async logout(
    token: string | undefined,
    client: ClientKind,
    res: Response,
  ): Promise<void> {
    try {
      if (token !== undefined) {
        await this.tokens.revoke(token);
      }
    } catch (e) {
      if (!(e instanceof RefreshTokenError)) {
        throw e;
      }
    } finally {
      if (client === 'web') {
        clearRefreshCookie(res, this.config);
      }
    }
  }

  me(user: AuthUser): Promise<Me> {
    return this.loadMe(user.id);
  }

  async changePin(
    user: AuthUser,
    dto: ChangePinDto,
    client: ClientKind,
    res: Response,
    req: Request,
  ): Promise<LoginResponse> {
    if (client === 'web') {
      assertWebOrigin(req, this.config);
    }
    const context = auditRequestContext(req);
    const base = {
      organizationId: user.organizationId,
      actorUserId: user.id,
      entityType: 'user',
      entityId: user.id,
      ...context,
    };

    const reserved = await this.attempts.reserve(user.id);
    if (!reserved) {
      this.logger.log({
        msg: 'change-pin con la cuenta bloqueada',
        userId: user.id,
      });
      throw new ForbiddenException(
        'La cuenta está bloqueada temporalmente por intentos fallidos',
        { errorCode: 'account_locked' },
      );
    }

    const current = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { pinHash: true, mustChangePin: true },
    });
    if (!(await this.hasher.verify(dto.currentPin, current.pinHash))) {
      this.logger.warn({
        msg: 'change-pin con PIN actual incorrecto',
        userId: user.id,
        attempts: reserved.failedPinAttempts,
      });
      await this.recordAudit({
        ...base,
        action: 'auth.login_failed',
        metadata: {
          reason: 'invalid_current_pin',
          attempts: reserved.failedPinAttempts,
        },
      });
      if (reserved.lockedUntil) {
        await this.recordAudit({
          ...base,
          action: 'auth.account_locked',
          metadata: { lockedUntil: reserved.lockedUntil, via: 'change_pin' },
        });
        // Quien tenga un token robado no puede seguir probando PIN.
        await this.prisma.user.update({
          where: { id: user.id },
          data: { sessionVersion: { increment: 1 } },
        });
        await this.revokeAll(user.id);
        // El intento que bloquea ya responde como bloqueo, para que el
        // cliente cierre la sesión con el aviso correcto.
        throw new ForbiddenException(
          'La cuenta está bloqueada temporalmente por intentos fallidos',
          { errorCode: 'account_locked' },
        );
      }
      throw new BadRequestException('El PIN actual es incorrecto', {
        errorCode: 'invalid_current_pin',
      });
    }
    await this.attempts.clearAttempts(user.id);

    const problem = PinPolicy.validateNew(dto.newPin, dto.currentPin);
    if (problem) {
      throw new BadRequestException(problem, {
        errorCode: 'pin_policy_violation',
      });
    }

    const pinHash = await this.hasher.hash(dto.newPin);
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.user.update({
        where: { id: user.id },
        data: {
          pinHash,
          mustChangePin: false,
          pinChangedAt: new Date(),
          sessionVersion: { increment: 1 },
        },
        select: { sessionVersion: true },
      });
      await this.audit.record(
        {
          ...base,
          action: 'auth.pin_changed',
          metadata: { wasRequired: current.mustChangePin },
        },
        tx,
      );
      return row;
    });
    await this.revokeAll(user.id);
    const pair = await this.issue(
      user.id,
      user.organizationId,
      updated.sessionVersion,
    );
    return {
      ...this.respond(pair, client, res),
      user: await this.loadMe(user.id),
    };
  }

  /**
   * Mapper de claims del refresh. El id del usuario llega como segundo
   * argumento (los claims de la familia no traen `sub`). Lanza
   * `RefreshTokenError` para que el único `catch` de `refresh` responda igual
   * en todos los casos; si todo está bien devuelve los claims sin cambios.
   */
  async checkFamily(
    current: Record<string, unknown>,
    userId: string,
  ): Promise<Record<string, unknown>> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        status: true,
        sessionVersion: true,
        organization: { select: { status: true } },
      },
    });
    if (
      !user ||
      user.status !== 'active' ||
      user.organization.status !== 'active' ||
      user.sessionVersion !== current.sv
    ) {
      this.logger.log({
        msg: 'refresh rechazado: usuario inactivo, organización suspendida o sesión invalidada',
        userId,
      });
      throw new RefreshTokenError('invalid');
    }
    return current;
  }

  private issue(userId: string, org: string, sv: number): Promise<TokenPair> {
    const claims: FamilyClaims = { org, sv, amr: ['pin'] };
    return this.tokens.issue(userId, { method: 'pin', claims });
  }

  private respond(
    pair: TokenPair,
    client: ClientKind,
    res: Response,
  ): TokenResponse {
    const body: TokenResponse = {
      accessToken: pair.accessToken,
      tokenType: 'Bearer',
      expiresIn: pair.expiresIn,
    };
    if (client === 'web') {
      setRefreshCookie(res, pair.refreshToken, this.config);
    } else {
      body.refreshToken = pair.refreshToken;
    }
    return body;
  }

  private async loadMe(userId: string): Promise<Me> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: ME_SELECT,
    });
    const roles = user.userRoles
      .map(({ role }) => role)
      .sort((a, b) => a.code.localeCompare(b.code));
    const permissions = new Set(
      roles.flatMap((role) =>
        role.rolePermissions.map((rp) => rp.permission.code),
      ),
    );
    const employee = user.employee;
    return {
      id: user.id,
      username: user.username,
      mustChangePin: user.mustChangePin,
      organization: user.organization,
      branch: employee?.branch ?? null,
      employee: employee
        ? {
            id: employee.id,
            employeeNumber: employee.employeeNumber,
            firstName: employee.firstName,
            lastName: employee.lastName,
          }
        : null,
      roles: roles.map(({ code, name }) => ({ code, name })),
      permissions: [...permissions].sort(),
    };
  }

  /** `revokeAll` después del commit: si falla, `sv` ya invalidó las sesiones. */
  private async revokeAll(userId: string): Promise<void> {
    try {
      await this.tokens.revokeAll(userId);
    } catch (err) {
      this.logger.error({
        err,
        userId,
        msg: 'no se pudieron revocar las sesiones',
      });
    }
  }

  /** Auditoría esperada antes de responder; su error no cambia la respuesta. */
  private async recordAudit(entry: AuditEntry): Promise<void> {
    try {
      await this.audit.record(entry);
    } catch (err) {
      this.logger.error({
        err,
        action: entry.action,
        msg: 'auditoría no registrada',
      });
    }
  }

  /**
   * Eventos del paquete que se auditan: reutilización de refresh y logout. Se
   * escriben en segundo plano (la respuesta ya salió); `onModuleDestroy`
   * espera las pendientes.
   */
  private onAuthenticationEvent(event: AuthenticationEvent): void {
    let action: string;
    let familyId: string;
    if (event.type === 'refresh-token-reused') {
      action = 'auth.refresh_token_reused';
      familyId = event.tokenFamilyId;
      this.logger.warn({
        msg: 'refresh token reutilizado',
        userId: event.userId,
      });
    } else if (event.type === 'sign-out' && event.tokenFamilyId) {
      action = 'auth.logout';
      familyId = event.tokenFamilyId;
    } else {
      return;
    }
    const write: Promise<void> = this.recordEventAudit(
      event.userId,
      action,
      familyId,
    ).finally(() => this.pending.delete(write));
    this.pending.add(write);
  }

  private async recordEventAudit(
    userId: string,
    action: string,
    familyId: string,
  ): Promise<void> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { organizationId: true },
      });
      if (!user) {
        return;
      }
      await this.audit.record({
        organizationId: user.organizationId,
        actorUserId: userId,
        action,
        entityType: 'user',
        entityId: userId,
        metadata: { familyId },
      });
    } catch (err) {
      this.logger.error({ err, action, msg: 'auditoría no registrada' });
    }
  }
}
