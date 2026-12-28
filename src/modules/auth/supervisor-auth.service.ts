import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService, type AuditEntry } from '../audit/audit.service.js';
import type { Permission } from '../authz/permissions.js';
import type { AuthUser } from './auth-user.js';
import { PinAttemptService } from './pin/pin-attempts.service.js';
import { PinHasher } from './pin/pin-hasher.js';

/** Permisos que un supervisor puede prestar con su usuario y PIN. */
export type SupervisorPermission = Extract<
  Permission,
  'sales.authorize_discount' | 'sales.cancel'
>;

export interface SupervisorVerifyInput {
  organizationId: string;
  /** Quien opera la caja (actor de la auditoría). */
  operator: AuthUser;
  username: string;
  pin: string;
  permission: SupervisorPermission;
  context: { ip: string | null; userAgent: string | null };
}

type RejectReason =
  | 'unknown_user'
  | 'inactive'
  | 'pin_change_pending'
  | 'not_allowed'
  | 'locked'
  | 'invalid_pin';

/**
 * Error genérico de la autorización de supervisor. Nunca 401: el cliente
 * renovaría la sesión del cajero.
 */
export const invalidSupervisorCredentials = () =>
  new ForbiddenException(
    'Usuario o PIN del supervisor incorrectos. Después de 5 intentos fallidos la cuenta se bloquea 15 minutos.',
    { errorCode: 'invalid_supervisor_credentials' },
  );

/**
 * Verificación de un supervisor por usuario y PIN (design §4.1). Corre fuera
 * de cualquier transacción: el intento con PIN incorrecto cuenta aunque la
 * operación no se guarde. Comparte el contador y el bloqueo del login
 * (`PinAttemptService`). Solo cuenta intento cuando el usuario existe, está
 * activo, no tiene el cambio de PIN pendiente, no es el operador y tiene el
 * permiso.
 */
@Injectable()
export class SupervisorAuthService {
  private readonly logger = new Logger(SupervisorAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: PinHasher,
    private readonly attempts: PinAttemptService,
    private readonly audit: AuditService,
  ) {}

  async verify(
    input: SupervisorVerifyInput,
  ): Promise<{ id: string; username: string }> {
    const { organizationId, operator, username, pin, permission, context } =
      input;
    const user = await this.prisma.user.findUnique({
      where: { organizationId_username: { organizationId, username } },
      select: {
        id: true,
        username: true,
        status: true,
        mustChangePin: true,
        pinHash: true,
      },
    });
    const failure = (
      reason: RejectReason,
      extra: Record<string, unknown> = {},
    ): AuditEntry => ({
      organizationId,
      actorUserId: operator.id,
      action: 'sales.supervisor_auth_failed',
      entityType: 'user',
      entityId: user?.id ?? null,
      metadata: { reason, supervisorUsername: username, permission, ...extra },
      ...context,
    });
    const rejected = async (
      reason: RejectReason,
      extra: Record<string, unknown> = {},
    ): Promise<void> => {
      this.logger.warn({
        msg: 'autorización de supervisor rechazada',
        operatorId: operator.id,
        supervisorId: user?.id,
        permission,
        reason,
        ...extra,
      });
      await this.recordAudit(failure(reason, extra));
    };

    // 1. Sin contar intento: desconocido, inactivo, cambio de PIN pendiente,
    //    el propio operador o sin el permiso.
    let reason: RejectReason | null = null;
    if (!user) {
      reason = 'unknown_user';
    } else if (user.status !== 'active') {
      reason = 'inactive';
    } else if (user.mustChangePin) {
      reason = 'pin_change_pending';
    } else if (
      user.id === operator.id ||
      !(await this.hasPermission(organizationId, user.id, permission))
    ) {
      reason = 'not_allowed';
    }
    if (!user || reason !== null) {
      await this.hasher.dummyVerify(pin);
      await rejected(reason ?? 'unknown_user');
      throw invalidSupervisorCredentials();
    }

    // 2. Reserva el intento antes de verificar (como el login).
    const reserved = await this.attempts.reserve(user.id);
    if (!reserved) {
      await this.hasher.dummyVerify(pin);
      await rejected('locked');
      throw invalidSupervisorCredentials();
    }

    // 3. PIN incorrecto: cuenta y, si esta reserva bloqueó la cuenta, lo audita.
    if (!(await this.hasher.verify(pin, user.pinHash))) {
      await rejected('invalid_pin', { attempts: reserved.failedPinAttempts });
      if (reserved.lockedUntil) {
        await this.recordAudit({
          ...failure('locked'),
          action: 'auth.account_locked',
          metadata: { lockedUntil: reserved.lockedUntil, via: 'supervisor' },
        });
      }
      throw invalidSupervisorCredentials();
    }

    // 4. Correcto: limpia el contador (sin tocar last_login_at ni su sesión).
    await this.attempts.clearAttempts(user.id);
    return { id: user.id, username: user.username };
  }

  private async hasPermission(
    organizationId: string,
    userId: string,
    permission: SupervisorPermission,
  ): Promise<boolean> {
    const [row] = await this.prisma.$queryRaw<{ allowed: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM user_roles ur
        JOIN role_permissions rp ON rp.role_id = ur.role_id
        JOIN permissions p ON p.id = rp.permission_id
        WHERE ur.organization_id = ${organizationId}::uuid
          AND ur.user_id = ${userId}::uuid
          AND p.code = ${permission}
      ) AS allowed`;
    return row?.allowed === true;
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
}
