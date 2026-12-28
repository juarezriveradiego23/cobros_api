import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import {
  SALES_CONCURRENT_UPDATE_MESSAGE,
  constraintName,
  mapConstraintError,
} from '../../common/prisma-errors.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { AuditEntry } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Permission } from '../authz/permissions.js';
import {
  isWriteConflict,
  type RequestContext,
  type Tx,
} from '../catalog/catalog-tx.js';

export type { RequestContext, Tx };

/** Fila de auditoría de una operación de ventas, caja o pagos, como `inventoryAuditEntry`. */
export function commerceAuditEntry(
  actor: AuthUser,
  context: RequestContext,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, unknown>,
): AuditEntry {
  return {
    organizationId: actor.organizationId,
    actorUserId: actor.id,
    action,
    entityType,
    entityId,
    metadata,
    ...context,
  };
}

/** Tiempo máximo de una transacción comercial si no se indica otro. */
export const DEFAULT_COMMERCE_TX_TIMEOUT = 5_000;
/** Espera máxima por una conexión del pool antes de abrir la transacción. */
export const COMMERCE_TX_MAX_WAIT = 5_000;
/** Confirmar y cancelar una venta (hasta 200 partidas). */
export const SALE_COMMAND_TIMEOUT = 15_000;

const commerceConcurrentUpdate = () =>
  new ConflictException(SALES_CONCURRENT_UPDATE_MESSAGE, {
    errorCode: 'concurrent_update',
  });

/**
 * Transacciones de ventas, caja y pagos (design §11). Copia la política de
 * `InventoryTx`, sin reintento interno: un interbloqueo, un conflicto de
 * escritura o una transacción expirada dan 409 `concurrent_update` y nada
 * queda guardado; P2002/P2003 conocidos se traducen con `mapConstraintError`
 * y lo demás se relanza (500).
 */
@Injectable()
export class CommerceTx {
  private readonly logger = new Logger(CommerceTx.name);

  constructor(private readonly prisma: PrismaService) {}

  write<T>(
    fn: (tx: Tx) => Promise<T>,
    options?: { timeout?: number },
  ): Promise<T> {
    return this.run(fn, {
      timeout: options?.timeout ?? DEFAULT_COMMERCE_TX_TIMEOUT,
    });
  }

  /**
   * Varias lecturas con una sola instantánea (`REPEATABLE READ`): el corte y
   * la cotización. Las consultas dentro de `fn` van en serie (una conexión).
   */
  snapshot<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run(fn, {
      timeout: DEFAULT_COMMERCE_TX_TIMEOUT,
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  }

  private async run<T>(
    fn: (tx: Tx) => Promise<T>,
    options: {
      timeout: number;
      isolationLevel?: Prisma.TransactionIsolationLevel;
    },
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(fn, {
        ...options,
        maxWait: COMMERCE_TX_MAX_WAIT,
      });
    } catch (e) {
      if (isWriteConflict(e)) {
        // Sin el objeto de error: lleva el SQL y los parámetros.
        this.logger.error({
          code: e.code,
          kind: 'TransactionWriteConflict',
          msg: 'interbloqueo o conflicto de escritura',
        });
        throw commerceConcurrentUpdate();
      }
      if (e instanceof Prisma.PrismaClientKnownRequestError) {
        if (e.code === 'P2028') {
          this.logger.warn({ code: e.code, msg: 'transacción expirada' });
          throw commerceConcurrentUpdate();
        }
        if (e.code === 'P2002' || e.code === 'P2003') {
          const mapped = mapConstraintError(e);
          if (e.code === 'P2003' || !mapped) {
            // Una FK cruzada que la validación previa no atrapó es un bug.
            this.logger.error({
              err: e,
              code: e.code,
              msg: mapped
                ? 'violación de FK no atrapada por la validación'
                : 'violación de restricción sin mapear',
            });
          } else if (mapped.errorCode === 'concurrent_update') {
            this.logger.error({
              code: e.code,
              constraint: constraintName(e),
              msg: 'violación de restricción única: faltó un bloqueo',
            });
          }
          if (mapped) {
            throw mapped;
          }
        }
      }
      throw e;
    }
  }

  /** Permiso de un parámetro dentro de una ruta que pide otro (`includeInactive` de cajas). */
  requirePermission(actor: AuthUser, permission: Permission): void {
    if (!actor.permissions.has(permission)) {
      throw new ForbiddenException('No tienes permiso para esta operación', {
        errorCode: 'permission_denied',
      });
    }
  }
}
